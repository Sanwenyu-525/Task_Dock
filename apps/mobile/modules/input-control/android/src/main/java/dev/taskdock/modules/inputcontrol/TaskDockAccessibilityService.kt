package dev.taskdock.modules.inputcontrol

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.app.KeyguardManager
import android.graphics.Path
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.Process
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityWindowInfo
import dev.taskdock.modules.localauth.GateException
import dev.taskdock.modules.localauth.RemoteSessionGate

/**
 * Task Dock 远程控制无障碍服务（`docs/mobile/22-android-remote-control.md` §7）。
 *
 * 只做两件事：`dispatchGesture` 注入点击 / 长按 / 滑动，`performGlobalAction` 注入返回 / Home / 最近任务。
 * 不读取界面节点文本、不查找控件、不做跨应用自动化；服务被系统或用户关闭时，所有执行立即失败并结束会话。
 * 执行前必须通过 [InputSessionGate]（活动会话 + scope + 未锁屏 / 非系统窗口 + seq 严格递增）。
 */
class TaskDockAccessibilityService : AccessibilityService() {
  companion object {
    @Volatile
    var instance: TaskDockAccessibilityService? = null
      private set

    private const val MAX_QUEUE = 16
  }

  private data class QueuedCommand(
    val sessionId: String,
    val seq: Long,
    val gesture: GesturePlan?,
    val key: NavKey?
  )

  private val lock = Any()
  private val queue = ArrayDeque<QueuedCommand>()
  private var inFlight = false
  private var workerThread: HandlerThread? = null
  private var worker: Handler? = null

  override fun onServiceConnected() {
    super.onServiceConnected()
    workerThread?.quitSafely()
    val thread = HandlerThread("TaskDockInput", Process.THREAD_PRIORITY_FOREGROUND)
    thread.start()
    workerThread = thread
    worker = Handler(thread.looper)
    synchronized(lock) {
      queue.clear()
      inFlight = false
    }
    instance = this
  }

  override fun onAccessibilityEvent(event: AccessibilityEvent?) {
    // 明确不读取 / 不处理界面内容。
  }

  override fun onInterrupt() {
    clearQueue(null)
  }

  override fun onDestroy() {
    clearQueue(null)
    instance = null
    workerThread?.quitSafely()
    workerThread = null
    worker = null
    super.onDestroy()
  }

  /** 当前是否处于锁屏 / 息屏 / 系统窗口（认证页、权限弹窗、通知栏等）：非空即拒绝注入。 */
  fun blockedReason(): String? {
    val keyguard = getSystemService(KeyguardManager::class.java)
    if (keyguard?.isKeyguardLocked == true) return "device_locked"
    val power = getSystemService(PowerManager::class.java)
    if (power?.isInteractive == false) return "device_locked"
    val active = try {
      windows?.firstOrNull { it.isActive }
    } catch (_: Exception) {
      null
    }
    if (active != null) {
      val type = active.type
      val title = active.title?.toString()?.lowercase() ?: ""
      if (type == AccessibilityWindowInfo.TYPE_SYSTEM) return "blocked_window"
      if (title.contains("biometricprompt") || title.contains("confirm") || title.contains("credential") ||
        title.contains("keyguard") || title.contains("systemui") || title.contains("permissioncontroller")
      ) {
        return "blocked_window"
      }
    }
    return null
  }

  fun dispatchTouch(sessionId: String, seq: Long, plan: GesturePlan): InputDecision {
    return authorizeAndEnqueue(sessionId, seq, plan, null)
  }

  fun dispatchKey(sessionId: String, seq: Long, key: NavKey): InputDecision {
    return authorizeAndEnqueue(sessionId, seq, null, key)
  }

  internal fun clearQueue(sessionId: String?) {
    synchronized(lock) {
      if (sessionId == null) {
        queue.clear()
      } else {
        queue.removeAll { it.sessionId == sessionId }
      }
    }
  }

  private fun authorizeAndEnqueue(
    sessionId: String,
    seq: Long,
    gesture: GesturePlan?,
    key: NavKey?
  ): InputDecision {
    val blocked = blockedReason()
    val decision = InputSessionGate.instance.authorize(sessionId, seq, key, blocked)
    if (decision is InputDecision.Rejected) {
      failSession(sessionId, decision.code)
      return decision
    }
    try {
      // 只有成功通过门禁的输入指令才刷新 5 分钟空闲窗口（仅看画面不算输入）。
      RemoteSessionGate.instance.noteInput(sessionId)
    } catch (error: GateException) {
      failSession(sessionId, error.code)
      return InputDecision.Rejected(error.code)
    }
    val w = worker
    if (w == null) {
      failSession(sessionId, "accessibility_unavailable")
      return InputDecision.Rejected("accessibility_unavailable")
    }
    synchronized(lock) {
      if (queue.size >= MAX_QUEUE) queue.removeFirst()
      queue.addLast(QueuedCommand(sessionId, seq, gesture, key))
      if (!inFlight) {
        inFlight = true
        w.post { dispatchNext() }
      }
    }
    return InputDecision.Allowed
  }

  /** 在独立 HandlerThread 串行执行：同一时刻只有一条指令在系统手势通道中。 */
  private fun dispatchNext() {
    val cmd: QueuedCommand? = synchronized(lock) {
      val snap = InputSessionGate.instance.snapshot()
      if (!snap.active || snap.sessionId == null || queue.isEmpty()) {
        queue.clear()
        inFlight = false
        null
      } else {
        val next = queue.removeFirst()
        if (next.sessionId != snap.sessionId) {
          queue.clear()
          inFlight = false
          null
        } else {
          next
        }
      }
    }
    if (cmd == null) return
    when {
      cmd.gesture != null -> executeGesture(cmd)
      cmd.key != null -> executeKey(cmd)
      else -> failAndFinish(cmd.sessionId, "protocol_violation")
    }
  }

  private fun executeGesture(cmd: QueuedCommand) {
    val plan = cmd.gesture ?: return failAndFinish(cmd.sessionId, "protocol_violation")
    val gesture = try {
      val path = Path()
      val first = plan.points.first()
      path.moveTo(first.first, first.second)
      if (plan.points.size == 1) {
        path.lineTo(first.first, first.second)
      } else {
        for (i in 1 until plan.points.size) {
          path.lineTo(plan.points[i].first, plan.points[i].second)
        }
      }
      val stroke = GestureDescription.StrokeDescription(path, 0L, plan.durationMs.toLong().coerceAtLeast(1L))
      GestureDescription.Builder().addStroke(stroke).build()
    } catch (_: Exception) {
      failAndFinish(cmd.sessionId, "injection_failed")
      return
    }
    val callback = object : GestureResultCallback() {
      override fun onCompleted(gestureDescription: GestureDescription?) {
        finishCurrent()
      }

      override fun onCancelled(gestureDescription: GestureDescription?) {
        failAndFinish(cmd.sessionId, "injection_cancelled")
      }
    }
    val accepted = try {
      dispatchGesture(gesture, callback, worker)
    } catch (_: Exception) {
      false
    }
    if (!accepted) failAndFinish(cmd.sessionId, "injection_failed")
  }

  private fun executeKey(cmd: QueuedCommand) {
    val action = when (cmd.key) {
      NavKey.BACK -> GLOBAL_ACTION_BACK
      NavKey.HOME -> GLOBAL_ACTION_HOME
      NavKey.RECENTS -> GLOBAL_ACTION_RECENTS
      null -> null
    }
    if (action == null) {
      failAndFinish(cmd.sessionId, "protocol_violation")
      return
    }
    val ok = try {
      performGlobalAction(action)
    } catch (_: Exception) {
      false
    }
    if (!ok) failAndFinish(cmd.sessionId, "injection_failed") else finishCurrent()
  }

  private fun finishCurrent() {
    val w = worker
    if (w == null) {
      synchronized(lock) { inFlight = false }
      return
    }
    w.post { dispatchNext() }
  }

  private fun failAndFinish(sessionId: String, code: String) {
    synchronized(lock) {
      queue.clear()
      inFlight = false
    }
    failSession(sessionId, code)
  }

  private fun failSession(sessionId: String, code: String) {
    val snap = InputSessionGate.instance.snapshot()
    if (!snap.active || snap.sessionId != sessionId) return
    InputSessionGate.instance.stop(sessionId)
    synchronized(lock) { queue.clear() }
    InputControlRuntime.notifyViolation(sessionId, code)
  }
}