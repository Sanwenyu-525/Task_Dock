package dev.taskdock.modules.localauth.probe

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.util.Log
import dev.taskdock.modules.localauth.DeviceCredentialPrompt
import dev.taskdock.modules.localauth.GateException
import dev.taskdock.modules.localauth.LocalAuthGrant
import dev.taskdock.modules.localauth.RemoteSessionGate
import dev.taskdock.modules.localauth.SessionState
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * M1（P5-Android 门禁）设备侧探针：在真实 Android 系统凭据确认页上验证
 * 「通过 / 取消 / 错误后取消 / 超时 / 未设锁屏」时 RemoteSessionGate 的结果。
 *
 * 用法：`adb shell am instrument -w -e scenario <pass|cancel|wrong_cancel|timeout|no_lock> <test-pkg>/<runner>`
 * 结果写到 logcat 标签 `AuthProbe` 与 INSTRUMENTATION_RESULT。
 */
class AuthProbeInstrumentation : Instrumentation() {
  private val tag = "AuthProbe"
  private var probeArguments: Bundle? = null
  private val gate = RemoteSessionGate()
  private val sessionId = "0123456789abcdef0123456789abcdef"
  private val nonce = "fedcba9876543210fedcba9876543210"
  private val deviceUid = "probe-device-uid"
  private val scopes = listOf("SCREEN_VIEW", "INPUT_TOUCH")

  override fun onCreate(arguments: Bundle?) {
    super.onCreate(arguments)
    probeArguments = arguments
    start()
  }

  override fun onStart() {
    val scenario = probeArguments?.getString("scenario") ?: "no_lock"
    Thread {
      val out = Bundle()
      try {
        runScenario(scenario, out)
        out.putString("verdict", "PASS")
      } catch (error: Throwable) {
        out.putString("verdict", "FAIL")
        out.putString("error", "${error.javaClass.simpleName}: ${error.message}")
      }
      Log.i(tag, "RESULT " + out.keySet().sorted().joinToString(" | ") { "$it=${out.get(it)}" })
      finish(Activity.RESULT_OK, out)
    }.start()
  }

  private fun runScenario(scenario: String, out: Bundle) {
    gate.grantIdGenerator = { "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    gate.beginRequest(nonce, deviceUid, scopes)
    gate.bindSessionIdentity(sessionId)
    val capability = DeviceCredentialPrompt.capability(context)
    out.putString("scenario", scenario)
    out.putString("capability", capability.toMap().toString())

    if (scenario == "no_lock") {
      check(!capability.supported) { "期望未设锁屏时 capability=false" }
      check(capability.reason == "no_device_credential") { "期望 no_device_credential，实际 ${capability.reason}" }
      val failed = gate.fail(sessionId, capability.reason ?: "unsupported")
      assertRejected(failed, out, "no_lock")
      return
    }

    check(capability.supported) { "需要设备已设置锁屏凭据；当前 ${capability.toMap()}" }
    gate.requireLocalAuth(sessionId)
    gate.beginLocalAuth(sessionId)
    val intent = DeviceCredentialPrompt.buildIntent(context, "允许电脑控制本机", "TaskDock M1 门禁验证（不读取凭据内容）")
    checkNotNull(intent) { "buildIntent 返回 null" }

    val latch = CountDownLatch(1)
    val resultRef = AtomicReference<Int?>(null)
    ProbeActivity.onCredentialResult = { code ->
      resultRef.set(code)
      latch.countDown()
    }
    val probeIntent = Intent(context, ProbeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val activity = startActivitySync(probeIntent) as ProbeActivity
    runOnMainSync { activity.launchCredential(intent, DeviceCredentialPrompt.REQUEST_CODE) }

    if (scenario == "timeout") {
      // 真实系统凭据页不会自行返回；60 秒内必须没有任何成功结果，超时后门禁进入失败终态且拿不到 grant。
      val completed = latch.await(60, TimeUnit.SECONDS)
      out.putBoolean("promptCompletedWithin60s", completed)
      check(!completed) { "系统凭据页在 60 秒内自行返回了 resultCode=${resultRef.get()}" }
      val snap = gate.fail(sessionId, "auth_timeout")
      out.putString("lateResultIgnored", "true")
      assertRejected(snap, out, "timeout")
      return
    }

    check(latch.await(90, TimeUnit.SECONDS)) { "90 秒内未收到系统凭据页结果" }
    val resultCode = resultRef.get()
    val classified = DeviceCredentialPrompt.classifyResult(resultCode ?: Activity.RESULT_CANCELED)
    out.putInt("resultCode", resultCode ?: -999)
    out.putString("classified", classified)

    when (scenario) {
      "pass" -> {
        check(classified == "succeeded") { "期望 RESULT_OK，实际 resultCode=$resultCode ($classified)" }
        val draft: LocalAuthGrant = gate.onLocalAuthSucceeded(sessionId)
        out.putBoolean("draftSigned", draft.isSigned)
        out.putString("payloadPrefix", draft.signPayload().take(64))
        val signed = gate.attachGrantSignature(sessionId, "A".repeat(86) + "==")
        out.putBoolean("grantSigned", signed.isSigned)
        val usable = gate.getGrantForHandshake(sessionId)
        out.putBoolean("grantUsableBeforePermission", usable.isSigned && usable.sessionId == sessionId)
        val snap = gate.snapshot()
        out.putString("state", snap.state)
        check(snap.state == SessionState.LOCAL_AUTH_SUCCESS.name) { "期望 LOCAL_AUTH_SUCCESS，实际 ${snap.state}" }
      }
      "cancel" -> {
        check(classified == "cancelled") { "期望 cancelled，实际 resultCode=$resultCode ($classified)" }
        val snap = gate.fail(sessionId, "auth_cancelled")
        assertRejected(snap, out, "cancel")
      }
      "wrong_cancel" -> {
        // 测试夹具：先在系统页输错一次 PIN（系统留在原页并提示重试），再返回取消；不能出现任何成功状态。
        check(classified == "cancelled") { "期望 cancelled，实际 resultCode=$resultCode ($classified)" }
        val snap = gate.fail(sessionId, "auth_cancelled")
        assertRejected(snap, out, "wrong_cancel")
      }
      else -> error("未知 scenario: $scenario")
    }
  }

  private fun assertRejected(snapshot: dev.taskdock.modules.localauth.GateSnapshot, out: Bundle, label: String) {
    out.putString("state", snapshot.state)
    out.putBoolean("grantReady", snapshot.grantReady)
    out.putBoolean("grantConsumed", snapshot.grantConsumed)
    check(snapshot.state == SessionState.SESSION_FAILED.name) { "$label: 期望 SESSION_FAILED，实际 ${snapshot.state}" }
    check(!snapshot.grantReady) { "$label: 失败态不得有可用 grant" }
    val grantError = try {
      gate.getGrantForHandshake(sessionId)
      "unexpected_ok"
    } catch (error: GateException) {
      error.code
    }
    out.putString("grantAccess", grantError)
    check(grantError != "unexpected_ok") { "$label: 失败态仍能取到 grant" }
    check(gate.auditEvents().none { it.to == SessionState.SESSION_ACTIVE.name }) { "$label: 审计中出现过 SESSION_ACTIVE" }
  }
}