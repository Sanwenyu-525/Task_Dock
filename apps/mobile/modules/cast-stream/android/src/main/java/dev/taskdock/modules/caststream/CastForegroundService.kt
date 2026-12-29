package dev.taskdock.modules.caststream

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import dev.taskdock.modules.inputcontrol.InputControlRuntime
import dev.taskdock.modules.localauth.RemoteSessionGate

/**
 * 投屏会话的前台服务（`foregroundServiceType="mediaProjection"`）。
 *
 * 为什么必须是前台服务：Android 10+ 起 `MediaProjection` 只能挂在
 * `mediaProjection` 类型的前台服务里，否则 `getMediaProjection` 直接抛异常。
 *
 * 边界（apps/mobile/AGENTS.md §1.1）：
 * - 只由用户显式开始的会话拉起，通知常驻且可一键停止；
 * - 会话结束 / 用户停止 / 连接断开 / 进程被杀一律 `stopSelf`，不做保活、不自动重连；
 * - `android:stopWithTask="true"`：用户从最近任务划掉应用即停止投屏。
 */
class CastForegroundService : Service() {
  private var session: CastSession? = null
  private var activeControlSessionId: String? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        stopSession()
        return START_NOT_STICKY
      }

      ACTION_START -> {
        val config = readConfig(intent)
        val data = readPermissionData(intent)
        if (config == null || data == null) {
          CastBridge.setState(CastBridge.STATE_ERROR, "投屏参数缺失，请重新点开始投屏")
          stopSelf()
          return START_NOT_STICKY
        }
        ensureChannel()
        activeControlSessionId = config.sessionId
        CastBridge.setDevice(
          config.deviceName,
          if (config.isControl) CastBridge.MODE_CONTROL else CastBridge.MODE_VIEW,
          config.sessionId
        )
        // 必须先 startForeground 再 getMediaProjection（Android 14 强制顺序）。
        startForegroundWithType(buildNotification(config))
        // 只终止可能残留的旧会话，不能调用 stopSession()：后者会 stopForeground + stopSelf，
        // 把本次刚拉起的前台服务一起停掉，投屏会在握手成功后被立刻打断（桌面端表现为 early eof）。
        session?.stop()
        session = null
        val next = CastSession(
          context = applicationContext,
          config = config,
          resultCode = intent.getIntExtra(EXTRA_RESULT_CODE, 0),
          permissionData = data,
          // 状态由 CastSession 收尾（正常停止 → idle，失败 → error 保留给界面展示）；
          // 服务只负责把自己收掉，不覆盖状态。
          onFinished = { stopSelfSafely() }
        )
        session = next
        next.start()
        return START_NOT_STICKY
      }

      else -> {
        // 系统重启服务（START_NOT_STICKY 下通常不会发生）：没有授权数据就直接结束。
        stopSelf()
        return START_NOT_STICKY
      }
    }
  }

  override fun onDestroy() {
    stopSession(notify = false)
    super.onDestroy()
  }

  private fun stopSession(notify: Boolean = true) {
    val controlId = activeControlSessionId
    activeControlSessionId = null
    session?.stop()
    session = null
    if (controlId != null) runCatching { InputControlRuntime.stopSession(controlId) }
    if (notify) {
      val state = CastBridge.snapshot().getString("state")
      if (state != CastBridge.STATE_ERROR) CastBridge.setState(CastBridge.STATE_IDLE)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }

  private fun stopSelfSafely() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
    stopSelf()
  }

  private fun startForegroundWithType(notification: Notification) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
    } else {
      startForeground(NOTIFICATION_ID, notification)
    }
  }

  private fun ensureChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return
    val channel = NotificationChannel(
      CHANNEL_ID,
      "手机投屏",
      NotificationManager.IMPORTANCE_LOW
    ).apply {
      description = "投屏会话进行中的常驻提示，可一键停止"
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun buildNotification(config: CastSessionConfig): Notification {
    val stopPending = PendingIntent.getService(
      this,
      1,
      Intent(this, CastForegroundService::class.java).setAction(ACTION_STOP),
      pendingFlags()
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, CHANNEL_ID)
    } else {
      @Suppress("DEPRECATION")
      Notification.Builder(this)
    }
    // 点通知回到应用：用系统给当前包的启动意图，避免硬编码 Activity 全名。
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch != null) {
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
      builder.setContentIntent(PendingIntent.getActivity(this, 0, launch, pendingFlags()))
    }
    val title = if (config.isControl) "手机正被电脑控制" else "正在投屏到 ${config.deviceName}"
    val text = if (config.isControl) {
      "电脑可操作本机触摸与导航键；点「停止」立即断开并释放屏幕采集"
    } else {
      "点「停止」结束投屏，结束即释放屏幕采集"
    }
    return builder
      .setContentTitle(title)
      .setContentText(text)
      .setSmallIcon(android.R.drawable.ic_menu_view)
      .setOngoing(true)
      .addAction(
        Notification.Action.Builder(null, "停止", stopPending).build()
      )
      .build()
  }

  private fun pendingFlags(): Int =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    } else {
      PendingIntent.FLAG_UPDATE_CURRENT
    }

  private fun readConfig(intent: Intent): CastSessionConfig? {
    val host = intent.getStringExtra(EXTRA_HOST)?.trim().orEmpty()
    val pin = intent.getStringExtra(EXTRA_PIN)?.trim().orEmpty()
    val ticket = intent.getStringExtra(EXTRA_TICKET)?.trim().orEmpty()
    val port = intent.getIntExtra(EXTRA_PORT, 0)
    if (host.isEmpty() || pin.isEmpty() || ticket.isEmpty() || port !in 1..65535) return null
    val rawSessionId = intent.getStringExtra(EXTRA_SESSION_ID)?.trim()?.lowercase()
    var controlSessionId: String? = null
    var scopes: List<String> = emptyList()
    if (!rawSessionId.isNullOrEmpty()) {
      if (!HEX32.matches(rawSessionId)) return null
      val rawScopes = intent.getStringArrayListExtra(EXTRA_SCOPES) ?: return null
      val normalized = RemoteSessionGate.normalizeScopes(rawScopes) ?: return null
      if ("SCREEN_VIEW" !in normalized || "INPUT_TOUCH" !in normalized) return null
      controlSessionId = rawSessionId
      scopes = normalized
    }
    return CastSessionConfig(
      host = host,
      port = port,
      pin = pin,
      ticket = ticket,
      deviceUid = intent.getStringExtra(EXTRA_DEVICE_UID).orEmpty(),
      deviceName = intent.getStringExtra(EXTRA_DEVICE_NAME)?.takeIf { it.isNotBlank() } ?: "电脑",
      targetFps = intent.getIntExtra(EXTRA_TARGET_FPS, DEFAULT_TARGET_FPS).coerceIn(1, 10),
      sessionId = controlSessionId,
      scopes = scopes
    )
  }

  private fun readPermissionData(intent: Intent): Intent? =
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(EXTRA_PERMISSION_DATA, Intent::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(EXTRA_PERMISSION_DATA)
    }

  companion object {
    const val ACTION_START = "dev.taskdock.cast.stream.START"
    const val ACTION_STOP = "dev.taskdock.cast.stream.STOP"

    private const val EXTRA_HOST = "host"
    private const val EXTRA_PORT = "port"
    private const val EXTRA_PIN = "pin"
    private const val EXTRA_TICKET = "ticket"
    private const val EXTRA_DEVICE_UID = "deviceUid"
    private const val EXTRA_DEVICE_NAME = "deviceName"
    private const val EXTRA_TARGET_FPS = "targetFps"
    private const val EXTRA_SESSION_ID = "controlSessionId"
    private const val EXTRA_SCOPES = "controlScopes"
    private const val EXTRA_RESULT_CODE = "resultCode"
    private const val EXTRA_PERMISSION_DATA = "permissionData"
    private val HEX32 = Regex("^[0-9a-f]{32}$")

    private const val CHANNEL_ID = "taskdock_cast"
    private const val NOTIFICATION_ID = 4711
    private const val DEFAULT_TARGET_FPS = 5

    /** 打包一次投屏会话的启动意图：参数全部显式，不读全局状态。 */
    fun startIntent(
      context: Context,
      config: CastSessionConfig,
      resultCode: Int,
      permissionData: Intent
    ): Intent = Intent(context, CastForegroundService::class.java).apply {
      action = ACTION_START
      putExtra(EXTRA_HOST, config.host)
      putExtra(EXTRA_PORT, config.port)
      putExtra(EXTRA_PIN, config.pin)
      putExtra(EXTRA_TICKET, config.ticket)
      putExtra(EXTRA_DEVICE_UID, config.deviceUid)
      putExtra(EXTRA_DEVICE_NAME, config.deviceName)
      putExtra(EXTRA_TARGET_FPS, config.targetFps)
      if (config.sessionId != null) {
        putExtra(EXTRA_SESSION_ID, config.sessionId)
        putStringArrayListExtra(EXTRA_SCOPES, ArrayList(config.scopes))
      }
      putExtra(EXTRA_RESULT_CODE, resultCode)
      putExtra(EXTRA_PERMISSION_DATA, permissionData)
    }

    fun stopIntent(context: Context): Intent =
      Intent(context, CastForegroundService::class.java).setAction(ACTION_STOP)
  }
}