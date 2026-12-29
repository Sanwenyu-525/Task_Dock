package dev.taskdock.modules.localauth

import java.security.SecureRandom

/**
 * 手机被控（3B）会话状态机的唯一事实源（`docs/mobile/22-android-remote-control.md` §5）。
 *
 * 规则：
 * - 状态只能按 [SessionState] 的允许迁移前进；禁止跳过 `LOCAL_AUTH_REQUIRED`，
 *   任何异常分支只能进入 `SESSION_FAILED`，不允许 catch 后推进为授权成功；
 * - `LocalAuthGrant` 只在 `LOCAL_AUTH_SUCCESS` 生成、仅内存保存、单次消费；
 *   会话结束 / 失败 / 撤销即清空 grant / nonce / deviceUid 等敏感字段；
 * - 本类不依赖 Android SDK（便于 JVM 单测），不写日志、不写盘。
 */
enum class SessionState {
  IDLE,
  REQUEST_RECEIVED,
  IDENTITY_VERIFIED,
  LOCAL_AUTH_REQUIRED,
  LOCAL_AUTHENTICATING,
  LOCAL_AUTH_SUCCESS,
  PERMISSION_GRANTED,
  SESSION_ESTABLISHING,
  SESSION_ACTIVE,
  SESSION_EXPIRED,
  SESSION_REVOKED,
  SESSION_FAILED;

  val isTerminal: Boolean
    get() = this == SESSION_EXPIRED || this == SESSION_REVOKED || this == SESSION_FAILED
}

/** 门禁拒绝：`code` 是稳定错误码，`message` 可直接用于诊断（不含敏感值）。 */
class GateException(val code: String, message: String) : Exception(message)

/** 单次本机认证授权（仅内存；`signature` 为空表示尚未经设备身份签名）。 */
data class LocalAuthGrant(
  val grantId: String,
  val sessionId: String,
  val sessionNonce: String,
  val deviceUid: String,
  val scopes: List<String>,
  val authMethod: String,
  val issuedAt: Long,
  val expiresAt: Long,
  val signature: String = ""
) {
  val isSigned: Boolean
    get() = signature.isNotEmpty()

  /** grant 签名载荷（UTF-8），与桌面 `control::protocol::grant_sign_payload` 逐字一致。 */
  fun signPayload(): String =
    "taskdock-control-v1|grant|$grantId|$sessionId|$sessionNonce|$deviceUid|" +
      "${scopes.joinToString(",")}|$authMethod|$issuedAt|$expiresAt"

  fun toMap(): Map<String, Any?> = mapOf(
    "grant_id" to grantId,
    "session_id" to sessionId,
    "session_nonce" to sessionNonce,
    "device_uid" to deviceUid,
    "scopes" to scopes,
    "auth_method" to authMethod,
    "issued_at" to issuedAt,
    "expires_at" to expiresAt,
    "signature" to signature
  )
}

/** 审计事件（只记状态与原因，不含 sessionId / nonce / grant / 签名）。 */
data class GateAuditEvent(
  val at: Long,
  val from: String,
  val to: String,
  val reason: String? = null
)

/** 状态快照（暴露给 JS 与测试；不含 grant / nonce 明文）。 */
data class GateSnapshot(
  val state: String,
  val sessionId: String? = null,
  val scopes: List<String> = emptyList(),
  val error: String? = null,
  val grantExpiresAt: Long? = null,
  val grantReady: Boolean = false,
  val grantConsumed: Boolean = false,
  val createdAt: Long? = null,
  val requestExpiresAt: Long? = null,
  val sessionStartedAt: Long? = null,
  val sessionMaxUntil: Long? = null,
  val lastActivityAt: Long? = null
) {
  fun toMap(): Map<String, Any?> = mapOf(
    "state" to state,
    "sessionId" to sessionId,
    "scopes" to scopes,
    "error" to error,
    "grantExpiresAt" to grantExpiresAt,
    "grantReady" to grantReady,
    "grantConsumed" to grantConsumed,
    "createdAt" to createdAt,
    "requestExpiresAt" to requestExpiresAt,
    "sessionStartedAt" to sessionStartedAt,
    "sessionMaxUntil" to sessionMaxUntil,
    "lastActivityAt" to lastActivityAt
  )
}

class RemoteSessionGate(
  private val nowMs: () -> Long = { System.currentTimeMillis() },
  private val requestTtlMs: Long = DEFAULT_REQUEST_TTL_MS,
  private val grantTtlMs: Long = DEFAULT_GRANT_TTL_MS,
  private val maxSessionMs: Long = DEFAULT_MAX_SESSION_MS,
  private val idleLimitMs: Long = DEFAULT_IDLE_LIMIT_MS
) {
  private var state: SessionState = SessionState.IDLE
  private var sessionId: String? = null
  private var nonce: String = ""
  private var deviceUid: String = ""
  private var scopes: List<String> = emptyList()
  private var createdAt: Long = 0
  private var requestExpiresAt: Long = 0
  private var grant: LocalAuthGrant? = null
  private var grantConsumed: Boolean = false
  private var sessionStartedAt: Long = 0
  private var sessionMaxUntil: Long = 0
  private var lastActivityAt: Long = 0
  private var error: String? = null
  private val audit = ArrayDeque<GateAuditEvent>()

  /** 状态变化观察者（模块层用来向 JS 发事件）；回调里只拿到快照。 */
  var observer: ((GateSnapshot) -> Unit)? = null

  /** 仅测试用：注入 grantId 生成器（默认 32 位小写 hex 随机）。 */
  internal var grantIdGenerator: () -> String = { randomHex(16) }

  /** 当前快照；读取前先按当前时间推进入口超时 / 过期判定。 */
  @Synchronized
  fun snapshot(): GateSnapshot {
    val changed = tickLocked()
    val result = snapshotLocked()
    if (changed != null) notifyObserver(result)
    return result
  }

  /** 最近审计事件（最多保留 64 条）。 */
  @Synchronized
  fun auditEvents(): List<GateAuditEvent> = audit.toList()

  /** 会话一：开始一次控制请求（必须在 IDLE）。 */
  @Synchronized
  fun beginRequest(sessionNonce: String, deviceUid: String, requestedScopes: List<String>): GateSnapshot {
    requireState(SessionState.IDLE, "control_busy")
    if (!HEX32.matches(sessionNonce)) throw GateException("invalid_request", "session_nonce 必须是 32 位小写 hex")
    val uid = deviceUid.trim()
    if (uid.isEmpty() || uid.length > 128) throw GateException("invalid_request", "device_uid 无效")
    val normalized = normalizeScopes(requestedScopes)
      ?: throw GateException("invalid_request", "scopes 只能包含 SCREEN_VIEW / INPUT_TOUCH 且不能重复")
    val now = nowMs()
    sessionId = null
    nonce = sessionNonce
    this.deviceUid = uid
    scopes = normalized
    createdAt = now
    requestExpiresAt = now + requestTtlMs
    grant = null
    grantConsumed = false
    error = null
    transitionLocked(SessionState.REQUEST_RECEIVED, null, now)
    return snapshotLocked()
  }

  /** 会话二：桌面返回 session_id 且本机已确认请求签名通过。 */
  @Synchronized
  fun bindSessionIdentity(sessionId: String): GateSnapshot {
    requireState(SessionState.REQUEST_RECEIVED, "invalid_state")
    if (!HEX32.matches(sessionId)) throw GateException("invalid_request", "session_id 必须是 32 位小写 hex")
    finishTickBeforeActionLocked()
    this.sessionId = sessionId
    transitionLocked(SessionState.IDENTITY_VERIFIED, null, nowMs())
    return snapshotLocked()
  }

  /** 会话三：进入需要本机认证状态（不弹窗，仅状态推进）。 */
  @Synchronized
  fun requireLocalAuth(sessionId: String): GateSnapshot {
    requireState(SessionState.IDENTITY_VERIFIED, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    transitionLocked(SessionState.LOCAL_AUTH_REQUIRED, null, nowMs())
    return snapshotLocked()
  }

  /** 会话四：开始本机认证（弹出系统设备凭据验证前）。 */
  @Synchronized
  fun beginLocalAuth(sessionId: String): GateSnapshot {
    requireState(SessionState.LOCAL_AUTH_REQUIRED, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    transitionLocked(SessionState.LOCAL_AUTHENTICATING, null, nowMs())
    return snapshotLocked()
  }

  /**
   * 会话五：设备凭据验证成功 → 生成未签名 grant（仅内存）。
   * 未签名 grant 不可用于换票或握手，必须经 [attachGrantSignature] 后 `isSigned == true`。
   */
  @Synchronized
  fun onLocalAuthSucceeded(sessionId: String): LocalAuthGrant {
    requireState(SessionState.LOCAL_AUTHENTICATING, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    val now = nowMs()
    val id = grantIdGenerator()
    if (!HEX32.matches(id)) throw GateException("invalid_state", "grant_id 生成异常")
    val draft = LocalAuthGrant(
      grantId = id,
      sessionId = sessionId,
      sessionNonce = nonce,
      deviceUid = deviceUid,
      scopes = scopes,
      authMethod = AUTH_METHOD_DEVICE_CREDENTIAL,
      issuedAt = now,
      expiresAt = now + grantTtlMs
    )
    grant = draft
    transitionLocked(SessionState.LOCAL_AUTH_SUCCESS, null, now)
    return draft
  }

  /** 给 grant 附上设备身份签名（base64 64 字节固定 88 字符、以 `==` 结尾）。 */
  @Synchronized
  fun attachGrantSignature(sessionId: String, signatureBase64: String): LocalAuthGrant {
    requireState(SessionState.LOCAL_AUTH_SUCCESS, "invalid_state")
    requireSession(sessionId)
    val now = nowMs()
    val current = grant ?: throw GateException("grant_not_ready", "当前没有待签名授权")
    if (now >= current.expiresAt) {
      failLocked("grant_expired", now)
      val snap = snapshotLocked()
      notifyObserver(snap)
      throw GateException("grant_expired", "本机认证授权已过期，请重新认证")
    }
    if (!SIGNATURE_BASE64.matches(signatureBase64)) {
      throw GateException("invalid_request", "授权签名格式不正确")
    }
    val signed = current.copy(signature = signatureBase64)
    grant = signed
    return signed
  }

  /** 录屏授权通过（仅 cast-stream 原生模块在系统授权回调成功后调用）。 */
  @Synchronized
  fun markPermissionGranted(sessionId: String): GateSnapshot {
    requireState(SessionState.LOCAL_AUTH_SUCCESS, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    requireUsableGrantLocked()
    transitionLocked(SessionState.PERMISSION_GRANTED, null, nowMs())
    return snapshotLocked()
  }

  /** 拿到一次性票据，准备建立 TLS 会话。 */
  @Synchronized
  fun beginSessionEstablishing(sessionId: String): GateSnapshot {
    requireState(SessionState.PERMISSION_GRANTED, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    requireUsableGrantLocked()
    transitionLocked(SessionState.SESSION_ESTABLISHING, null, nowMs())
    return snapshotLocked()
  }

  /** v2 握手被桌面接受 → 进入 SESSION_ACTIVE，并**消费** grant（清空内存）。 */
  @Synchronized
  fun activateSession(sessionId: String): GateSnapshot {
    requireState(SessionState.SESSION_ESTABLISHING, "invalid_state")
    requireSession(sessionId)
    finishTickBeforeActionLocked()
    requireUsableGrantLocked()
    val now = nowMs()
    grant = null
    grantConsumed = true
    nonce = ""
    deviceUid = ""
    sessionStartedAt = now
    sessionMaxUntil = now + maxSessionMs
    lastActivityAt = now
    transitionLocked(SessionState.SESSION_ACTIVE, null, now)
    return snapshotLocked()
  }

  /** 活动会话内收到一条受控输入（M2 起由输入门禁在成功注入前调用）：刷新空闲计时。 */
  @Synchronized
  fun noteInput(sessionId: String): GateSnapshot {
    val expired = tickLocked()
    if (expired != null) {
      notifyObserver(expired)
      throw GateException("session_expired", "会话已结束")
    }
    if (state == SessionState.SESSION_EXPIRED) {
      throw GateException("session_expired", "会话已结束")
    }
    requireState(SessionState.SESSION_ACTIVE, "invalid_state")
    requireSession(sessionId)
    lastActivityAt = nowMs()
    return snapshotLocked()
  }

  /**
   * 取得用于换票 / v2 握手的已签名 grant（未签名、已消费、已过期都拒绝）。
   * 返回的 grant 仅在内存中传给本机模块；调用方不得写日志或落盘。
   */
  @Synchronized
  fun getGrantForHandshake(sessionId: String): LocalAuthGrant {
    val changed = tickLocked()
    if (changed != null) notifyObserver(snapshotLocked())
    if (state.isTerminal) {
      throw GateException(grantFailureCode(), "会话已结束，授权不可用")
    }
    if (state != SessionState.LOCAL_AUTH_SUCCESS &&
      state != SessionState.PERMISSION_GRANTED &&
      state != SessionState.SESSION_ESTABLISHING
    ) {
      throw GateException("invalid_state", "当前状态不允许使用授权")
    }
    requireSession(sessionId)
    requireUsableGrantLocked()
    return grant!!
  }

  /** 认证失败 / 取消 / 超时 / 不支持 / 录屏拒绝等异常分支：只能进入 SESSION_FAILED。 */
  @Synchronized
  fun fail(sessionId: String?, reason: String): GateSnapshot {
    val now = nowMs()
    if (sessionId != null && this.sessionId != null && this.sessionId != sessionId && !state.isTerminal) {
      throw GateException("session_mismatch", "会话不匹配")
    }
    if (state.isTerminal) {
      return snapshotLocked()
    }
    if (state == SessionState.IDLE) {
      throw GateException("invalid_state", "当前没有会话")
    }
    failLocked(sanitizeReason(reason), now)
    val snap = snapshotLocked()
    notifyObserver(snap)
    return snap
  }

  /** 用户 / 桌面主动结束（待认证中取消或活动中断开）。 */
  @Synchronized
  fun revoke(sessionId: String, reason: String): GateSnapshot {
    if (state.isTerminal) {
      throw GateException("invalid_state", "会话已结束")
    }
    if (state == SessionState.IDLE) {
      throw GateException("invalid_state", "当前没有会话")
    }
    requireSession(sessionId)
    val now = nowMs()
    val safeReason = sanitizeReason(reason)
    clearSecretsLocked()
    error = safeReason
    transitionLocked(SessionState.SESSION_REVOKED, safeReason, now)
    val snap = snapshotLocked()
    notifyObserver(snap)
    return snap
  }

  /** 回到 IDLE：只允许在 IDLE 或终态调用，清空全部会话字段。 */
  @Synchronized
  fun reset(): GateSnapshot {
    if (!state.isTerminal && state != SessionState.IDLE) {
      throw GateException("invalid_state", "会话进行中，不能重置")
    }
    val previous = state
    clearSecretsLocked()
    clearSessionLocked()
    error = null
    state = SessionState.IDLE
    if (previous != SessionState.IDLE) {
      recordLocked(previous, SessionState.IDLE, "reset", nowMs())
    }
    val snap = snapshotLocked()
    notifyObserver(snap)
    return snap
  }

  /** 仅供单测检查审计：最近一次事件。 */
  @Synchronized
  internal fun lastAudit(): GateAuditEvent? = audit.lastOrNull()

  // ── 内部：超时推进与状态迁移 ─────────────────────────────────────────────

  /** 检查入口超时 / grant 过期 / 会话时长 / 空闲超时；有状态变化返回快照。 */
  private fun tickLocked(): GateSnapshot? {
    if (state == SessionState.IDLE || state.isTerminal) return null
    val now = nowMs()
    // 待认证全阶段共用 120s 请求有效期（进入 LOCAL_AUTH_SUCCESS 后仍受 grant 60s 约束）。
    if (state != SessionState.SESSION_ACTIVE && now >= requestExpiresAt) {
      failLocked("request_expired", now)
      return snapshotLocked()
    }
    if ((state == SessionState.LOCAL_AUTH_SUCCESS ||
        state == SessionState.PERMISSION_GRANTED ||
        state == SessionState.SESSION_ESTABLISHING)
    ) {
      val current = grant
      if (current == null || now >= current.expiresAt) {
        failLocked("grant_expired", now)
        return snapshotLocked()
      }
    }
    if (state == SessionState.SESSION_ACTIVE) {
      if (now >= sessionMaxUntil) {
        expireLocked("max_duration", now)
        return snapshotLocked()
      }
      if (now - lastActivityAt >= idleLimitMs) {
        expireLocked("idle_timeout", now)
        return snapshotLocked()
      }
    }
    return null
  }

  /** 动作前先应用到期判定；若已终止则拒绝本次动作。 */
  private fun finishTickBeforeActionLocked() {
    val expired = tickLocked()
    if (expired != null) {
      notifyObserver(expired)
      throw GateException(expired.error ?: "session_expired", "会话已过期或授权已失效，请重新发起")
    }
  }

  private fun requireState(expected: SessionState, code: String) {
    if (state != expected) {
      throw GateException(code, "当前状态 ${state.name} 不允许该操作（需要 ${expected.name}）")
    }
  }

  private fun requireSession(sessionId: String) {
    if (this.sessionId != sessionId) {
      throw GateException("session_mismatch", "会话 ID 不匹配")
    }
  }

  private fun requireUsableGrantLocked() {
    val current = grant
    if (current == null || !current.isSigned) {
      throw GateException("grant_not_ready", "本机认证授权尚未完成签名")
    }
    if (grantConsumed) {
      throw GateException("grant_consumed", "本机认证授权已被使用")
    }
    if (nowMs() >= current.expiresAt) {
      throw GateException("grant_expired", "本机认证授权已过期，请重新认证")
    }
  }

  private fun failLocked(reason: String, now: Long) {
    clearSecretsLocked()
    error = reason
    transitionLocked(SessionState.SESSION_FAILED, reason, now)
  }

  private fun expireLocked(reason: String, now: Long) {
    clearSecretsLocked()
    error = reason
    transitionLocked(SessionState.SESSION_EXPIRED, reason, now)
  }

  private fun clearSecretsLocked() {
    grant = null
    nonce = ""
    deviceUid = ""
  }

  private fun clearSessionLocked() {
    sessionId = null
    scopes = emptyList()
    createdAt = 0
    requestExpiresAt = 0
    grantConsumed = false
    sessionStartedAt = 0
    sessionMaxUntil = 0
    lastActivityAt = 0
    error = null
  }

  private fun transitionLocked(next: SessionState, reason: String?, now: Long) {
    val previous = state
    if (!isAllowedTransition(previous, next)) {
      throw GateException("invalid_state", "禁止的状态迁移 ${previous.name} → ${next.name}")
    }
    state = next
    recordLocked(previous, next, reason, now)
  }

  private fun recordLocked(from: SessionState, to: SessionState, reason: String?, now: Long) {
    audit.addLast(GateAuditEvent(now, from.name, to.name, reason))
    while (audit.size > MAX_AUDIT_EVENTS) {
      audit.removeFirst()
    }
  }

  private fun snapshotLocked(): GateSnapshot = GateSnapshot(
    state = state.name,
    sessionId = sessionId,
    scopes = scopes,
    error = error,
    grantExpiresAt = grant?.expiresAt,
    grantReady = grant?.isSigned == true,
    grantConsumed = grantConsumed,
    createdAt = createdAt.takeIf { it > 0 },
    requestExpiresAt = requestExpiresAt.takeIf { it > 0 },
    sessionStartedAt = sessionStartedAt.takeIf { it > 0 },
    sessionMaxUntil = sessionMaxUntil.takeIf { it > 0 },
    lastActivityAt = lastActivityAt.takeIf { it > 0 }
  )

  private fun grantFailureCode(): String = when (error) {
    "grant_expired" -> "grant_expired"
    "request_expired" -> "session_expired"
    else -> if (state == SessionState.SESSION_EXPIRED) "session_expired" else "grant_not_ready"
  }

  private fun notifyObserver(snapshot: GateSnapshot) {
    observer?.invoke(snapshot)
  }

  companion object {
    const val AUTH_METHOD_DEVICE_CREDENTIAL = "device_credential"
    const val DEFAULT_REQUEST_TTL_MS = 120_000L
    const val DEFAULT_GRANT_TTL_MS = 60_000L
    const val DEFAULT_MAX_SESSION_MS = 15 * 60_000L
    const val DEFAULT_IDLE_LIMIT_MS = 5 * 60_000L
    const val MAX_AUDIT_EVENTS = 64

    val ALLOWED_SCOPES: List<String> = listOf("SCREEN_VIEW", "INPUT_TOUCH")

    private val HEX32 = Regex("^[0-9a-f]{32}$")
    private val SIGNATURE_BASE64 = Regex("^[A-Za-z0-9+/]{86}==$")

    /** 进程内单例：LocalAuth / cast-stream / 未来 input-control 共用同一事实源。 */
    val instance: RemoteSessionGate by lazy { RemoteSessionGate() }

    /** 校验并规范化 scopes：非空、全部在白名单内、无重复；返回规范顺序。 */
    fun normalizeScopes(scopes: List<String>): List<String>? {
      if (scopes.isEmpty() || scopes.size > ALLOWED_SCOPES.size) return null
      if (scopes.any { it !in ALLOWED_SCOPES }) return null
      if (scopes.toSet().size != scopes.size) return null
      return ALLOWED_SCOPES.filter { it in scopes }
    }

    /** 允许的迁移：主链严格向前；非终态可进入 FAILED / REVOKED，ACTIVE 可进入 EXPIRED。 */
    fun isAllowedTransition(from: SessionState, to: SessionState): Boolean = when (from) {
      SessionState.IDLE -> to == SessionState.REQUEST_RECEIVED
      SessionState.REQUEST_RECEIVED -> to == SessionState.IDENTITY_VERIFIED || to.isFailureExit()
      SessionState.IDENTITY_VERIFIED -> to == SessionState.LOCAL_AUTH_REQUIRED || to.isFailureExit()
      SessionState.LOCAL_AUTH_REQUIRED -> to == SessionState.LOCAL_AUTHENTICATING || to.isFailureExit()
      SessionState.LOCAL_AUTHENTICATING -> to == SessionState.LOCAL_AUTH_SUCCESS || to.isFailureExit()
      SessionState.LOCAL_AUTH_SUCCESS -> to == SessionState.PERMISSION_GRANTED || to.isFailureExit()
      SessionState.PERMISSION_GRANTED -> to == SessionState.SESSION_ESTABLISHING || to.isFailureExit()
      SessionState.SESSION_ESTABLISHING -> to == SessionState.SESSION_ACTIVE || to.isFailureExit()
      SessionState.SESSION_ACTIVE -> to == SessionState.SESSION_EXPIRED || to.isFailureExit()
      SessionState.SESSION_EXPIRED,
      SessionState.SESSION_REVOKED,
      SessionState.SESSION_FAILED -> false
    }

    private fun SessionState.isFailureExit(): Boolean =
      this == SessionState.SESSION_FAILED || this == SessionState.SESSION_REVOKED

    /** 结束原因只保留安全 ASCII 标识，未知内容统一记为 `cancelled`（与桌面口径一致）。 */
    fun sanitizeReason(reason: String): String {
      val safe = reason.trim().lowercase()
      return if (safe in SAFE_REASONS) safe else "cancelled"
    }

    private val SAFE_REASONS = setOf(
      "auth_cancelled",
      "auth_failed",
      "auth_timeout",
      "unsupported",
      "projection_denied",
      "user_cancelled",
      "client_error",
      "request_expired",
      "grant_expired",
      "idle_timeout",
      "max_duration",
      "stopped",
      "connection_closed",
      "protocol_violation",
      "service_stopped",
      "busy",
      "handshake_rejected",
      "accessibility_unavailable",
      "device_locked",
      "blocked_window",
      "injection_failed",
      "injection_cancelled",
      "grant_invalid",
      "grant_consumed",
      "unauthorized"
    )

    private fun randomHex(bytesLen: Int): String {
      val bytes = ByteArray(bytesLen)
      SecureRandom().nextBytes(bytes)
      return bytes.joinToString("") { "%02x".format(it) }
    }
  }
}