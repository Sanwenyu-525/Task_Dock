package dev.taskdock.modules.inputcontrol

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.provider.Settings

/**
 * 输入控制运行时：cast-stream 原生模块与 JS 模块共用的唯一入口。
 * 所有输入必须经过 [TaskDockAccessibilityService] 的 [InputSessionGate] 校验后才会注入。
 */
object InputControlRuntime {
  /** 会话级违规回调（由 cast-stream 注册：终止投屏、撤销 RemoteSessionGate、释放资源）。 */
  @Volatile
  var violationHandler: ((sessionId: String, code: String) -> Unit)? = null

  fun isServiceEnabled(context: Context): Boolean {
    val resolver = context.contentResolver
    val enabled = try {
      Settings.Secure.getInt(resolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0) == 1
    } catch (_: Exception) {
      false
    }
    if (!enabled) return false
    val listed = try {
      Settings.Secure.getString(resolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES) ?: ""
    } catch (_: Exception) {
      ""
    }
    if (listed.isEmpty()) return false
    val component = ComponentName(context, TaskDockAccessibilityService::class.java)
    val targets = setOf(component.flattenToString(), component.flattenToShortString())
    return listed.split(':').any { it.trim() in targets }
  }

  fun capability(context: Context): Map<String, Any?> {
    val enabled = isServiceEnabled(context)
    val service = TaskDockAccessibilityService.instance
    return mapOf(
      "supported" to true,
      "accessibilityEnabled" to enabled,
      "serviceConnected" to (service != null),
      "input" to InputSessionGate.instance.snapshot().toMap()
    )
  }

  fun openAccessibilitySettings(context: Context) {
    val intent = Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    context.startActivity(intent)
  }

  /** 创建输入授权：无障碍未开启 / 未连接 / 非活动会话 / 未授予 INPUT_TOUCH 全部拒绝。 */
  fun startSession(context: Context, sessionId: String, scopes: List<String>): Map<String, Any?> {
    if (!isServiceEnabled(context)) {
      throw InputGateException("accessibility_unavailable", "无障碍服务未开启，无法接收电脑控制")
    }
    val service = TaskDockAccessibilityService.instance
      ?: throw InputGateException("accessibility_unavailable", "无障碍服务尚未连接，请重新开启")
    service.clearQueue(null)
    return InputSessionGate.instance.start(sessionId, scopes).toMap()
  }

  fun stopSession(sessionId: String? = null) {
    InputSessionGate.instance.stop(sessionId)
    TaskDockAccessibilityService.instance?.clearQueue(sessionId)
  }

  fun dispatchTouch(sessionId: String, seq: Long, plan: GesturePlan): InputDecision {
    val service = TaskDockAccessibilityService.instance
    if (service == null) {
      failUnavailable(sessionId)
      return InputDecision.Rejected("accessibility_unavailable")
    }
    if (!InputSessionGate.instance.snapshot().active) {
      return InputDecision.Rejected("no_active_input_session")
    }
    return service.dispatchTouch(sessionId, seq, plan)
  }

  fun dispatchKey(sessionId: String, seq: Long, key: NavKey): InputDecision {
    val service = TaskDockAccessibilityService.instance
    if (service == null) {
      failUnavailable(sessionId)
      return InputDecision.Rejected("accessibility_unavailable")
    }
    if (!InputSessionGate.instance.snapshot().active) {
      return InputDecision.Rejected("no_active_input_session")
    }
    return service.dispatchKey(sessionId, seq, key)
  }

  internal fun notifyViolation(sessionId: String, code: String) {
    try {
      violationHandler?.invoke(sessionId, code)
    } catch (_: Exception) {
      // 回调异常不影响门禁已进入的失败关闭状态。
    }
  }

  private fun failUnavailable(sessionId: String) {
    val snap = InputSessionGate.instance.snapshot()
    if (snap.active && snap.sessionId == sessionId) {
      InputSessionGate.instance.stop(sessionId)
      notifyViolation(sessionId, "accessibility_unavailable")
    }
  }
}