package dev.taskdock.modules.localauth

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.os.Build

/** 设备凭据能力快照（只描述可用性，不接触任何凭据内容）。 */
data class LocalAuthCapability(
  val supported: Boolean,
  val deviceSecure: Boolean,
  val reason: String?
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "supported" to supported,
    "deviceSecure" to deviceSecure,
    "reason" to reason,
    "authMethod" to RemoteSessionGate.AUTH_METHOD_DEVICE_CREDENTIAL,
    "apiLevel" to Build.VERSION.SDK_INT
  )
}

/**
 * 系统设备凭据验证（PIN / 图案 / 密码）。
 *
 * 安全约束（`docs/personal-hub/ARCHITECTURE_BASELINE_v1.0.md` D9 / §8）：
 * - 只调用 `KeyguardManager.createConfirmDeviceCredentialIntent`：系统确认锁屏凭据，
 *   不启用指纹 / 人脸认证器，不提供 App PIN 降级，也不读取、保存、传输凭据内容；
 * - Android 9（API 28）以下一律 fail-closed（`unsupported`）；
 * - 未设置锁屏（`isDeviceSecure == false`）一律拒绝（`no_device_credential`）；
 * - 只返回系统结果码归类（`succeeded` / `cancelled` / `failed`），不伪造成功。
 *
 * 背景：Expo 的 ReactActivity 继承 ComponentActivity 而非 FragmentActivity，无法直接使用
 * AndroidX BiometricPrompt；改为系统确认凭据 Activity（普通 Activity + onActivityResult），
 * 同时避免额外 AndroidX 传递依赖。
 */
object DeviceCredentialPrompt {
  /** 与其它模块的 requestCode 不冲突（仅低 16 位有效）。 */
  const val REQUEST_CODE = 0x4317

  /** 仅检查可用性；`context` 可用当前 Activity，拿不到时退回 ReactContext。 */
  fun capability(context: Context): LocalAuthCapability {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) {
      return LocalAuthCapability(false, false, "api_too_low")
    }
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
      ?: return LocalAuthCapability(false, false, "unsupported")
    val secure = keyguard.isDeviceSecure
    if (!secure) {
      return LocalAuthCapability(false, false, "no_device_credential")
    }
    val probe = try {
      keyguard.createConfirmDeviceCredentialIntent("", "")
    } catch (_: Exception) {
      null
    }
    if (probe == null) {
      return LocalAuthCapability(false, secure, "unsupported")
    }
    return LocalAuthCapability(true, true, null)
  }

  /**
   * 构造系统设备凭据确认 Intent；设备未设锁屏、API 过低或系统无法提供确认页时返回 null
   * （调用方必须按拒绝处理，不得降级为其它认证方式）。
   */
  fun buildIntent(context: Context, title: String, subtitle: String): Intent? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return null
    val keyguard = context.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager ?: return null
    if (!keyguard.isDeviceSecure) return null
    return try {
      keyguard.createConfirmDeviceCredentialIntent(title, subtitle)
    } catch (_: Exception) {
      null
    }
  }

  /** 只按系统返回的 resultCode 归类，不读取 Intent 数据。 */
  fun classifyResult(resultCode: Int): String = when (resultCode) {
    Activity.RESULT_OK -> "succeeded"
    Activity.RESULT_CANCELED -> "cancelled"
    else -> "failed"
  }
}