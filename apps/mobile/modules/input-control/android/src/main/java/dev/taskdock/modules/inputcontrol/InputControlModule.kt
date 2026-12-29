package dev.taskdock.modules.inputcontrol

import android.content.Context
import android.content.res.Resources
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private class InputControlException(code: String, message: String) :
  CodedException(code, message, null)

/**
 * 无障碍输入控制 Expo 模块（`docs/mobile/22-android-remote-control.md` §8.1）。
 *
 * JS 只能检查无障碍状态、跳转系统设置、创建 / 停止输入授权；正式控制指令由 cast-stream 原生读线程
 * 直接调用 [InputControlRuntime]，JS 不暴露任意注入通道。`dispatchTouchAsync` / `dispatchKeyAsync`
 * 仅用于设备侧验证与调试，同样必须通过 [InputSessionGate] 校验。
 */
class InputControlModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("InputControl")

    AsyncFunction("getCapabilityAsync") {
      val context = appContext.reactContext ?: appContext.currentActivity
      if (context == null) {
        return@AsyncFunction mapOf(
          "supported" to false,
          "accessibilityEnabled" to false,
          "serviceConnected" to false,
          "input" to InputSessionGate.instance.snapshot().toMap()
        )
      }
      InputControlRuntime.capability(context)
    }

    AsyncFunction("openAccessibilitySettingsAsync") {
      val context = appContext.currentActivity ?: appContext.reactContext
      if (context != null) InputControlRuntime.openAccessibilitySettings(context)
      true
    }

    AsyncFunction("getInputStateAsync") { InputSessionGate.instance.snapshot().toMap() }

    AsyncFunction("startSessionInputAsync") { sessionId: String, scopes: List<String> ->
      val context = appContext.reactContext ?: appContext.currentActivity
        ?: throw InputControlException("ERR_ACCESSIBILITY_UNAVAILABLE", "应用上下文不可用，无法开启输入控制")
      try {
        InputControlRuntime.startSession(context, sessionId, scopes)
      } catch (error: InputGateException) {
        throw InputControlException("ERR_" + error.code.uppercase(), error.message ?: "无法创建输入授权")
      }
    }

    AsyncFunction("stopSessionInputAsync") { sessionId: String? ->
      InputControlRuntime.stopSession(sessionId)
      InputSessionGate.instance.snapshot().toMap()
    }

    AsyncFunction("dispatchTouchAsync") { sessionId: String, seq: Long, command: Map<String, Any?> ->
      val context = appContext.reactContext ?: appContext.currentActivity
        ?: throw InputControlException("ERR_INVALID_REQUEST", "应用上下文不可用")
      val metrics = context.resources.displayMetrics
      val plan = parseTouchPlan(command, metrics)
        ?: return@AsyncFunction rejected(sessionId, "protocol_violation")
      decisionToMap(InputControlRuntime.dispatchTouch(sessionId, seq, plan))
    }

    AsyncFunction("dispatchKeyAsync") { sessionId: String, seq: Long, key: String ->
      val parsed = NavKey.parse(key) ?: return@AsyncFunction rejected(sessionId, "protocol_violation")
      decisionToMap(InputControlRuntime.dispatchKey(sessionId, seq, parsed))
    }
  }

  private fun parseTouchPlan(command: Map<String, Any?>, metrics: android.util.DisplayMetrics): GesturePlan? {
    val width = metrics.widthPixels
    val height = metrics.heightPixels
    return when (command["t"] as? String) {
      "tap" -> {
        val x = number(command["x"]) ?: return null
        val y = number(command["y"]) ?: return null
        GesturePath.buildTap(x, y, width, height)
      }
      "long" -> {
        val x = number(command["x"]) ?: return null
        val y = number(command["y"]) ?: return null
        val ms = number(command["ms"])?.toInt() ?: return null
        GesturePath.buildLongPress(x, y, width, height, ms)
      }
      "swipe" -> {
        val ptsRaw = command["pts"] as? List<*> ?: return null
        val pts = ptsRaw.map { raw ->
          val pair = raw as? List<*> ?: return null
          if (pair.size != 2) return null
          val x = number(pair[0]) ?: return null
          val y = number(pair[1]) ?: return null
          x to y
        }
        val ms = number(command["ms"])?.toInt() ?: return null
        GesturePath.buildSwipe(pts, width, height, ms)
      }
      else -> null
    }
  }

  private fun number(value: Any?): Double? = (value as? Number)?.toDouble()

  private fun rejected(sessionId: String, code: String): Map<String, Any?> {
    InputControlRuntime.stopSession(sessionId)
    InputControlRuntime.notifyViolation(sessionId, code)
    return mapOf("allowed" to false, "code" to code)
  }

  private fun decisionToMap(decision: InputDecision): Map<String, Any?> = when (decision) {
    is InputDecision.Allowed -> mapOf("allowed" to true, "code" to null)
    is InputDecision.Rejected -> mapOf("allowed" to false, "code" to decision.code)
  }
}