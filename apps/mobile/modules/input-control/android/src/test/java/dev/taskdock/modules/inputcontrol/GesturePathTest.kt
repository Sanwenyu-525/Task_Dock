package dev.taskdock.modules.inputcontrol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** GesturePath 纯函数单测：归一化校验、像素换算、时长收敛与路径点数上限。 */
class GesturePathTest {
  private val width = 1080
  private val height = 2400

  @Test
  fun normalizedCoordinatesRejectNonFiniteAndOutOfRange() {
    assertTrue(GesturePath.isValidNormalized(0.0))
    assertTrue(GesturePath.isValidNormalized(1.0))
    assertTrue(GesturePath.isValidNormalized(0.5))
    assertFalse(GesturePath.isValidNormalized(-0.0001))
    assertFalse(GesturePath.isValidNormalized(1.0001))
    assertFalse(GesturePath.isValidNormalized(Double.NaN))
    assertFalse(GesturePath.isValidNormalized(Double.POSITIVE_INFINITY))
    assertFalse(GesturePath.isValidNormalized(Double.NEGATIVE_INFINITY))
  }

  @Test
  fun normalizedMapsToPixelEdgesInclusively() {
    assertEquals(0f, GesturePath.toPixel(0.0, width), 0f)
    assertEquals((width - 1).toFloat(), GesturePath.toPixel(1.0, width), 0f)
    assertEquals((height - 1).toFloat(), GesturePath.toPixel(1.0, height), 0f)
    assertEquals((width - 1) * 0.5f, GesturePath.toPixel(0.5, width), 0.01f)
    assertEquals(0f, GesturePath.toPixel(0.0, 0), 0f)

    assertNull(GesturePath.toPixelPair(-0.1, 0.5, width, height))
    assertNull(GesturePath.toPixelPair(0.5, 1.1, width, height))
    assertNull(GesturePath.toPixelPair(0.5, 0.5, 0, height))
    assertNotNull(GesturePath.toPixelPair(1.0, 1.0, width, height))
  }

  @Test
  fun tapBuildsSinglePointSixtyMillisecondStroke() {
    val center = GesturePath.buildTap(0.5, 0.5, width, height)!!
    assertEquals(1, center.points.size)
    assertEquals(60, center.durationMs)
    assertFalse(center.isSwipe)
    assertEquals((width - 1) * 0.5f, center.points[0].first, 0.01f)
    assertEquals((height - 1) * 0.5f, center.points[0].second, 0.01f)

    val topLeft = GesturePath.buildTap(0.0, 0.0, width, height)!!
    assertEquals(0f, topLeft.points[0].first, 0f)
    assertEquals(0f, topLeft.points[0].second, 0f)
    val bottomRight = GesturePath.buildTap(1.0, 1.0, width, height)!!
    assertEquals((width - 1).toFloat(), bottomRight.points[0].first, 0f)
    assertEquals((height - 1).toFloat(), bottomRight.points[0].second, 0f)

    assertNull(GesturePath.buildTap(1.01, 0.5, width, height))
    assertNull(GesturePath.buildTap(0.5, -0.01, width, height))
    assertNull(GesturePath.buildTap(0.5, 0.5, width, 0))
  }

  @Test
  fun longPressDurationIsClampedTo400Through2000() {
    assertEquals(400, GesturePath.buildLongPress(0.5, 0.5, width, height, 100)!!.durationMs)
    assertEquals(600, GesturePath.buildLongPress(0.5, 0.5, width, height, 600)!!.durationMs)
    assertEquals(2000, GesturePath.buildLongPress(0.5, 0.5, width, height, 99999)!!.durationMs)
    assertNull(GesturePath.buildLongPress(2.0, 0.5, width, height, 600))
  }

  @Test
  fun swipeValidatesPointCountAndEachPoint() {
    assertNull(GesturePath.buildSwipe(listOf(0.1 to 0.1), width, height, 200))
    assertNull(GesturePath.buildSwipe(List(65) { 0.5 to 0.5 }, width, height, 200))

    val two = GesturePath.buildSwipe(listOf(0.1 to 0.2, 0.9 to 0.8), width, height, 200)!!
    assertEquals(2, two.points.size)
    assertTrue(two.isSwipe)
    assertEquals(200, two.durationMs)
    assertEquals((width - 1) * 0.1f, two.points[0].first, 0.01f)
    assertEquals((height - 1) * 0.8f, two.points[1].second, 0.01f)

    val maxPoints = List(64) { i -> (i / 63.0) to (i / 63.0) }
    val maxPlan = GesturePath.buildSwipe(maxPoints, width, height, 2000)!!
    assertEquals(64, maxPlan.points.size)

    // 任一点越界即整条拒绝，不夹取。
    assertNull(GesturePath.buildSwipe(listOf(0.1 to 0.2, 1.2 to 0.8), width, height, 200))
    assertNull(GesturePath.buildSwipe(listOf(0.1 to 0.2, 0.5 to Double.NaN), width, height, 200))
    assertNull(GesturePath.buildSwipe(listOf(0.1 to 0.2, 0.5 to 0.8), width, height, 200).let {
      GesturePath.buildSwipe(listOf(0.1 to 0.2, 0.5 to 0.8), 0, height, 200)
    })
  }

  @Test
  fun swipeDurationIsClampedTo20Through2000() {
    val pts = listOf(0.1 to 0.1, 0.9 to 0.9)
    assertEquals(20, GesturePath.buildSwipe(pts, width, height, 5)!!.durationMs)
    assertEquals(500, GesturePath.buildSwipe(pts, width, height, 500)!!.durationMs)
    assertEquals(2000, GesturePath.buildSwipe(pts, width, height, 5000)!!.durationMs)
    assertEquals(20, GesturePath.clampDurationMs("swipe", Int.MIN_VALUE))
    assertEquals(2000, GesturePath.clampDurationMs("swipe", Int.MAX_VALUE))
  }

  @Test
  fun thinningKeepsEndpointsAndRespectsLimit() {
    val points = List(200) { i -> (i / 199.0) to (i / 398.0) }
    val thinned = GesturePath.thinPoints(points, 64)
    assertEquals(64, thinned.size)
    assertEquals(points.first(), thinned.first())
    assertEquals(points.last(), thinned.last())
    val short = listOf(0.0 to 0.0, 1.0 to 1.0)
    assertEquals(short, GesturePath.thinPoints(short, 64))
  }
}