// 系统栏空隙（Android WindowInsets）：只回答当前 Activity 的 systemBars + displayCutout 空隙。
//
// 安全/隐私边界：
// - 只读 WindowInsets，不修改系统栏状态、不申请权限、不写日志；
// - Activity 未就绪或还没分发 insets 时返回 null，由 JS 侧退回兜底计算。
package dev.taskdock.modules.windowinsets

import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WindowInsetsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WindowInsets")

    // 读 decorView 的根 WindowInsets 需要在主线程；只做一次轻量读取，无监听/轮询。
    AsyncFunction("getInsetsAsync") {
      val decorView = appContext.currentActivity?.window?.decorView
      val insets = if (decorView != null) ViewCompat.getRootWindowInsets(decorView) else null
      val density = appContext.reactContext?.resources?.displayMetrics?.density ?: 0f
      if (insets == null || density <= 0f) {
        null
      } else {
        val bars = insets.getInsets(
          WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
        )
        mapOf(
          "top" to bars.top.toDouble() / density,
          "bottom" to bars.bottom.toDouble() / density
        )
      }
    }.runOnQueue(Queues.MAIN)
  }
}