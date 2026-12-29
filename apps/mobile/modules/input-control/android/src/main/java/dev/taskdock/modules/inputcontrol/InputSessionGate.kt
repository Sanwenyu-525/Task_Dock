package dev.taskdock.modules.inputcontrol

import dev.taskdock.modules.localauth.RemoteSessionGate
import dev.taskdock.modules.localauth.SessionState

/** 输入门禁拒绝（携带稳定错误码，供协议层终止会话）。 */
class InputGateException(val code: String, message: String) : Exception(message)

sealed interface InputDecision {
  data object Allowed : InputDecision
  data class Rejected(val code: String, val terminate: Boolean = true) : InputDecision
}

data class InputGateSnapshot(
  val active: Boolean,
  val sessionId: String? = null,
  val scopes: List<String> = emptyList(),
  val lastSeq: Long = 0
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "active" to active,
    "sessionId" to sessionId,
    "scopes" to scopes,
    "lastSeq" to lastSeq
  )
}

/**
 * 输入执行门禁（`docs/mobile/22-android-remote-control.md` §7）。
 *
 * 规则（缺一不可，任一不满足都拒绝且不重试）：
 * - 只在活动受控会话中存在输入授权；
 * - scope 必须包含 `INPUT_TOUCH`；
 * - 控制会话必须仍处于 `SESSION_ACTIVE`（由 `sessionProbe` 查询 `RemoteSessionGate`）；
 * - 当前不是锁屏 / 系统认证 / 安全窗口（`blockedReason` 非空即拒绝）；
 * - `seq` 从 1 起严格递增：回退 / 重复记为 `replay`，跳号记为 `protocol_violation`。
 *
 * 纯 Kotlin、无 Android 依赖，便于 JVM 单测；正式单例通过 [RemoteSessionGate] 查询会话。
 */
class InputSessionGate(
  private val sessionProbe: (String) -> Boolean
) {
  private var active: Boolean = false
  private var sessionId: String? = null
  private var scopes: List<String> = emptyList()
  private var lastSeq: Long = 0

  @Synchronized
  fun start(sessionId: String, scopes: List<String>): InputGateSnapshot {
    if (!isHex32(sessionId)) throw InputGateException("invalid_request", "session_id 必须是 32 位小写 hex")
    if (active) throw InputGateException("busy", "已有输入会话")
    val normalized = normalizeScopes(scopes)
      ?: throw InputGateException("scope_denied", "scopes 只能包含 SCREEN_VIEW / INPUT_TOUCH")
    if (INPUT_TOUCH !in normalized) {
      throw InputGateException("scope_denied", "未授予 INPUT_TOUCH，拒绝创建输入会话")
    }
    if (!sessionProbe(sessionId)) {
      throw InputGateException("session_inactive", "控制会话未处于活动状态")
    }
    this.sessionId = sessionId
    this.scopes = normalized
    this.lastSeq = 0
    this.active = true
    return snapshot()
  }

  /**
   * 校验一条输入指令；通过后消费该 seq。`key` 仅用于按键类指令（校验白名单）。
   * 拒绝不修改 lastSeq；调用方必须终止会话。
   */
  @Synchronized
  fun authorize(
    sessionId: String,
    seq: Long,
    key: NavKey? = null,
    blockedReason: String? = null
  ): InputDecision {
    if (!active) return InputDecision.Rejected("no_active_input_session")
    if (this.sessionId != sessionId) return InputDecision.Rejected("session_mismatch")
    if (INPUT_TOUCH !in scopes) return InputDecision.Rejected("scope_denied")
    if (!sessionProbe(sessionId)) return InputDecision.Rejected("session_inactive")
    if (blockedReason != null) {
      return InputDecision.Rejected(sanitizeBlocked(blockedReason))
    }
    if (seq <= 0L) return InputDecision.Rejected("protocol_violation")
    if (seq <= lastSeq) return InputDecision.Rejected("replay")
    if (seq != lastSeq + 1L) return InputDecision.Rejected("protocol_violation")
    lastSeq = seq
    return InputDecision.Allowed
  }

  /** 结束输入授权（sessionId 为 null 时无条件清空）；幂等。 */
  @Synchronized
  fun stop(sessionId: String? = null) {
    if (!active) return
    if (sessionId != null && sessionId != this.sessionId) return
    active = false
    this.sessionId = null
    scopes = emptyList()
    lastSeq = 0
  }

  @Synchronized
  fun snapshot(): InputGateSnapshot = InputGateSnapshot(active, sessionId, scopes, lastSeq)

  companion object {
    private const val INPUT_TOUCH = "INPUT_TOUCH"
    private val HEX32 = Regex("^[0-9a-f]{32}$")
    private val SAFE_BLOCK_REASONS = setOf("device_locked", "blocked_window", "accessibility_unavailable")
    private val ALLOWED_SCOPES = listOf("SCREEN_VIEW", "INPUT_TOUCH")

    /** 正式单例：会话必须仍为 RemoteSessionGate 的 SESSION_ACTIVE 且 session_id 一致。 */
    val instance: InputSessionGate by lazy {
      InputSessionGate { sid ->
        val snap = RemoteSessionGate.instance.snapshot()
        snap.state == SessionState.SESSION_ACTIVE.name && snap.sessionId == sid
      }
    }

    fun normalizeScopes(scopes: List<String>): List<String>? {
      if (scopes.isEmpty() || scopes.size > ALLOWED_SCOPES.size) return null
      if (scopes.any { it !in ALLOWED_SCOPES }) return null
      if (scopes.toSet().size != scopes.size) return null
      return ALLOWED_SCOPES.filter { it in scopes }
    }

    fun sanitizeBlocked(reason: String): String {
      val safe = reason.trim().lowercase()
      return if (safe in SAFE_BLOCK_REASONS) safe else "blocked_window"
    }

    fun isHex32(value: String): Boolean = HEX32.matches(value)
  }
}