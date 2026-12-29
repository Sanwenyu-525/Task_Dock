package dev.taskdock.modules.caststream

import android.os.Bundle

/**
 * 投屏会话的进程内单一状态源。
 *
 * 为什么需要它：推流跑在 [CastForegroundService] 的线程里，而 JS 事件与状态查询在模块实例上；
 * 两者跨实例、跨线程，用一个线程安全的单例收敛，避免「模块被重建后状态丢失」。
 *
 * 约束（AGENTS.md §1.1）：只在用户显式开始的会话里处于 starting/streaming；
 * 会话结束必须回到 idle，不允许留下「保活待重连」的状态。
 */
object CastBridge {
  const val STATE_IDLE = "idle"
  const val STATE_STARTING = "starting"
  const val STATE_STREAMING = "streaming"
  const val STATE_ERROR = "error"

  const val MODE_VIEW = "view"
  const val MODE_CONTROL = "control"

  /** 事件回调：由模块在 OnCreate 时挂上（发送 onCastState）。 */
  @Volatile
  var emit: ((Bundle) -> Unit)? = null

  private val lock = Any()

  private var state: String = STATE_IDLE
  private var error: String? = null
  private var deviceName: String = ""
  private var mode: String = MODE_VIEW
  private var controlSessionId: String? = null
  private var frames: Long = 0
  private var bytes: Long = 0
  private var width: Int = 0
  private var height: Int = 0
  private var fps: Double = 0.0
  private var startedAt: Long = 0

  fun isActive(): Boolean = synchronized(lock) {
    state == STATE_STARTING || state == STATE_STREAMING
  }

  fun setState(next: String, message: String? = null) {
    synchronized(lock) {
      state = next
      error = message
      if (next == STATE_IDLE) {
        frames = 0
        bytes = 0
        fps = 0.0
        startedAt = 0
        width = 0
        height = 0
        deviceName = ""
        mode = MODE_VIEW
        controlSessionId = null
      }
    }
    publish()
  }

  fun setDevice(
    name: String,
    nextMode: String = MODE_VIEW,
    nextControlSessionId: String? = null
  ) {
    synchronized(lock) {
      deviceName = name
      mode = if (nextMode == MODE_CONTROL) MODE_CONTROL else MODE_VIEW
      controlSessionId = nextControlSessionId
    }
    publish()
  }

  /** 会话统计：首帧到达时带上真实分辨率。 */
  fun update(framesNow: Long, bytesNow: Long, fpsNow: Double, w: Int, h: Int) {
    synchronized(lock) {
      frames = framesNow
      bytes = bytesNow
      fps = fpsNow
      width = w
      height = h
      if (startedAt == 0L) startedAt = System.currentTimeMillis()
    }
    publish()
  }

  fun snapshot(): Bundle = synchronized(lock) {
    Bundle().apply {
      putString("state", state)
      putString("error", error)
      putString("deviceName", deviceName)
      putString("mode", mode)
      putString("controlSessionId", controlSessionId)
      putLong("frames", frames)
      putLong("bytes", bytes)
      putInt("width", width)
      putInt("height", height)
      putDouble("fps", fps)
      putLong("startedAt", startedAt)
    }
  }

  private fun publish() {
    val payload = snapshot()
    emit?.invoke(payload)
  }
}