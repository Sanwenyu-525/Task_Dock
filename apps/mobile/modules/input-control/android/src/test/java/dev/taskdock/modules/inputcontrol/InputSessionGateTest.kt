package dev.taskdock.modules.inputcontrol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** InputSessionGate 单测：会话绑定、scope、锁屏 / 系统窗口、seq 严格递增与停止。 */
class InputSessionGateTest {
  private val sessionId = "0123456789abcdef0123456789abcdef"
  private val otherSession = "11111111111111111111111111111111"
  private val scopes = listOf("SCREEN_VIEW", "INPUT_TOUCH")

  private class FakeProbe(var activeSession: String? = null) {
    fun probe(sid: String): Boolean = sid == activeSession
  }

  private fun gate(probe: FakeProbe) = InputSessionGate { probe.probe(it) }

  @Test
  fun startRequiresValidSessionAndInputTouchScope() {
    val probe = FakeProbe(sessionId)
    val g = gate(probe)

    assertEquals("invalid_request", assertThrows(InputGateException::class.java) { g.start("bad", scopes) }.code)
    assertEquals("scope_denied", assertThrows(InputGateException::class.java) {
      g.start(sessionId, listOf("SCREEN_VIEW"))
    }.code)
    assertEquals("scope_denied", assertThrows(InputGateException::class.java) {
      g.start(sessionId, listOf("SCREEN_VIEW", "INPUT_KEYBOARD"))
    }.code)
    assertEquals("scope_denied", assertThrows(InputGateException::class.java) {
      g.start(sessionId, listOf("SCREEN_VIEW", "INPUT_TOUCH", "SCREEN_VIEW"))
    }.code)

    probe.activeSession = null
    assertEquals("session_inactive", assertThrows(InputGateException::class.java) {
      g.start(sessionId, scopes)
    }.code)
    assertFalse(g.snapshot().active)

    probe.activeSession = sessionId
    val snap = g.start(sessionId, listOf("INPUT_TOUCH", "SCREEN_VIEW"))
    assertTrue(snap.active)
    assertEquals(sessionId, snap.sessionId)
    assertEquals(listOf("SCREEN_VIEW", "INPUT_TOUCH"), snap.scopes)
    assertEquals(0L, snap.lastSeq)

    assertEquals("busy", assertThrows(InputGateException::class.java) { g.start(sessionId, scopes) }.code)
  }

  @Test
  fun authorizeRejectsOutsideSessionWrongSessionOrScopeOrInactive() {
    val probe = FakeProbe(sessionId)
    val g = gate(probe)
    assertTrue(g.authorize(sessionId, 1).let { it is InputDecision.Rejected && it.code == "no_active_input_session" })

    g.start(sessionId, scopes)
    assertTrue(g.authorize(otherSession, 1).let { it is InputDecision.Rejected && it.code == "session_mismatch" })

    probe.activeSession = null
    assertTrue(g.authorize(sessionId, 1).let { it is InputDecision.Rejected && it.code == "session_inactive" })
    // 被拒绝的指令不消费 seq。
    assertEquals(0L, g.snapshot().lastSeq)
    probe.activeSession = sessionId
    assertTrue(g.authorize(sessionId, 1) is InputDecision.Allowed)
  }

  @Test
  fun seqMustStartAtOneAndIncreaseStrictlyWithoutReplayOrGaps() {
    val probe = FakeProbe(sessionId)
    val g = gate(probe)
    g.start(sessionId, scopes)

    assertTrue(g.authorize(sessionId, 0).let { it is InputDecision.Rejected && it.code == "protocol_violation" })
    assertTrue(g.authorize(sessionId, 2).let { it is InputDecision.Rejected && it.code == "protocol_violation" })
    assertEquals(0L, g.snapshot().lastSeq)

    assertTrue(g.authorize(sessionId, 1) is InputDecision.Allowed)
    assertEquals(1L, g.snapshot().lastSeq)

    // 重复 / 回退：replay，不改变 lastSeq。
    assertTrue(g.authorize(sessionId, 1).let { it is InputDecision.Rejected && it.code == "replay" })
    assertTrue(g.authorize(sessionId, 0).let { it is InputDecision.Rejected && it.code == "protocol_violation" })
    assertEquals(1L, g.snapshot().lastSeq)

    // 跳号：protocol_violation。
    assertTrue(g.authorize(sessionId, 3).let { it is InputDecision.Rejected && it.code == "protocol_violation" })
    assertEquals(1L, g.snapshot().lastSeq)

    assertTrue(g.authorize(sessionId, 2) is InputDecision.Allowed)
    assertEquals(2L, g.snapshot().lastSeq)
  }

  @Test
  fun blockedWindowAndLockScreenAreRejectedWithoutConsumingSeq() {
    val probe = FakeProbe(sessionId)
    val g = gate(probe)
    g.start(sessionId, scopes)

    val locked = g.authorize(sessionId, 1, blockedReason = "device_locked")
    assertTrue(locked is InputDecision.Rejected && locked.code == "device_locked")
    val blocked = g.authorize(sessionId, 1, blockedReason = "blocked_window")
    assertTrue(blocked is InputDecision.Rejected && blocked.code == "blocked_window")
    val unknown = g.authorize(sessionId, 1, blockedReason = "arbitrary-reason")
    assertTrue(unknown is InputDecision.Rejected && unknown.code == "blocked_window")
    assertEquals(0L, g.snapshot().lastSeq)

    assertTrue(g.authorize(sessionId, 1) is InputDecision.Allowed)
  }

  @Test
  fun navKeysAreLimitedToBackHomeRecents() {
    assertEquals(NavKey.BACK, NavKey.parse("BACK"))
    assertEquals(NavKey.HOME, NavKey.parse("HOME"))
    assertEquals(NavKey.RECENTS, NavKey.parse("RECENTS"))
    assertEquals(null, NavKey.parse("back"))
    assertEquals(null, NavKey.parse("MENU"))
    assertEquals(null, NavKey.parse(null))

    val probe = FakeProbe(sessionId)
    val g = gate(probe)
    g.start(sessionId, scopes)
    assertTrue(g.authorize(sessionId, 1, key = NavKey.BACK) is InputDecision.Allowed)
    assertTrue(g.authorize(sessionId, 2, key = NavKey.HOME) is InputDecision.Allowed)
    assertTrue(g.authorize(sessionId, 3, key = NavKey.RECENTS) is InputDecision.Allowed)
  }

  @Test
  fun stopOnlyClearsMatchingSessionAndIsIdempotent() {
    val probe = FakeProbe(sessionId)
    val g = gate(probe)
    g.start(sessionId, scopes)
    g.authorize(sessionId, 1)

    g.stop(otherSession)
    assertTrue(g.snapshot().active)
    assertEquals(1L, g.snapshot().lastSeq)

    g.stop(sessionId)
    assertFalse(g.snapshot().active)
    assertEquals(null, g.snapshot().sessionId)
    assertEquals(0L, g.snapshot().lastSeq)
    g.stop(sessionId)
    assertTrue(g.authorize(sessionId, 2).let { it is InputDecision.Rejected && it.code == "no_active_input_session" })

    // 可以重新 start 新会话，seq 重新从 1 开始。
    g.start(sessionId, scopes)
    assertTrue(g.authorize(sessionId, 1) is InputDecision.Allowed)
    g.stop(null)
    assertFalse(g.snapshot().active)
  }
}