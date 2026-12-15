package dev.taskdock.modules.caststream

import android.os.Build
import expo.modules.kotlin.Promise
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/** 投屏相关的可编码异常：code 供 JS 分支判断，message 直接可展示。 */
private class CastStreamException(code: String, message: String) :
  CodedException(code, message, null)

/**
 * 手机端投屏模块（对应 `docs/mobile/20-cast-streaming.md`）。
 *
 * JS 侧只需三步：`startCast({host,port,pin,ticket,...})` → 系统授权 → 前台服务推流。
 * 状态只通过 `onCastState` 事件与 `getCastStatus()` 暴露，不额外维护影子状态。
 */
class CastStreamModule : Module() {
  // 授权对话框是挂起等待的：必须有一个主线程作用域承载。
  private val moduleScope = CoroutineScope(Dispatchers.Main)

  private lateinit var consentLauncher:
    AppContextActivityResultLauncher<ProjectionConsentInput, ProjectionConsentResult>

  private var pendingPromise: Promise? = null

  override fun definition() = ModuleDefinition {
    Name("CastStream")
    Events("onCastState")

    OnCreate {
      // 事件出口：服务里跨线程更新 CastBridge，模块在就发事件，模块销毁后 emit 为 null。
      CastBridge.emit = { payload -> sendEvent("onCastState", payload) }
    }

    RegisterActivityContracts {
      consentLauncher = registerForActivityResult(ProjectionConsentContract()) { _, _ ->
        // 走到这里说明授权过程中 Activity 被系统重建，挂起等待的那次调用已不可能接上。
        pendingPromise?.reject(
          CastStreamException("ERR_CAST_INTERRUPTED", "投屏授权过程中界面被重建，请重新点开始投屏")
        )
        pendingPromise = null
        CastBridge.setState(CastBridge.STATE_IDLE)
      }
    }

    AsyncFunction("getCastStatusAsync") { CastBridge.snapshot() }

    AsyncFunction("startCastAsync") { options: Map<String, Any?>, promise: Promise ->
      if (CastBridge.isActive()) {
        throw CastStreamException("ERR_CAST_ALREADY_ACTIVE", "已经有一个投屏会话在进行中")
      }
      if (pendingPromise != null) {
        throw CastStreamException("ERR_CAST_ALREADY_ACTIVE", "正在等待上一次投屏授权结果")
      }
      val config = parseConfig(options)
        ?: throw CastStreamException("ERR_CAST_INVALID_OPTIONS", "投屏参数不完整（需要 host/port/pin/ticket）")
      pendingPromise = promise
      moduleScope.launch {
        try {
          // 系统屏幕采集授权：必须在主线程拉起，回调结果带 resultCode + Intent。
          val result = consentLauncher.launch(ProjectionConsentInput())
          if (!result.granted || result.data == null) {
            CastBridge.setState(CastBridge.STATE_IDLE)
            promise.reject(
              CastStreamException("ERR_CAST_PERMISSION_DENIED", "你取消了屏幕采集授权，投屏没有开始")
            )
            return@launch
          }
          val context = appContext.reactContext
          if (context == null) {
            promise.reject(CastStreamException("ERR_CAST_NO_CONTEXT", "应用上下文不可用，无法启动投屏"))
            return@launch
          }
          // 只负责拉起前台服务；getMediaProjection 在服务里、startForeground 之后调用。
          val intent = CastForegroundService.startIntent(context, config, result.resultCode, result.data)
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent)
          } else {
            context.startService(intent)
          }
          CastBridge.setDevice(config.deviceName)
          CastBridge.setState(CastBridge.STATE_STARTING)
          promise.resolve(CastBridge.snapshot())
        } catch (error: Exception) {
          CastBridge.setState(CastBridge.STATE_ERROR, error.message ?: "无法启动投屏服务")
          promise.reject(
            CastStreamException(
              "ERR_CAST_SERVICE_START",
              "无法启动投屏服务：${error.message ?: "未知原因"}"
            )
          )
        } finally {
          pendingPromise = null
        }
      }
    }

    AsyncFunction("stopCastAsync") {
      val context = appContext.reactContext
      if (context != null) {
        val intent = CastForegroundService.stopIntent(context)
        try {
          context.startService(intent)
        } catch (_: IllegalStateException) {
          // 后台限制下 startService 会被拒：退回 stopService，由 onDestroy 收尾。
          context.stopService(intent)
        }
      }
      CastBridge.setState(CastBridge.STATE_IDLE)
    }

    OnDestroy {
      CastBridge.emit = null
      pendingPromise = null
      moduleScope.cancel()
    }
  }

  private fun parseConfig(options: Map<String, Any?>): CastSessionConfig? {
    val host = (options["host"] as? String)?.trim().orEmpty()
    val port = (options["port"] as? Number)?.toInt() ?: 0
    val pin = (options["pin"] as? String)?.trim()?.lowercase().orEmpty()
    val ticket = (options["ticket"] as? String)?.trim().orEmpty()
    if (host.isEmpty() || port !in 1..65535) return null
    if (pin.length != PIN_HEX_LENGTH || ticket.isEmpty()) return null
    val deviceName = (options["deviceName"] as? String)?.trim().orEmpty()
    return CastSessionConfig(
      host = host,
      port = port,
      pin = pin,
      ticket = ticket,
      deviceUid = (options["deviceUid"] as? String)?.trim().orEmpty(),
      deviceName = deviceName.ifEmpty { "电脑" },
      targetFps = ((options["targetFps"] as? Number)?.toInt() ?: DEFAULT_TARGET_FPS).coerceIn(1, 10)
    )
  }

  private companion object {
    const val PIN_HEX_LENGTH = 64
    const val DEFAULT_TARGET_FPS = 5
  }
}