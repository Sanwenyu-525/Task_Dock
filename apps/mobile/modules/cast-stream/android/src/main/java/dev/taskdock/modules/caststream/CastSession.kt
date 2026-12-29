package dev.taskdock.modules.caststream

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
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
import dev.taskdock.modules.inputcontrol.GesturePath
import dev.taskdock.modules.inputcontrol.InputControlRuntime
import dev.taskdock.modules.inputcontrol.InputDecision
import dev.taskdock.modules.inputcontrol.InputGateException
import dev.taskdock.modules.inputcontrol.NavKey
import dev.taskdock.modules.localauth.GateException
import dev.taskdock.modules.localauth.RemoteSessionGate
import dev.taskdock.modules.localauth.SessionState
import org.json.JSONArray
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
  val targetFps: Int,
  /** 受控模式（3B）的控制会话 ID；普通只读投屏为 null。 */
  val sessionId: String? = null,
  /** 受控模式授予的 scopes（规范顺序）；只读投屏为空。 */
  val scopes: List<String> = emptyList()
) {
  val isControl: Boolean get() = sessionId != null
}

/** 会话内部失败：带稳定 code 与可直接展示的中文说明。 */
private class CastFailure(val code: String, val userMessage: String) : Exception(userMessage)

/** 控制帧不合规（长度、JSON、字段越界、会话不匹配等）。 */
private class ControlFrameException : Exception()

/**
 * 一次投屏会话：连桌面 → 握手 → 抓帧 → 编码 → 发送。
 *
 * 受控模式（v2，`docs/mobile/22-android-remote-control.md`）下同一 TLS 连接双向复用：
 * 手机 → 桌面仍发 JPEG 帧；桌面 → 手机发 `[len u32 BE][JSON]` 控制帧。输入必须先经过
 * `RemoteSessionGate`（SESSION_ACTIVE）与 `InputSessionGate`（会话/序号/作用域）双重门禁。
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

  /** 用户停止或桌面发送 stop 帧：关闭连接后回到 idle，不展示为异常。 */
  @Volatile
  private var stopRequested = false

  /** 受控会话失败锁定的首个错误码与说明（并发回调只保留第一个）。 */
  @Volatile
  private var failureCode: String? = null

  @Volatile
  private var failureMessage: String? = null

  private var worker: Thread? = null
  private var controlReader: Thread? = null
  private var handlerThread: HandlerThread? = null
  private var handler: Handler? = null
  private var projection: MediaProjection? = null
  private var virtualDisplay: VirtualDisplay? = null
  private var imageReader: ImageReader? = null
  private var violationHandlerRef: ((String, String) -> Unit)? = null
  private var screenOffReceiver: BroadcastReceiver? = null

  @Volatile
  private var socket: SSLSocket? = null

  private val controlEnabled: Boolean get() = config.isControl
  private val sessionId: String get() = config.sessionId.orEmpty()

  fun start() {
    running = true
    if (controlEnabled) registerScreenOffReceiver()
    handlerThread = HandlerThread("taskdock-cast-projection").also { it.start() }
    handler = Handler(handlerThread!!.looper)
    worker = Thread({ runLoop() }, "taskdock-cast-stream").also { it.start() }
  }

  /**
   * 停止会话：只置标志并关 socket（让阻塞读立刻返回），真正的清理在 worker 的 finally 里。
   * 不在调用线程 join：调用方通常是主线程（通知动作/前端点停止）。
   */
  fun stop() {
    stopRequested = true
    running = false
    closeQuietly()
  }

  private fun failControl(code: String, message: String) {
    if (failureCode == null) {
      failureCode = code
      failureMessage = message
    }
    running = false
    closeQuietly()
  }

  /** 受控会话期间监听息屏：锁屏/息屏立刻结束控制并释放采集与输入门禁。 */
  private fun registerScreenOffReceiver() {
    if (screenOffReceiver != null) return
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(receiverContext: Context?, intent: Intent?) {
        if (intent?.action == Intent.ACTION_SCREEN_OFF && controlEnabled && running) {
          failControl("device_locked", controlErrorMessage("device_locked"))
        }
      }
    }
    val filter = IntentFilter(Intent.ACTION_SCREEN_OFF)
    try {
      val appContext = context.applicationContext
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        appContext.registerReceiver(receiver, filter, Context.RECEIVER_EXPORTED)
      } else {
        appContext.registerReceiver(receiver, filter)
      }
      screenOffReceiver = receiver
    } catch (_: Exception) {
      // 系统拒绝注册时不阻断会话：下一次输入仍会经过锁屏门禁并被拒绝结束。
    }
  }

  private fun unregisterScreenOffReceiver() {
    val receiver = screenOffReceiver ?: return
    screenOffReceiver = null
    try {
      context.applicationContext.unregisterReceiver(receiver)
    } catch (_: Exception) {
    }
  }

  private fun runLoop() {
    var reason = "ended"
    var errorMessage: String? = null
    try {
      CastBridge.setState(CastBridge.STATE_STARTING)
      val real = realScreenSize()
      val size = captureSize(real.first, real.second)
      val grantJson = if (controlEnabled) prepareControlBeforeConnect() else null
      val ssl = openSocket()
      socket = ssl
      // 只创建一个缓冲输入流：握手回复与后续控制帧共用，避免预读字节被丢弃。
      val input = BufferedInputStream(ssl.inputStream)
      sendHandshake(ssl, size, grantJson)
      val reply = readReply(input)
      if (reply == null || !reply.optBoolean("ok", false)) {
        val code = reply?.optString("error").orEmpty()
        throw CastFailure("handshake_rejected", handshakeRejectMessage(code))
      }
      if (controlEnabled) {
        // 握手通过后输入流只承载桌面控制帧：取消读超时，断线由读线程感知。
        ssl.soTimeout = 0
        activateControl(input, real.first, real.second)
      }
      startProjection(size)
      CastBridge.setState(CastBridge.STATE_STREAMING)
      pumpFrames(ssl, size)
      val code = failureCode
      when {
        stopRequested -> reason = "stopped"
        code != null -> {
          reason = code
          errorMessage = failureMessage ?: controlErrorMessage(code)
        }
        else -> reason = "ended"
      }
    } catch (failure: CastFailure) {
      if (stopRequested) {
        reason = "stopped"
      } else {
        reason = failure.code
        errorMessage = failure.userMessage
      }
    } catch (error: Exception) {
      val code = failureCode
      when {
        stopRequested -> {
          reason = "stopped"
        }
        code != null -> {
          reason = code
          errorMessage = failureMessage ?: controlErrorMessage(code)
        }
        controlEnabled -> {
          reason = "connection_closed"
          errorMessage = controlErrorMessage("connection_closed")
        }
        else -> {
          reason = "failed"
          errorMessage = describe(error)
        }
      }
    } finally {
      running = false
      finishControl(reason)
      cleanup()
      if (errorMessage != null) {
        CastBridge.setState(CastBridge.STATE_ERROR, errorMessage)
      } else if (CastBridge.snapshot().getString("state") != CastBridge.STATE_ERROR) {
        CastBridge.setState(CastBridge.STATE_IDLE)
      }
      onFinished(reason)
    }
  }

  // ── 受控模式：门禁与输入 ────────────────────────────────────────────────

  /** 连接前校验收到的有效 grant 并推进到 SESSION_ESTABLISHING；返回 v2 握手内嵌的 grant JSON。 */
  private fun prepareControlBeforeConnect(): String {
    val gate = RemoteSessionGate.instance
    return try {
      val grant = gate.getGrantForHandshake(sessionId)
      gate.beginSessionEstablishing(sessionId)
      JSONObject(grant.toMap()).toString()
    } catch (error: GateException) {
      throw CastFailure(error.code, controlErrorMessage(error.code))
    }
  }

  /** 握手已被桌面接受：消费本地 grant → SESSION_ACTIVE，并启动输入门禁与违规回调。 */
  private fun activateControl(
    input: BufferedInputStream,
    screenWidth: Int,
    screenHeight: Int
  ) {
    try {
      RemoteSessionGate.instance.activateSession(sessionId)
    } catch (error: GateException) {
      throw CastFailure(error.code, controlErrorMessage(error.code))
    }
    try {
      InputControlRuntime.startSession(context, sessionId, config.scopes)
    } catch (error: InputGateException) {
      throw CastFailure(error.code, controlErrorMessage(error.code))
    }
    val handlerRef: (String, String) -> Unit = { sid, code ->
      if (sid == sessionId && running) {
        failControl(code, controlErrorMessage(code))
      }
    }
    violationHandlerRef = handlerRef
    InputControlRuntime.violationHandler = handlerRef
    startControlReader(input, screenWidth, screenHeight)
  }

  private fun startControlReader(
    input: BufferedInputStream,
    screenWidth: Int,
    screenHeight: Int
  ) {
    controlReader = Thread({
      readControlLoop(input, screenWidth, screenHeight)
    }, "taskdock-cast-control").also { it.start() }
  }

  private fun readControlLoop(
    input: BufferedInputStream,
    screenWidth: Int,
    screenHeight: Int
  ) {
    try {
      while (running) {
        val header = readExact(input, 4)
        if (header == null) {
          if (running && failureCode == null && !stopRequested) {
            failControl("connection_closed", controlErrorMessage("connection_closed"))
          }
          return
        }
        val length = ((header[0].toInt() and 0xFF) shl 24) or
          ((header[1].toInt() and 0xFF) shl 16) or
          ((header[2].toInt() and 0xFF) shl 8) or
          (header[3].toInt() and 0xFF)
        if (length <= 0 || length > MAX_CONTROL_FRAME_BYTES) {
          failControl("protocol_violation", controlErrorMessage("protocol_violation"))
          return
        }
        val payload = readExact(input, length)
        if (payload == null) {
          if (running && failureCode == null && !stopRequested) {
            failControl("connection_closed", controlErrorMessage("connection_closed"))
          }
          return
        }
        val frame = try {
          JSONObject(String(payload, Charsets.UTF_8))
        } catch (_: Exception) {
          throw ControlFrameException()
        }
        handleControlFrame(frame, screenWidth, screenHeight)
        if (!running) return
      }
    } catch (_: ControlFrameException) {
      failControl("protocol_violation", controlErrorMessage("protocol_violation"))
    } catch (_: Exception) {
      if (running && failureCode == null && !stopRequested) {
        failControl("connection_closed", controlErrorMessage("connection_closed"))
      }
    }
  }

  private fun handleControlFrame(frame: JSONObject, screenWidth: Int, screenHeight: Int) {
    val type = frame.opt("t") as? String ?: throw ControlFrameException()
    val session = frame.opt("session") as? String ?: throw ControlFrameException()
    if (session != sessionId) throw ControlFrameException()
    if (type == "stop") {
      stopRequested = true
      running = false
      closeQuietly()
      return
    }
    val seq = strictLong(frame, "seq", 1L, 0xFFFFFFFFL)
    val decision: InputDecision = when (type) {
      "tap" -> {
        val x = unitNumber(frame, "x")
        val y = unitNumber(frame, "y")
        val plan = GesturePath.buildTap(x, y, screenWidth, screenHeight)
          ?: throw ControlFrameException()
        InputControlRuntime.dispatchTouch(sessionId, seq, plan)
      }
      "long" -> {
        val x = unitNumber(frame, "x")
        val y = unitNumber(frame, "y")
        val ms = strictLong(frame, "ms", 400L, 2000L).toInt()
        val plan = GesturePath.buildLongPress(x, y, screenWidth, screenHeight, ms)
          ?: throw ControlFrameException()
        InputControlRuntime.dispatchTouch(sessionId, seq, plan)
      }
      "swipe" -> {
        val points = parsePoints(frame)
        val ms = strictLong(frame, "ms", 20L, 2000L).toInt()
        val plan = GesturePath.buildSwipe(points, screenWidth, screenHeight, ms)
          ?: throw ControlFrameException()
        InputControlRuntime.dispatchTouch(sessionId, seq, plan)
      }
      "key" -> {
        val raw = frame.opt("key") as? String ?: throw ControlFrameException()
        val key = NavKey.parse(raw) ?: throw ControlFrameException()
        InputControlRuntime.dispatchKey(sessionId, seq, key)
      }
      else -> throw ControlFrameException()
    }
    if (decision is InputDecision.Rejected) {
      failControl(decision.code, controlErrorMessage(decision.code))
    }
  }

  private fun readExact(input: BufferedInputStream, length: Int): ByteArray? {
    val buffer = ByteArray(length)
    var offset = 0
    while (offset < length) {
      val read = input.read(buffer, offset, length - offset)
      if (read < 0) return null
      offset += read
    }
    return buffer
  }

  private fun unitNumber(obj: JSONObject, key: String): Double {
    val raw = obj.opt(key) as? Number ?: throw ControlFrameException()
    val value = raw.toDouble()
    if (!value.isFinite() || value < 0.0 || value > 1.0) throw ControlFrameException()
    return value
  }

  private fun strictLong(obj: JSONObject, key: String, min: Long, max: Long): Long {
    val raw = obj.opt(key) as? Number ?: throw ControlFrameException()
    val asDouble = raw.toDouble()
    if (!asDouble.isFinite() || asDouble % 1.0 != 0.0) throw ControlFrameException()
    val value = raw.toLong()
    if (asDouble != value.toDouble() || value < min || value > max) throw ControlFrameException()
    return value
  }

  private fun parsePoints(frame: JSONObject): List<Pair<Double, Double>> {
    val raw = frame.opt("pts") as? JSONArray ?: throw ControlFrameException()
    if (raw.length() < MIN_SWIPE_POINTS || raw.length() > MAX_SWIPE_POINTS) throw ControlFrameException()
    val points = ArrayList<Pair<Double, Double>>(raw.length())
    for (index in 0 until raw.length()) {
      val pair = raw.opt(index) as? JSONArray ?: throw ControlFrameException()
      if (pair.length() != 2) throw ControlFrameException()
      val x = (pair.opt(0) as? Number)?.toDouble() ?: throw ControlFrameException()
      val y = (pair.opt(1) as? Number)?.toDouble() ?: throw ControlFrameException()
      if (!x.isFinite() || !y.isFinite() || x < 0.0 || x > 1.0 || y < 0.0 || y > 1.0) {
        throw ControlFrameException()
      }
      points.add(x to y)
    }
    return points
  }

  /** 收尾：停输入门禁、清队列、解除违规回调、推进本地门禁到终态（幂等，不抛出）。 */
  private fun finishControl(reason: String) {
    if (!controlEnabled) return
    val id = sessionId
    val handlerRef = violationHandlerRef
    if (handlerRef != null && InputControlRuntime.violationHandler === handlerRef) {
      InputControlRuntime.violationHandler = null
    }
    violationHandlerRef = null
    runCatching { InputControlRuntime.stopSession(id) }
    runCatching {
      val gate = RemoteSessionGate.instance
      val state = gate.snapshot().state
      if (state == SessionState.IDLE.name ||
        state == SessionState.SESSION_FAILED.name ||
        state == SessionState.SESSION_REVOKED.name ||
        state == SessionState.SESSION_EXPIRED.name
      ) {
        return@runCatching
      }
      val safeReason = when {
        stopRequested || reason == "stopped" -> "stopped"
        reason in CONTROL_SAFE_REASONS -> reason
        else -> "connection_closed"
      }
      if (state == SessionState.SESSION_ACTIVE.name) {
        gate.revoke(id, safeReason)
      } else {
        gate.fail(id, safeReason)
      }
    }
  }

  // ── 采集尺寸 ────────────────────────────────────────────────────────────

  private fun realScreenSize(): Pair<Int, Int> {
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
    return max(width, 1) to max(height, 1)
  }

  private fun captureSize(width: Int, height: Int): Pair<Int, Int> {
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

  private fun sendHandshake(ssl: SSLSocket, size: Pair<Int, Int>, grantJson: String?) {
    val payload = JSONObject().apply {
      put("v", if (controlEnabled) PROTOCOL_VERSION_CONTROL else PROTOCOL_VERSION)
      put("ticket", config.ticket)
      put("device", config.deviceUid)
      put("w", size.first)
      put("h", size.second)
      put("fmt", "jpeg")
      put("fps", config.targetFps)
      if (controlEnabled) {
        put("session_id", sessionId)
        put("scopes", JSONArray(config.scopes))
        if (grantJson != null) put("grant", JSONObject(grantJson))
      }
    }.toString() + "\n"
    val out = ssl.outputStream
    out.write(payload.toByteArray(Charsets.UTF_8))
    out.flush()
  }

  /** 读一行握手回复；解析失败返回 null，失败原因由调用方按 `error` 映射。 */
  private fun readReply(input: BufferedInputStream): JSONObject? {
    val buffer = ByteArray(REPLY_MAX_BYTES)
    var length = 0
    while (length < buffer.size) {
      val next = input.read()
      if (next == -1) return null
      if (next == '\n'.code) break
      buffer[length] = next.toByte()
      length += 1
    }
    if (length == 0) return null
    val text = String(buffer, 0, length, Charsets.UTF_8)
    return try {
      JSONObject(text)
    } catch (_: Exception) {
      null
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
    unregisterScreenOffReceiver()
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
    controlReader = null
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

  private fun handshakeRejectMessage(code: String): String = when (code) {
    "grant_invalid", "grant_consumed", "grant_scope_mismatch", "unauthorized" ->
      "桌面端拒绝了控制授权（$code），请重新发起远程控制"
    "busy" -> "电脑端已有投屏或控制会话，请稍后再试"
    "invalid_control" -> "受控会话参数无效，请重新发起"
    else -> "桌面端拒绝了投屏会话（${code.ifEmpty { "unknown" }}）"
  }

  private fun controlErrorMessage(code: String): String = when (code) {
    "device_locked" -> "手机已锁屏或息屏，远程控制已停止"
    "blocked_window" -> "手机当前停留在系统认证或敏感页面，远程控制已停止"
    "accessibility_unavailable" -> "无障碍服务不可用，远程控制已停止"
    "injection_cancelled" -> "手势注入被系统取消，远程控制已停止"
    "injection_failed" -> "手势注入失败，远程控制已停止"
    "replay" -> "控制指令序号重复，已停止远程控制"
    "protocol_violation" -> "收到不合规的控制指令，已停止远程控制"
    "scope_denied" -> "未授予输入控制权限，已停止远程控制"
    "session_inactive", "no_active_input_session", "session_expired", "grant_expired",
    "request_expired", "grant_consumed", "grant_not_ready" -> "控制会话已失效，请重新发起"
    "session_mismatch" -> "控制会话不匹配，已停止远程控制"
    "connection_closed" -> "与电脑的连接已断开，受控会话已结束"
    "grant_invalid", "unauthorized", "handshake_rejected" -> "桌面端拒绝了控制授权，请重新发起"
    else -> "远程控制已停止（$code）"
  }

  private companion object {
    /** 只读投屏协议版本：与桌面端 `cast::protocol::PROTOCOL_VERSION` 一致。 */
    const val PROTOCOL_VERSION = 1
    /** 受控模式协议版本：与桌面端 `cast::protocol::PROTOCOL_VERSION_CONTROL` 一致。 */
    const val PROTOCOL_VERSION_CONTROL = 2
    /** 帧头：len u32 + seq u32。 */
    const val PROTOCOL_HEADER_LEN = 8
    /** 控制帧上限：与桌面端 `control::protocol::MAX_CONTROL_FRAME_BYTES` 一致。 */
    const val MAX_CONTROL_FRAME_BYTES = 8192
    const val MIN_SWIPE_POINTS = 2
    const val MAX_SWIPE_POINTS = 64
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
    val CONTROL_SAFE_REASONS = setOf(
      "connection_closed",
      "protocol_violation",
      "device_locked",
      "blocked_window",
      "accessibility_unavailable",
      "injection_failed",
      "injection_cancelled",
      "grant_expired",
      "grant_consumed",
      "grant_invalid",
      "unauthorized",
      "handshake_rejected"
    )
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