package expo.modules.securehttp

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.NoRouteToHostException
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.HostnameVerifier
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLHandshakeException
import javax.net.ssl.X509TrustManager

import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * 安全 HTTP 通道（手机同步 v2）：强制 HTTPS + 可选 SPKI SHA-256 指纹固定。
 *
 * 安全边界：
 * - 只接受 https:// URL；明文请求直接拒绝（fail-closed，Android 9+ 默认也禁明文）；
 * - pin 非空时：自定义 X509TrustManager 校验
 *   SHA-256(leaf.publicKey.encoded) == pin。`publicKey.encoded` 即证书的
 *   SubjectPublicKeyInfo DER，与桌面端 `mobile_sync::tls` 的指纹是同一份字节；
 *   不依赖系统根证书库（自签证书本就不在系统库里），指纹就是信任锚；
 * - pin 为空（手动输码的首轮配对）：仍是 TLS，但不做指纹比对（首用信任/TOFU），
 *   观察到的指纹经 `lastServerFingerprint` 回传，由 JS 层落库钉住后续连接。
 *   该窗口的中间人风险在 docs/mobile/06-pairing.md §5 记录；
 * - HostnameVerifier：身份已由 SPKI 指纹锚定（或首轮 TOFU），且自签证书只有 CN、
 *   无法覆盖 IP 直连场景，因此不做主机名比对；
 * - 日志纪律：本模块不调用 android.util.Log 输出 URL/证书/指纹/响应内容。
 *
 * 与 JS 层（src/lib/sync/secureFetch.ts）的契约：
 * - AsyncFunction("request"): { url, method, headers, body, timeoutMs, pin, requestId }
 *   → { status: Int, body: String, observedFingerprint: String? }
 * - Function("cancel"): requestId → 取消在途请求（interrupt + 断开底层连接）；
 *   只影响该 ID 自己的请求，未登记的 ID 直接忽略；
 * - Property("lastServerFingerprint"): 最近一次成功连接观察到的对端 SPKI 指纹。
 *
 * 请求生命周期（顺序不可调换）：
 * 1. 校验 URL / 分配 slot → 先登记 inFlight（同 ID 重复登记直接拒绝）；
 * 2. 构造连接对象（不产生网络 IO），挂到 slot 上供取消时断开；
 * 3. 把 FutureTask 挂到 slot，再提交给有界线程池；
 * 4. 任务 finally 统一清理登记表并断开连接；
 * 5. cancel 只标记 slot 并中断任务，登记表由任务线程清理。
 */
class SecureHttpModule : Module() {
  private val executor = SecureHttpExecutors.create()
  /** 仅在 JS 未提供 requestId 时使用；与 JS 分配区间错开，避免碰撞。 */
  private val fallbackSeq = AtomicInteger(FALLBACK_ID_BASE)
  private val inFlight = InFlightRegistry()
  @Volatile
  private var lastFingerprint: String? = null

  override fun definition() = ModuleDefinition {
    Name("SecureHttp")

    Property("lastServerFingerprint") {
      lastFingerprint
    }

    Function("cancel") { requestId: Int ->
      // 不删除登记：任务线程负责清理，避免旧任务未结束时同 ID 被重新登记。
      val slot = inFlight.cancel(requestId) ?: return@Function
      slot.cancelWork(executor)
      try {
        slot.connection?.disconnect()
      } catch (_: Exception) {
        // 取消时连接可能已关闭；不影响取消语义。
      }
    }

    AsyncFunction("request") { options: Map<String, Any?>, promise: Promise ->
      val requestId = (options["requestId"] as? Number)?.toInt()
        ?: fallbackSeq.getAndIncrement()
      val url = options["url"] as? String
      val method = (options["method"] as? String)?.uppercase() ?: "GET"
      val headers = options["headers"] as? Map<*, *> ?: emptyMap<Any, Any?>()
      val body = options["body"] as? String
      val timeoutMs = (options["timeoutMs"] as? Number)?.toInt() ?: 30_000
      val pin = (options["pin"] as? String)?.takeIf { it.isNotEmpty() }

      if (url == null || !url.startsWith("https://", ignoreCase = true)) {
        promise.reject("E_INSECURE_URL", "SecureHttp 只接受 https:// 请求", null)
        return@AsyncFunction
      }

      // 先登记再提交：cancel 只可能发生在登记之后，不存在「找不到 ID 就静默放过」。
      val slot = inFlight.register(requestId)
      if (slot == null) {
        promise.reject(
          "E_DUPLICATE_REQUEST",
          if (inFlight.size() >= InFlightRegistry.DEFAULT_CAPACITY) {
            "安全通道在途请求已满，请稍后重试"
          } else {
            "请求 ID 已被占用，请重试"
          },
          null,
        )
        return@AsyncFunction
      }

      val connection = try {
        (URL(url).openConnection() as HttpsURLConnection).also {
          configure(it, timeoutMs, pin)
          // 请求方法与头部必须显式落到 connection 上：HttpsURLConnection 默认 GET、
          // 不带自定义头。漏掉时配对 POST 在服务端变成 GET（405 method_not_allowed）、
          // Bearer 鉴权头丢失（401），同步与文件上传全断——2026-11-13 真机 v2 配对实测。
          it.requestMethod = method
          for ((rawName, rawValue) in headers) {
            val headerName = rawName as? String ?: continue
            val headerValue = rawValue as? String ?: continue
            it.setRequestProperty(headerName, headerValue)
          }
          if (body != null) {
            it.doOutput = true
          }
        }
      } catch (error: Exception) {
        inFlight.complete(requestId, slot)
        promise.reject("E_UNKNOWN", error.message ?: error.javaClass.simpleName, error)
        return@AsyncFunction
      }
      slot.connection = connection

      val work = FutureTask(
        {
          try {
            if (slot.cancelled || Thread.currentThread().isInterrupted) {
              throw InterruptedException("请求已取消")
            }
            slot.started = true
            // Cover cancel racing between the first check and entering the running state.
            if (slot.cancelled || Thread.currentThread().isInterrupted) {
              throw InterruptedException("请求已取消")
            }
            if (body != null) {
              connection.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
            }
            val result = execute(slot, connection)
            if (slot.cancelled) {
              promise.reject("E_CANCELLED", "请求已取消", null)
            } else {
              promise.resolve(result)
            }
          } catch (error: Exception) {
            val wasCancelled = slot.cancelled || Thread.currentThread().isInterrupted
            if (wasCancelled) {
              promise.reject("E_CANCELLED", "请求已取消", null)
            } else {
              // 证书/指纹错误常被 HttpsURLConnection 包在 SSLHandshakeException 里：
              // 沿 cause 链判定，否则「指纹不匹配」会被误报成普通网络错误。
              val code = when {
                isCertificateFailure(error) -> "E_PIN_MISMATCH"
                isHandshakeFailure(error) -> "E_TLS_HANDSHAKE"
                isTimeoutFailure(error) -> "E_REQUEST_TIMEOUT"
                isSslFailure(error) -> "E_TLS_HANDSHAKE"
                isOfflineFailure(error) -> "E_NETWORK"
                else -> "E_UNKNOWN"
              }
              // 错误消息只含原因摘要，不含 URL 查询参数、证书或指纹原文。
              promise.reject(code, error.message ?: error.javaClass.simpleName, error)
            }
          } finally {
            inFlight.complete(requestId, slot)
            try {
              connection.disconnect()
            } catch (_: Exception) {
            }
          }
        },
        null,
      )
      slot.future = work

      try {
        executor.execute(work)
      } catch (_: RejectedExecutionException) {
        // 有界队列也满：明确拒绝，不占住 slot，也不影响其他在途请求。
        inFlight.complete(requestId, slot)
        promise.reject("E_BUSY", "安全通道并发已满，请稍后重试", null)
      }
    }
  }

  private fun configure(connection: HttpsURLConnection, timeoutMs: Int, pin: String?) {
    val sslContext = SSLContext.getInstance("TLS")
    sslContext.init(null, arrayOf<X509TrustManager>(PinnedTrustManager(pin)), SecureRandom())
    connection.sslSocketFactory = sslContext.socketFactory
    // 身份由 SPKI 指纹锚定（见类注释），不做主机名比对。
    connection.hostnameVerifier = HostnameVerifier { _, _ -> true }
    connection.connectTimeout = timeoutMs
    connection.readTimeout = timeoutMs
    connection.instanceFollowRedirects = false
  }

  private fun execute(
    slot: InFlightSlot,
    connection: HttpsURLConnection,
  ): Map<String, Any?> {
    if (slot.cancelled || Thread.currentThread().isInterrupted) {
      throw InterruptedException("请求已取消")
    }
    val status = try {
      connection.responseCode
    } catch (error: IOException) {
      if (slot.cancelled || Thread.currentThread().isInterrupted) {
        throw InterruptedException("请求已取消")
      }
      throw error
    }
    val stream: InputStream? = if (status in 200..299) connection.inputStream else connection.errorStream
    val responseBody = if (stream != null) readAll(slot, stream) else ""
    stream?.close()

    val observed = connection.serverCertificates?.firstOrNull() as? X509Certificate
    val observedFingerprint = observed?.let { spkiSha256Hex(it) }
    if (status in 200..299 && observedFingerprint != null) {
      lastFingerprint = observedFingerprint
    }

    return mapOf(
      "status" to status,
      "body" to responseBody,
      "observedFingerprint" to observedFingerprint,
    )
  }

  private fun readAll(slot: InFlightSlot, stream: InputStream): String {
    val buffer = ByteArray(16 * 1024)
    val out = ByteArrayOutputStream()
    while (true) {
      if (slot.cancelled || Thread.currentThread().isInterrupted) {
        throw InterruptedException("请求已取消")
      }
      val read = stream.read(buffer)
      if (read < 0) break
      out.write(buffer, 0, read)
      if (out.size() > MAX_RESPONSE_BYTES) {
        throw IOException("响应体超过上限")
      }
    }
    return out.toString("UTF-8")
  }

  /** 沿 cause 链判定证书类失败（TLS 层常把 CertificateException 再包一层）。 */
  private fun isCertificateFailure(error: Throwable?): Boolean =
    hasCause<CertificateException>(error)

  /**
   * TLS 握手失败（协议不兼容/证书链不被接受等），但不含明确的指纹不匹配。
   *
   * 为什么单独编码：手机端必须能区分「电脑没开机」与「安全通道握手失败」，
   * 后者是 fail-closed 的安全失败，绝不能被当成普通离线而无限重试。
   */
  private fun isHandshakeFailure(error: Throwable?): Boolean =
    hasCause<SSLHandshakeException>(error)

  /** 读/连接超时：明确的可重试网络错误，但不能笼统归成 offline。 */
  private fun isTimeoutFailure(error: Throwable?): Boolean =
    hasCause<SocketTimeoutException>(error)

  /** 其余 SSLException（协议/证书链问题）同样按安全失败处理，禁止降级成 offline。 */
  private fun isSslFailure(error: Throwable?): Boolean =
    hasCause<SSLException>(error)

  /**
   * 只有明确的连接/DNS/拒绝类异常才归为离线。
   * 泛化的 IOException 不能证明是网络问题，落到 E_UNKNOWN 更安全。
   */
  private fun isOfflineFailure(error: Throwable?): Boolean =
    hasCause<UnknownHostException>(error) ||
      hasCause<NoRouteToHostException>(error) ||
      hasCause<SocketException>(error)

  private inline fun <reified T : Throwable> hasCause(error: Throwable?): Boolean {
    var current = error
    var depth = 0
    while (current != null && depth < MAX_CAUSE_DEPTH) {
      if (current is T) return true
      current = current.cause
      depth += 1
    }
    return false
  }

  private fun spkiSha256Hex(certificate: X509Certificate): String {
    // publicKey.encoded = X.509 SubjectPublicKeyInfo DER；与桌面端指纹同一输入。
    val digest = MessageDigest.getInstance("SHA-256").digest(certificate.publicKey.encoded)
    return digest.joinToString("") { "%02x".format(it) }
  }

  private companion object {
    /** 同步协议单包上限 1MB + 文件分块信封 ~512KB，取 4MB 防御性上限。 */
    const val MAX_RESPONSE_BYTES = 4 * 1024 * 1024
    /** cause 链深度上限：防御病态异常链导致的无界遍历。 */
    const val MAX_CAUSE_DEPTH = 8
    /** JS 未传 requestId 时的回退 ID 起点：与 JS 计数器区间（从 1 起）错开。 */
    const val FALLBACK_ID_BASE = 0x40000000
  }
}

/**
 * SPKI 固定 TrustManager。
 *
 * - pin 非空：校验叶子证书 SPKI SHA-256 == pin（小写比较），同时校验未过期；
 * - pin 为空：首用信任（TOFU），只校验未过期；指纹由调用方记录。
 *
 * 有意不委托系统 TrustManager：自签证书无法通过系统链验证，
 * 指纹比对本身就是完整的服务端身份校验。
 */
private class PinnedTrustManager(private val pin: String?) : X509TrustManager {
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    throw CertificateException("SecureHttp 不使用客户端证书")
  }

  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    val leaf = chain.firstOrNull() ?: throw CertificateException("服务器证书链为空")
    leaf.checkValidity()
    if (pin == null) return
    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded)
    val hex = digest.joinToString("") { "%02x".format(it) }
    if (hex != pin.lowercase()) {
      throw CertificateException("桌面端证书指纹不匹配（可能存在中间人），已拒绝连接")
    }
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}
