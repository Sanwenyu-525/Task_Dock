package dev.taskdock.modules.localauth

import android.content.Context
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicBoolean

/** 本机认证相关可编码异常：code 供 JS 分支判断，message 可直接展示。 */
private class LocalAuthException(code: String, message: String) :
  CodedException(code, message, null)

/**
 * P5-Android 本机认证门禁模块（`docs/mobile/22-android-remote-control.md` §5）。
 *
 * JS 只能推进「请求 → 身份确认 → 系统凭据验证 → grant 签名」这一段；
 * 录屏授权通过（PERMISSION_GRANTED）→ 会话建立 → SESSION_ACTIVE 的迁移由后续
 * cast-stream 原生模块在真实系统回调成功后调用 [RemoteSessionGate]，JS 不能直接标记。
 * 这样即使 JS 层出错，也无法跳过系统录屏授权把会话推进到受控状态。
 */
class LocalAuthModule : Module() {
  private val moduleScope = CoroutineScope(Dispatchers.Main)
  private val gate: RemoteSessionGate
    get() = RemoteSessionGate.instance

  private var pendingSessionId: String? = null
  private var pendingTimeout: Job? = null
  private var pendingPromise: Promise? = null
  private var pendingSettled: AtomicBoolean? = null

  override fun definition() = ModuleDefinition {
    Name("LocalAuth")
    Events("onSessionState")

    OnCreate {
      gate.observer = { snapshot -> sendEvent("onSessionState", snapshot.toMap()) }
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode == DeviceCredentialPrompt.REQUEST_CODE) {
        val settled = pendingSettled
        val sessionId = pendingSessionId
        if (settled != null && sessionId != null && settled.compareAndSet(false, true)) {
          when (DeviceCredentialPrompt.classifyResult(payload.resultCode)) {
            "succeeded" -> handleAuthSucceeded(sessionId)
            "cancelled" -> handleAuthError(sessionId, "cancelled")
            else -> handleAuthError(sessionId, "failed")
          }
        }
      }
    }

    AsyncFunction("getCapabilityAsync") {
      val context = appContext.currentActivity ?: appContext.reactContext
        ?: return@AsyncFunction mapOf(
          "supported" to false,
          "deviceSecure" to false,
          "reason" to "no_context",
          "authMethod" to RemoteSessionGate.AUTH_METHOD_DEVICE_CREDENTIAL,
          "apiLevel" to android.os.Build.VERSION.SDK_INT
        )
      DeviceCredentialPrompt.capability(context).toMap()
    }

    AsyncFunction("getSessionStateAsync") { gate.snapshot().toMap() }

    AsyncFunction("beginControlRequestAsync") {
        sessionNonce: String,
        deviceUid: String,
        scopes: List<String> ->
      gateCall { gate.beginRequest(sessionNonce, deviceUid, scopes).toMap() }
    }

    AsyncFunction("verifySessionIdentityAsync") { sessionId: String ->
      gateCall { gate.bindSessionIdentity(sessionId).toMap() }
    }

    AsyncFunction("requestDeviceCredentialAsync") { reason: String, sessionId: String, promise: Promise ->
      if (pendingPromise != null) {
        promise.reject(
          LocalAuthException("ERR_LOCAL_AUTH_BUSY", "正在等待上一次本机认证结果")
        )
        return@AsyncFunction
      }
      val context = appContext.currentActivity ?: appContext.reactContext
      if (context == null) {
        settleGateFailure(sessionId, "unsupported")
        promise.reject(LocalAuthException("ERR_LOCAL_AUTH_UNSUPPORTED", "应用上下文不可用，无法验证本机凭据"))
        return@AsyncFunction
      }
      val capability = DeviceCredentialPrompt.capability(context)
      if (!capability.supported) {
        settleGateFailure(sessionId, capability.reason ?: "unsupported")
        val message = when (capability.reason) {
          "api_too_low" -> "当前系统版本不支持验证锁屏凭据（需要 Android 9 及以上）"
          "no_device_credential" -> "本机尚未设置锁屏密码 / 图案，无法进行本机认证"
          else -> "当前设备不支持系统锁屏凭据验证"
        }
        promise.reject(LocalAuthException("ERR_LOCAL_AUTH_UNSUPPORTED", message))
        return@AsyncFunction
      }
      val activity = appContext.currentActivity
      val detail = sanitizePromptReason(reason)
      val intent = activity?.let {
        DeviceCredentialPrompt.buildIntent(it, "允许电脑控制本机", detail)
      }
      if (activity == null || intent == null) {
        settleGateFailure(sessionId, "no_credential")
        promise.reject(LocalAuthException("ERR_LOCAL_AUTH_NO_CREDENTIAL", "系统没有可用的锁屏凭据，无法认证"))
        return@AsyncFunction
      }
      // 状态机必须先走到 LOCAL_AUTH_REQUIRED → LOCAL_AUTHENTICATING，禁止跳过认证。
      try {
        gate.requireLocalAuth(sessionId)
        gate.beginLocalAuth(sessionId)
      } catch (error: GateException) {
        promise.reject(gateException(error))
        return@AsyncFunction
      }

      val settled = AtomicBoolean(false)
      pendingSessionId = sessionId
      pendingPromise = promise
      pendingSettled = settled
      moduleScope.launch {
        try {
          activity.startActivityForResult(intent, DeviceCredentialPrompt.REQUEST_CODE)
          // 系统确认凭据页没有回调超时：60 秒未返回按认证超时拒绝；迟到的结果因 settled 已置位被丢弃。
          pendingTimeout?.cancel()
          pendingTimeout = moduleScope.launch {
            delay(LOCAL_AUTH_TIMEOUT_MS)
            if (settled.compareAndSet(false, true)) {
              handleAuthError(sessionId, "timeout")
            }
          }
        } catch (error: Exception) {
          if (settled.compareAndSet(false, true)) {
            handleAuthError(sessionId, "failed", error.message)
          }
        }
      }
    }

    AsyncFunction("finalizeGrantAsync") { sessionId: String, signatureBase64: String ->
      gateCall { gate.attachGrantSignature(sessionId, signatureBase64).toMap() }
    }

    AsyncFunction("getGrantAsync") { sessionId: String ->
      gateCall { gate.getGrantForHandshake(sessionId).toMap() }
    }

    AsyncFunction("cancelLocalAuthAsync") {
      val promise = pendingPromise
      val settled = pendingSettled
      val sessionId = pendingSessionId
      if (promise != null && settled != null && sessionId != null) {
        if (settled.compareAndSet(false, true)) {
          pendingTimeout?.cancel()
          clearPending()
          val snapshot = settleGateFailure(sessionId, "auth_cancelled")
          promise.reject(LocalAuthException("ERR_LOCAL_AUTH_CANCELLED", "已取消本机认证"))
          snapshot
        } else {
          gate.snapshot().toMap()
        }
      } else {
        gate.snapshot().toMap()
      }
    }

    AsyncFunction("abortSessionAsync") { sessionId: String, reason: String ->
      if (pendingSessionId == sessionId) {
        cancelPendingPrompt("auth_cancelled")
      }
      val snapshot = gate.snapshot()
      if (snapshot.state in TERMINAL_STATES || snapshot.state == SessionState.IDLE.name) {
        gateCall { snapshot.toMap() }
      } else if (snapshot.sessionId == null || snapshot.state == SessionState.REQUEST_RECEIVED.name) {
        // 还没拿到桌面分配的 session_id（请求阶段 / HTTP 尚未返回）：只能走 fail，revoke 因无法匹配会话会拒绝。
        gateCall { gate.fail(snapshot.sessionId ?: sessionId, reason).toMap() }
      } else {
        gateCall { gate.revoke(sessionId, reason).toMap() }
      }
    }

    AsyncFunction("resetSessionAsync") { gateCall { gate.reset().toMap() } }

    OnDestroy {
      gate.observer = null
      cancelPendingPrompt("service_stopped", reject = true)
      moduleScope.cancel()
    }
  }

  private fun handleAuthSucceeded(sessionId: String) {
    val promise = pendingPromise
    pendingTimeout?.cancel()
    clearPending()
    if (promise == null) return
    try {
      val draft = gate.onLocalAuthSucceeded(sessionId)
      promise.resolve(
        mapOf(
          "grant" to draft.toMap(),
          "payload" to draft.signPayload()
        )
      )
    } catch (error: GateException) {
      promise.reject(gateException(error))
    }
  }

  private fun handleAuthError(sessionId: String, code: String, detail: String? = null) {
    val promise = pendingPromise
    pendingTimeout?.cancel()
    clearPending()
    if (promise == null) return
    val reason = when (code) {
      "cancelled" -> "auth_cancelled"
      "timeout" -> "auth_timeout"
      "no_credential" -> "auth_failed"
      else -> "auth_failed"
    }
    settleGateFailure(sessionId, reason)
    val (errorCode, message) = when (code) {
      "cancelled" -> "ERR_LOCAL_AUTH_CANCELLED" to "你取消了本机认证，未建立控制会话"
      "timeout" -> "ERR_LOCAL_AUTH_TIMEOUT" to "本机认证超时（60 秒），请重新发起"
      "no_credential" -> "ERR_LOCAL_AUTH_NO_CREDENTIAL" to "系统没有可用的锁屏凭据，无法认证"
      else -> "ERR_LOCAL_AUTH_FAILED" to (detail?.takeIf { it.isNotBlank() }?.let { "本机认证失败：$it" } ?: "本机认证失败，未建立控制会话")
    }
    promise.reject(LocalAuthException(errorCode, message))
  }

  private fun settleGateFailure(sessionId: String, reason: String): GateSnapshot {
    return try {
      val snapshot = gate.snapshot()
      if (snapshot.state == SessionState.IDLE.name || snapshot.state in TERMINAL_STATES) {
        snapshot
      } else if (snapshot.sessionId == null || snapshot.sessionId == sessionId) {
        gate.fail(sessionId, reason)
      } else {
        snapshot
      }
    } catch (_: GateException) {
      gate.snapshot()
    }
  }

  private fun cancelPendingPrompt(reason: String, reject: Boolean = false) {
    val promise = pendingPromise
    val settled = pendingSettled
    val sessionId = pendingSessionId
    if (promise == null || settled == null || sessionId == null) return
    if (settled.compareAndSet(false, true)) {
      pendingTimeout?.cancel()
      clearPending()
      settleGateFailure(sessionId, reason)
      if (reject) {
        promise.reject(LocalAuthException("ERR_LOCAL_AUTH_CANCELLED", "本机认证已取消"))
      }
    }
  }

  private fun clearPending() {
    pendingSessionId = null
    pendingTimeout = null
    pendingPromise = null
    pendingSettled = null
  }

  private fun sanitizePromptReason(reason: String): String {
    val cleaned = reason.trim().replace(Regex("\\s+"), " ").take(80)
    return cleaned.ifEmpty { "请验证锁屏密码，允许电脑查看屏幕并操作触摸与导航键" }
  }

  private fun gateCall(block: () -> Map<String, Any?>): Map<String, Any?> {
    return try {
      block()
    } catch (error: GateException) {
      throw gateException(error)
    }
  }

  private fun gateException(error: GateException): LocalAuthException {
    val code = "ERR_" + error.code.uppercase()
    return LocalAuthException(code, error.message ?: "会话门禁拒绝了该操作")
  }

  private companion object {
    const val LOCAL_AUTH_TIMEOUT_MS = 60_000L
    val TERMINAL_STATES = setOf(
      SessionState.SESSION_EXPIRED.name,
      SessionState.SESSION_REVOKED.name,
      SessionState.SESSION_FAILED.name
    )
  }
}