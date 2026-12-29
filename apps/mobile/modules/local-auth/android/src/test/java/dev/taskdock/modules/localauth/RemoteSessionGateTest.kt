package dev.taskdock.modules.localauth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * RemoteSessionGate 状态机与时限断言（JVM 单测，不依赖 Android SDK）。
 * 契约见 docs/mobile/22-android-remote-control.md §5。
 */
class RemoteSessionGateTest {
  private val sessionId = "0123456789abcdef0123456789abcdef"
  private val nonce = "fedcba9876543210fedcba9876543210"
  private val deviceUid = "device-uid-001"
  private val scopes = listOf("SCREEN_VIEW", "INPUT_TOUCH")
  private val signature = "A".repeat(86) + "=="

  private class FakeClock(var now: Long = 1_000_000L) {
    fun advance(ms: Long) {
      now += ms
    }
  }

  private fun newGate(clock: FakeClock, requestTtl: Long = 120_000L, grantTtl: Long = 60_000L): RemoteSessionGate {
    val gate = RemoteSessionGate(
      nowMs = { clock.now },
      requestTtlMs = requestTtl,
      grantTtlMs = grantTtl,
      maxSessionMs = 15 * 60_000L,
      idleLimitMs = 5 * 60_000L
    )
    gate.grantIdGenerator = { "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" }
    return gate
  }

  private fun driveToAuthenticating(gate: RemoteSessionGate): GateSnapshot {
    gate.beginRequest(nonce, deviceUid, scopes)
    gate.bindSessionIdentity(sessionId)
    gate.requireLocalAuth(sessionId)
    return gate.beginLocalAuth(sessionId)
  }

  private fun driveToSignedGrant(gate: RemoteSessionGate) {
    driveToAuthenticating(gate)
    gate.onLocalAuthSucceeded(sessionId)
    gate.attachGrantSignature(sessionId, signature)
  }

  private fun driveToActive(gate: RemoteSessionGate) {
    driveToSignedGrant(gate)
    gate.markPermissionGranted(sessionId)
    gate.beginSessionEstablishing(sessionId)
    gate.activateSession(sessionId)
  }

  @Test
  fun happyPathWalksEveryStateInOrder() {
    val clock = FakeClock()
    val gate = newGate(clock)
    assertEquals(SessionState.IDLE.name, gate.snapshot().state)

    assertEquals(SessionState.REQUEST_RECEIVED.name, gate.beginRequest(nonce, deviceUid, scopes).state)
    assertEquals(SessionState.IDENTITY_VERIFIED.name, gate.bindSessionIdentity(sessionId).state)
    assertEquals(SessionState.LOCAL_AUTH_REQUIRED.name, gate.requireLocalAuth(sessionId).state)
    assertEquals(SessionState.LOCAL_AUTHENTICATING.name, gate.beginLocalAuth(sessionId).state)

    val draft = gate.onLocalAuthSucceeded(sessionId)
    assertFalse(draft.isSigned)
    assertEquals(SessionState.LOCAL_AUTH_SUCCESS.name, gate.snapshot().state)
    assertEquals("taskdock-control-v1|grant|aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa|$sessionId|$nonce|$deviceUid|SCREEN_VIEW,INPUT_TOUCH|device_credential|${clock.now}|${clock.now + 60_000}", draft.signPayload())

    val signed = gate.attachGrantSignature(sessionId, signature)
    assertTrue(signed.isSigned)
    assertEquals(sessionId, signed.sessionId)
    assertEquals(nonce, signed.sessionNonce)
    assertEquals(deviceUid, signed.deviceUid)
    assertEquals(scopes, signed.scopes)
    assertEquals("device_credential", signed.authMethod)
    assertEquals(clock.now + 60_000, signed.expiresAt)

    assertEquals(SessionState.PERMISSION_GRANTED.name, gate.markPermissionGranted(sessionId).state)
    assertEquals(SessionState.SESSION_ESTABLISHING.name, gate.beginSessionEstablishing(sessionId).state)
    val active = gate.activateSession(sessionId)
    assertEquals(SessionState.SESSION_ACTIVE.name, active.state)
    assertTrue(active.grantConsumed)
    assertFalse(active.grantReady)
    assertNull(active.grantExpiresAt)
    assertEquals(clock.now, active.sessionStartedAt)
    assertEquals(clock.now + 15 * 60_000L, active.sessionMaxUntil)
  }

  @Test
  fun scopesAreNormalizedAndValidated() {
    val clock = FakeClock()
    val gate = newGate(clock)
    val snap = gate.beginRequest(nonce, deviceUid, listOf("INPUT_TOUCH", "SCREEN_VIEW"))
    assertEquals(listOf("SCREEN_VIEW", "INPUT_TOUCH"), snap.scopes)

    val rejected = RemoteSessionGate()
    assertEquals("invalid_request", assertThrows(GateException::class.java) { rejected.beginRequest(nonce, deviceUid, emptyList()) }.code)
    assertEquals("invalid_request", assertThrows(GateException::class.java) { rejected.beginRequest(nonce, deviceUid, listOf("SCREEN_VIEW", "SCREEN_VIEW")) }.code)
    assertEquals("invalid_request", assertThrows(GateException::class.java) { rejected.beginRequest(nonce, deviceUid, listOf("INPUT_KEYBOARD")) }.code)
    assertEquals("invalid_request", assertThrows(GateException::class.java) { rejected.beginRequest("not-hex", deviceUid, scopes) }.code)
    assertEquals(SessionState.IDLE.name, rejected.snapshot().state)
  }

  @Test
  fun skippingLocalAuthIsForbiddenAtEveryStage() {
    val clock = FakeClock()
    val gate = newGate(clock)

    // 未到 LOCAL_AUTH_AUTHENTICATING 不能生成 grant。
    gate.beginRequest(nonce, deviceUid, scopes)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.onLocalAuthSucceeded(sessionId) }.code)
    gate.bindSessionIdentity(sessionId)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.attachGrantSignature(sessionId, signature) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.markPermissionGranted(sessionId) }.code)
    gate.requireLocalAuth(sessionId)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.beginSessionEstablishing(sessionId) }.code)
    gate.beginLocalAuth(sessionId)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.markPermissionGranted(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.activateSession(sessionId) }.code)
  }

  @Test
  fun failureDuringAuthCannotAdvanceToAuthorized() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToAuthenticating(gate)
    val failed = gate.fail(sessionId, "auth_cancelled")
    assertEquals(SessionState.SESSION_FAILED.name, failed.state)
    assertEquals("auth_cancelled", failed.error)
    assertFalse(failed.grantReady)
    assertNull(failed.sessionId?.let { if (failed.grantReady) it else null })

    // 终态拒绝任何前进动作。
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.onLocalAuthSucceeded(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.attachGrantSignature(sessionId, signature) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.markPermissionGranted(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.beginSessionEstablishing(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.activateSession(sessionId) }.code)
    assertEquals("control_busy", assertThrows(GateException::class.java) { gate.beginRequest(nonce, deviceUid, scopes) }.code)
    assertEquals("grant_not_ready", assertThrows(GateException::class.java) { gate.getGrantForHandshake(sessionId) }.code)
  }

  @Test
  fun sessionMismatchIsRejected() {
    val clock = FakeClock()
    val gate = newGate(clock)
    val other = "11111111111111111111111111111111"
    gate.beginRequest(nonce, deviceUid, scopes)
    assertEquals("invalid_request", assertThrows(GateException::class.java) { gate.bindSessionIdentity("not-hex") }.code)
    gate.bindSessionIdentity(sessionId)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.requireLocalAuth(other) }.code)
    gate.requireLocalAuth(sessionId)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.beginLocalAuth(other) }.code)
    gate.beginLocalAuth(sessionId)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.onLocalAuthSucceeded(other) }.code)
    gate.onLocalAuthSucceeded(sessionId)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.attachGrantSignature(other, signature) }.code)
    gate.attachGrantSignature(sessionId, signature)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.markPermissionGranted(other) }.code)
    assertEquals("session_mismatch", assertThrows(GateException::class.java) { gate.revoke(other, "stopped") }.code)
  }

  @Test
  fun requestExpiresAfter120SecondsIncludingDuringAuth() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToAuthenticating(gate)
    clock.advance(120_000L)
    val snap = gate.snapshot()
    assertEquals(SessionState.SESSION_FAILED.name, snap.state)
    assertEquals("request_expired", snap.error)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.onLocalAuthSucceeded(sessionId) }.code)
  }

  @Test
  fun grantExpiresAfter60SecondsAndCannotBeUsed() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToSignedGrant(gate)
    clock.advance(60_000L)
    assertEquals("grant_expired", assertThrows(GateException::class.java) { gate.markPermissionGranted(sessionId) }.code)
    val snap = gate.snapshot()
    assertEquals(SessionState.SESSION_FAILED.name, snap.state)
    assertEquals("grant_expired", snap.error)
    assertFalse(snap.grantReady)
  }

  @Test
  fun unsignedGrantCannotBeUsed() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToAuthenticating(gate)
    gate.onLocalAuthSucceeded(sessionId)
    assertEquals("grant_not_ready", assertThrows(GateException::class.java) { gate.markPermissionGranted(sessionId) }.code)
    assertEquals("grant_not_ready", assertThrows(GateException::class.java) { gate.getGrantForHandshake(sessionId) }.code)
    assertEquals("invalid_request", assertThrows(GateException::class.java) { gate.attachGrantSignature(sessionId, "bad-signature") }.code)
    assertEquals(SessionState.LOCAL_AUTH_SUCCESS.name, gate.snapshot().state)
  }

  @Test
  fun grantIsConsumedOnceOnActivation() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToSignedGrant(gate)
    gate.markPermissionGranted(sessionId)
    gate.beginSessionEstablishing(sessionId)
    val active = gate.activateSession(sessionId)
    assertTrue(active.grantConsumed)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.getGrantForHandshake(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.activateSession(sessionId) }.code)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.beginSessionEstablishing(sessionId) }.code)
  }

  @Test
  fun requestCanBeRevokedBeforeActiveButNotActive() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToSignedGrant(gate)
    val revoked = gate.revoke(sessionId, "user_cancelled")
    assertEquals(SessionState.SESSION_REVOKED.name, revoked.state)
    assertEquals("user_cancelled", revoked.error)
    assertFalse(revoked.grantReady)

    val clock2 = FakeClock()
    val gate2 = newGate(clock2)
    driveToActive(gate2)
    val stopped = gate2.revoke(sessionId, "stopped")
    assertEquals(SessionState.SESSION_REVOKED.name, stopped.state)
    assertEquals("stopped", stopped.error)
  }

  @Test
  fun activeSessionReachesMaxDurationAt15Minutes() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToActive(gate)
    // 每 4 分钟有一次输入，避免先触发 5 分钟空闲超时。
    clock.advance(4 * 60_000L)
    gate.noteInput(sessionId)
    clock.advance(4 * 60_000L)
    gate.noteInput(sessionId)
    clock.advance(4 * 60_000L)
    gate.noteInput(sessionId)
    clock.advance(2 * 60_000L)
    gate.noteInput(sessionId)
    clock.advance(60_000L - 1)
    assertEquals(SessionState.SESSION_ACTIVE.name, gate.snapshot().state)
    clock.advance(1)
    val snap = gate.snapshot()
    assertEquals(SessionState.SESSION_EXPIRED.name, snap.state)
    assertEquals("max_duration", snap.error)
    assertTrue(snap.grantConsumed)
  }

  @Test
  fun activeSessionEndsAfter5MinutesWithoutInput() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToActive(gate)
    clock.advance(4 * 60_000L)
    assertEquals(SessionState.SESSION_ACTIVE.name, gate.noteInput(sessionId).state)
    clock.advance(4 * 60_000L)
    assertEquals(SessionState.SESSION_ACTIVE.name, gate.snapshot().state)
    clock.advance(60_000L)
    val snap = gate.snapshot()
    assertEquals(SessionState.SESSION_EXPIRED.name, snap.state)
    assertEquals("idle_timeout", snap.error)
    assertEquals("session_expired", assertThrows(GateException::class.java) { gate.noteInput(sessionId) }.code)
  }

  @Test
  fun resetIsOnlyAllowedFromIdleOrTerminal() {
    val clock = FakeClock()
    val gate = newGate(clock)
    assertEquals(SessionState.IDLE.name, gate.reset().state)
    driveToAuthenticating(gate)
    assertEquals("invalid_state", assertThrows(GateException::class.java) { gate.reset() }.code)
    gate.fail(sessionId, "auth_failed")
    val reset = gate.reset()
    assertEquals(SessionState.IDLE.name, reset.state)
    assertNull(reset.sessionId)
    assertNull(reset.error)
    assertTrue(reset.scopes.isEmpty())
    // 重置后可以重新发起完整流程。
    assertEquals(SessionState.REQUEST_RECEIVED.name, gate.beginRequest(nonce, deviceUid, scopes).state)
  }

  @Test
  fun onlyDocumentedStateTransitionsAreAllowed() {
    val failureExit = setOf(SessionState.SESSION_FAILED, SessionState.SESSION_REVOKED)
    val expected: Map<SessionState, Set<SessionState>> = mapOf(
      SessionState.IDLE to setOf(SessionState.REQUEST_RECEIVED),
      SessionState.REQUEST_RECEIVED to setOf(SessionState.IDENTITY_VERIFIED) + failureExit,
      SessionState.IDENTITY_VERIFIED to setOf(SessionState.LOCAL_AUTH_REQUIRED) + failureExit,
      SessionState.LOCAL_AUTH_REQUIRED to setOf(SessionState.LOCAL_AUTHENTICATING) + failureExit,
      SessionState.LOCAL_AUTHENTICATING to setOf(SessionState.LOCAL_AUTH_SUCCESS) + failureExit,
      SessionState.LOCAL_AUTH_SUCCESS to setOf(SessionState.PERMISSION_GRANTED) + failureExit,
      SessionState.PERMISSION_GRANTED to setOf(SessionState.SESSION_ESTABLISHING) + failureExit,
      SessionState.SESSION_ESTABLISHING to setOf(SessionState.SESSION_ACTIVE) + failureExit,
      SessionState.SESSION_ACTIVE to setOf(SessionState.SESSION_EXPIRED) + failureExit,
      SessionState.SESSION_EXPIRED to emptySet(),
      SessionState.SESSION_REVOKED to emptySet(),
      SessionState.SESSION_FAILED to emptySet()
    )
    for (from in SessionState.values()) {
      for (to in SessionState.values()) {
        assertEquals(
          "$from → $to",
          to in expected.getValue(from),
          RemoteSessionGate.isAllowedTransition(from, to)
        )
      }
    }
  }

  @Test
  fun auditRecordsTransitionsWithoutSecrets() {
    val clock = FakeClock()
    val gate = newGate(clock)
    driveToAuthenticating(gate)
    val events = gate.auditEvents()
    assertEquals(4, events.size)
    assertEquals("IDLE", events.first().from)
    assertEquals(SessionState.REQUEST_RECEIVED.name, events.first().to)
    val flat = events.joinToString("|") { "${it.from}->${it.to}:${it.reason}" }
    assertFalse(flat.contains(nonce))
    assertFalse(flat.contains(sessionId))
    assertFalse(flat.contains(deviceUid))
    assertFalse(flat.contains(signature))
    assertNotNull(gate.lastAudit())
  }

  @Test
  fun unknownReasonsAreSanitized() {
    assertEquals("stopped", RemoteSessionGate.sanitizeReason("stopped"))
    assertEquals("cancelled", RemoteSessionGate.sanitizeReason("rm -rf /"))
    assertEquals("cancelled", RemoteSessionGate.sanitizeReason(""))
  }
}