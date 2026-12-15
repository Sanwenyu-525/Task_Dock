package dev.taskdock.modules.caststream

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.Image
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.util.DisplayMetrics
import android.view.WindowManager
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayOutputStream
import java.net.ConnectException
import java.net.InetSocketAddress
import java.net.SocketException
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket
import javax.net.ssl.TrustManager
import javax.net.ssl.X509TrustManager
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/** 会话参数：由 JS 传入，全部经过校验后再进服务。 */
class CastSessionConfig(
  val host: String,
  val port: Int,
  val pin: String,
  val ticket: String,
  val deviceUid: String,
  val deviceName: String,
  val targetFps: Int
)

/** 会话内部失败：带稳定 code 与可直接展示的中文说明。 */
private class CastFailure(val code: String, val userMessage: String) : Exception(userMessage)

/**
 * 一次投屏会话：连桌面 → 握手 → 抓帧 → 编码 → 发送。
 *
 * 设计取舍（docs/mobile/20-cast-streaming.md §5）：
 * - 单线程「抓一帧→编码→发送」，发送慢就自然丢帧，不排队、不攒内存；
 * - 像素没变就不编码，只按 5s 心跳保活，静态页面几乎不耗流量；
 * - `acquireLatestImage` 而不是 `acquireNextImage`：慢的时候丢旧帧而不是积压。
 */
class CastSession(
  private val context: Context,
  private val config: CastSessionConfig,
  private val resultCode: Int,
  private val permissionData: Intent,
  private val onFinished: (reason: String) -> Unit
) {
  @Volatile
  private var running = false

  private var worker: Thread? = null
  private var handlerThread: HandlerThread? = null
  private var handler: Handler? = null
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null

  @Volatile
  private var socket: SSLSocket? = null

  fun start() {
    running = true
    handlerThread = HandlerThread("taskdock-cast-projection").also { it.start() }
    handler = Handler(handlerThread!!.looper)
    worker = Thread({ runLoop() }, "taskdock-cast-stream").also { it.start() }
  }

  /**
   * 停止会话：只置标志并关 socket（让阻塞读立刻返回），真正的清理在 worker 的 finally 里。
   * 不在调用线程 join：调用方通常是主线程（通知动作/前端点停止）。
   */
  fun stop() {
    running = false
    closeQuietly()
  }

  private fun runLoop() {
    var reason = "ended"
    try {
      CastBridge.setState(CastBridge.STATE_STARTING)
      val size = computeCaptureSize()
      val ssl = openSocket()
      socket = ssl
      sendHandshake(ssl, size)
      if (!readReply(ssl)) {
        throw CastFailure("handshake_rejected", "桌面端拒绝了投屏会话（票据无效或已有会话）")
      }
      startProjection(size)
      CastBridge.setState(CastBridge.STATE_STREAMING)
      pumpFrames(ssl, size)
      reason = "stopped"
    } catch (failure: CastFailure) {
      reason = failure.code
      if (running) CastBridge.setState(CastBridge.STATE_ERROR, failure.userMessage)
    } catch (error: Exception) {
      reason = "failed"
      if (running) CastBridge.setState(CastBridge.STATE_ERROR, describe(error))
    } finally {
      running = false
      cleanup()
      // 失败状态保留给界面展示原因；正常停止回到 idle。
      if (CastBridge.snapshot().getString("state") != CastBridge.STATE_ERROR) {
        CastBridge.setState(CastBridge.STATE_IDLE)
      }
      onFinished(reason)
    }
  }

  // ── 采集尺寸 ────────────────────────────────────────────────────────────

  private fun computeCaptureSize(): Pair<Int, Int> {
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val width: Int
    val height: Int
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      val bounds = wm.currentWindowMetrics.bounds
      width = bounds.width()
      height = bounds.height()
    } else {
      val metrics = DisplayMetrics()
      @Suppress("DEPRECATION")
      wm.defaultDisplay.getRealMetrics(metrics)
      width = metrics.widthPixels
      height = metrics.heightPixels
    }
    val longSide = max(width, height).coerceAtLeast(1)
    val scale = min(1f, MAX_LONG_SIDE.toFloat() / longSide.toFloat())
    return even((width * scale).roundToInt()) to even((height * scale).roundToInt())
  }

  /** 虚拟显示宽高必须为偶数（部分机型奇数尺寸会导致 createVirtualDisplay 失败）。 */
  private fun even(value: Int): Int = max(2, if (value % 2 == 0) value else value - 1)

  // ── TLS / 握手 ─────────────────────────────────────────────────────────

  private fun openSocket(): SSLSocket {
    val sslContext = SSLContext.getInstance("TLS")
    sslContext.init(null, arrayOf<TrustManager>(PinnedTrustManager(config.pin)), SecureRandom())
    val socket = sslContext.socketFactory.createSocket() as SSLSocket
    // 先连 TCP 再显式握手：这样 `connect` 的超时与握手超时分开，错误分类更准。
    socket.connect(InetSocketAddress(config.host, config.port), CONNECT_TIMEOUT_MS)
    socket.soTimeout = HANDSHAKE_TIMEOUT_MS
    socket.startHandshake()
    // 握手后放宽读超时：帧流是长连接，真正的空闲判定在桌面端（30s）。
    socket.soTimeout = READ_TIMEOUT_MS
    return socket
  }

  private fun sendHandshake(ssl: SSLSocket, size: Pair<Int, Int>) {
    val payload = JSONObject().apply {
      put("v", PROTOCOL_VERSION)
      put("ticket", config.ticket)
      put("device", config.deviceUid)
      put("w", size.first)
      put("h", size.second)
      put("fmt", "jpeg")
      put("fps", config.targetFps)
    }.toString() + "\n"
    val out = ssl.outputStream
    out.write(payload.toByteArray(Charsets.UTF_8))
    out.flush()
  }

  /** 读一行握手回复；只接受 `{"ok":true,...}`。 */
  private fun readReply(ssl: SSLSocket): Boolean {
    val input = BufferedInputStream(ssl.inputStream)
    val buffer = ByteArray(REPLY_MAX_BYTES)
    var length = 0
    while (length < buffer.size) {
      val next = input.read()
      if (next == -1) return false
      if (next == '\n'.code) break
      buffer[length] = next.toByte()
      length += 1
    }
    if (length == 0) return false
    val text = String(buffer, 0, length, Charsets.UTF_8)
    return try {
      JSONObject(text).optBoolean("ok", false)
    } catch (_: Exception) {
      false
    }
  }

  // ── MediaProjection ────────────────────────────────────────────────────

  private fun startProjection(size: Pair<Int, Int>) {
    val manager = context.getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
    val projection = manager.getMediaProjection(resultCode, permissionData)
      ?: throw CastFailure("projection_denied", "系统没有返回屏幕采集授权，请重新点开始投屏")
    this.projection = projection
    // Android 14+ 要求先注册回调再创建虚拟显示，否则会抛 IllegalStateException。
    projection.registerCallback(
      object : MediaProjection.Callback() {
        override fun onStop() {
          running = false
          closeQuietly()
        }
      },
      handler
    )
    val reader = ImageReader.newInstance(size.first, size.second, PixelFormat.RGBA_8888, 2)
    imageReader = reader
    virtualDisplay = projection.createVirtualDisplay(
      "taskdock-cast",
      size.first,
      size.second,
      context.resources.displayMetrics.densityDpi,
      DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
      reader.surface,
      null,
      handler
    )
  }

  // ── 帧循环 ─────────────────────────────────────────────────────────────

  private fun pumpFrames(ssl: SSLSocket, size: Pair<Int, Int>) {
    val reader = imageReader ?: throw CastFailure("capture_failed", "屏幕采集初始化失败")
    val out = BufferedOutputStream(ssl.outputStream)
    val intervalMs = 1000L / max(1, config.targetFps)
    var seq = 0
    var frames = 0L
    var bytes = 0L
    var lastHash = ""
    var lastSendAt = System.currentTimeMillis()
    var lastFrameAt = 0L
    var lastReportAt = 0L
    val startedAt = System.currentTimeMillis()

    while (running) {
      val now = System.currentTimeMillis()
      // 心跳：无论有没有画面变化，5s 一次，让桌面端知道链接还活着。
      if (now - lastSendAt >= HEARTBEAT_INTERVAL_MS) {
        writeHeader(out, PROTOCOL_HEADER_LEN, seq)
        out.flush()
        lastSendAt = now
      }
      val image = reader.acquireLatestImage()
      if (image == null) {
        Thread.sleep(IDLE_POLL_MS)
        continue
      }
      try {
        if (now - lastFrameAt < intervalMs) {
          // 还没到目标节奏：丢掉这一帧（acquireLatestImage 下次会给更新的）。
          Thread.sleep(FRAME_WAIT_MS)
          continue
        }
        lastFrameAt = now
        val bitmap = imageToBitmap(image) ?: continue
        val jpeg = try {
          compress(bitmap)
        } finally {
          bitmap.recycle()
        }
        val hash = sha256(jpeg)
        if (hash == lastHash) {
          // 画面没变化：只靠上面的心跳保活，不重复发同样字节。
          continue
        }
        lastHash = hash
        seq += 1
        writeHeader(out, PROTOCOL_HEADER_LEN + jpeg.size, seq)
        out.write(jpeg)
        out.flush()
        lastSendAt = System.currentTimeMillis()
        frames += 1
        bytes += jpeg.size.toLong()
        if (lastSendAt - lastReportAt >= REPORT_INTERVAL_MS) {
          lastReportAt = lastSendAt
          val fps = if (lastSendAt > startedAt) {
            frames.toDouble() * 1000.0 / (lastSendAt - startedAt).toDouble()
          } else {
            0.0
          }
          CastBridge.update(frames, bytes, (fps * 100.0).roundToInt() / 100.0, size.first, size.second)
        }
      } finally {
        image.close()
      }
    }
  }

  private fun writeHeader(out: BufferedOutputStream, total: Int, seq: Int) {
    val header = ByteArray(PROTOCOL_HEADER_LEN)
    header[0] = (total ushr 24).toByte()
    header[1] = (total ushr 16).toByte()
    header[2] = (total ushr 8).toByte()
    header[3] = total.toByte()
    header[4] = (seq ushr 24).toByte()
    header[5] = (seq ushr 16).toByte()
    header[6] = (seq ushr 8).toByte()
    header[7] = seq.toByte()
    out.write(header)
  }

  /** ImageReader 的 RGBA_8888 每行可能带 padding，必须按 rowStride 还原再裁掉右侧空列。 */
  private fun imageToBitmap(image: Image): Bitmap? {
    val plane = image.planes.firstOrNull() ?: return null
    val buffer = plane.buffer
    val pixelStride = plane.pixelStride
    val rowStride = plane.rowStride
    val rowPadding = rowStride - pixelStride * image.width
    val paddedWidth = image.width + rowPadding / pixelStride
    val padded = Bitmap.createBitmap(paddedWidth, image.height, Bitmap.Config.ARGB_8888)
    padded.copyPixelsFromBuffer(buffer)
    if (rowPadding == 0) return padded
    val cropped = Bitmap.createBitmap(padded, 0, 0, image.width, image.height)
    padded.recycle()
    return cropped
  }

  private fun compress(bitmap: Bitmap): ByteArray {
    val out = ByteArrayOutputStream()
    bitmap.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
    return out.toByteArray()
  }

  private fun sha256(bytes: ByteArray): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
    return digest.joinToString("") { "%02x".format(it) }
  }

  // ── 收尾与错误文案 ─────────────────────────────────────────────────────

  private fun cleanup() {
    try {
      virtualDisplay?.release()
    } catch (_: Exception) {
    }
    virtualDisplay = null
    try {
      imageReader?.close()
    } catch (_: Exception) {
    }
    imageReader = null
    try {
      projection?.stop()
    } catch (_: Exception) {
    }
    projection = null
    closeQuietly()
    handlerThread?.quitSafely()
    handlerThread = null
    handler = null
  }

  private fun closeQuietly() {
    try {
      socket?.close()
    } catch (_: Exception) {
    }
    socket = null
  }

  private fun describe(error: Exception): String = when (error) {
    is CertificateException -> "桌面端证书指纹不匹配（可能存在中间人），请重新配对"
    is SSLException -> "与电脑的 TLS 握手失败，请确认桌面端证书与配对状态"
    is ConnectException -> "连不上电脑：请确认在同一局域网、电脑上已开启手机接入"
    is SocketTimeoutException -> "连接电脑超时，请检查 Wi-Fi 与电脑端状态"
    is SocketException -> "与电脑的连接已断开，投屏已停止"
    else -> "投屏失败：${error.message ?: error.javaClass.simpleName}"
  }

  private companion object {
    /** 协议版本：与桌面端 `cast::protocol::PROTOCOL_VERSION` 一致。 */
    const val PROTOCOL_VERSION = 1
    /** 帧头：len u32 + seq u32。 */
    const val PROTOCOL_HEADER_LEN = 8
    /** 长边上限：1280 是 3A 的验收口径（见 20 文 §7）。 */
    const val MAX_LONG_SIDE = 1280
    const val JPEG_QUALITY = 70
    const val HEARTBEAT_INTERVAL_MS = 5_000L
    const val REPORT_INTERVAL_MS = 1_000L
    const val IDLE_POLL_MS = 20L
    const val FRAME_WAIT_MS = 10L
    const val CONNECT_TIMEOUT_MS = 8_000
    const val HANDSHAKE_TIMEOUT_MS = 8_000
    const val READ_TIMEOUT_MS = 20_000
    const val REPLY_MAX_BYTES = 512
  }
}

/**
 * SPKI 固定 TrustManager（与 `modules/secure-http` 同一套语义）。
 *
 * 自签证书无法通过系统链验证，指纹比对本身就是完整的服务端身份校验；
 * 有意不委托系统 TrustManager，也不接受 pin 为空的连接（投屏比同步更敏感）。
 */
private class PinnedTrustManager(private val pin: String) : X509TrustManager {
  override fun checkClientTrusted(chain: Array<X509Certificate>, authType: String) {
    throw CertificateException("CastStream 不使用客户端证书")
  }

  override fun checkServerTrusted(chain: Array<X509Certificate>, authType: String) {
    val leaf = chain.firstOrNull() ?: throw CertificateException("服务器证书链为空")
    leaf.checkValidity()
    val digest = MessageDigest.getInstance("SHA-256").digest(leaf.publicKey.encoded)
    val hex = digest.joinToString("") { "%02x".format(it) }
    if (hex != pin.lowercase()) {
      throw CertificateException("桌面端证书指纹不匹配（可能存在中间人），已拒绝连接")
    }
  }

  override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()
}