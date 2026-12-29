package dev.taskdock.modules.inputcontrol

import kotlin.math.roundToInt

/** 支持透传给无障碍服务的导航键（协议只允许这三个）。 */
enum class NavKey {
  BACK,
  HOME,
  RECENTS;

  companion object {
    fun parse(raw: String?): NavKey? = entries.firstOrNull { it.name == raw }
  }
}

/** 归一化坐标 → 像素路径的纯数据结果（不含 Android 类型，便于 JVM 单测）。 */
data class GesturePlan(
  val points: List<Pair<Float, Float>>,
  val durationMs: Int
) {
  val isSwipe: Boolean
    get() = points.size > 1
}

object GesturePath {
  const val TAP_DURATION_MS = 60
  const val LONG_MIN_MS = 400
  const val LONG_MAX_MS = 2000
  const val SWIPE_MIN_MS = 20
  const val SWIPE_MAX_MS = 2000
  const val MIN_SWIPE_POINTS = 2
  const val MAX_SWIPE_POINTS = 64

  /** 坐标必须是有限数且落在 [0,1]；越界直接拒绝，不夹取。 */
  fun isValidNormalized(value: Double): Boolean = value.isFinite() && value in 0.0..1.0

  /** 归一化坐标映射到 `0..size-1` 的像素索引（0 与 1 分别对应屏幕两条边）。 */
  fun toPixel(normalized: Double, size: Int): Float {
    if (size <= 0) return 0f
    val clamped = if (normalized.isFinite()) normalized.coerceIn(0.0, 1.0) else 0.0
    return (clamped * (size - 1).toDouble()).toFloat()
  }

  fun toPixelPair(x: Double, y: Double, width: Int, height: Int): Pair<Float, Float>? {
    if (!isValidNormalized(x) || !isValidNormalized(y)) return null
    if (width <= 0 || height <= 0) return null
    return toPixel(x, width) to toPixel(y, height)
  }

  fun clampDurationMs(kindRaw: String, requestedMs: Int): Int = when (kindRaw) {
    "tap" -> TAP_DURATION_MS
    "long" -> requestedMs.coerceIn(LONG_MIN_MS, LONG_MAX_MS)
    "swipe" -> requestedMs.coerceIn(SWIPE_MIN_MS, SWIPE_MAX_MS)
    else -> TAP_DURATION_MS
  }

  fun buildTap(xNorm: Double, yNorm: Double, width: Int, height: Int): GesturePlan? {
    val point = toPixelPair(xNorm, yNorm, width, height) ?: return null
    return GesturePlan(listOf(point), TAP_DURATION_MS)
  }

  fun buildLongPress(xNorm: Double, yNorm: Double, width: Int, height: Int, requestedMs: Int): GesturePlan? {
    val point = toPixelPair(xNorm, yNorm, width, height) ?: return null
    return GesturePlan(listOf(point), clampDurationMs("long", requestedMs))
  }

  /**
   * 滑动路径：2–64 个归一化点；任一点非法或尺寸无效即整条拒绝。
   * 时长按协议区间 [20, 2000] 收敛。
   */
  fun buildSwipe(
    normPoints: List<Pair<Double, Double>>,
    width: Int,
    height: Int,
    requestedMs: Int
  ): GesturePlan? {
    if (normPoints.size !in MIN_SWIPE_POINTS..MAX_SWIPE_POINTS) return null
    if (width <= 0 || height <= 0) return null
    val points = ArrayList<Pair<Float, Float>>(normPoints.size)
    for ((x, y) in normPoints) {
      points.add(toPixelPair(x, y, width, height) ?: return null)
    }
    return GesturePlan(points, clampDurationMs("swipe", requestedMs))
  }

  /** 采样点抽稀：保留首尾，最多 [MAX_SWIPE_POINTS] 个点（供上游轨迹采样使用）。 */
  fun thinPoints(points: List<Pair<Double, Double>>, maxPoints: Int = MAX_SWIPE_POINTS): List<Pair<Double, Double>> {
    if (maxPoints < 2 || points.size <= maxPoints) return points
    val result = ArrayList<Pair<Double, Double>>(maxPoints)
    val step = (points.size - 1).toDouble() / (maxPoints - 1).toDouble()
    for (i in 0 until maxPoints) {
      val index = (i * step).roundToInt().coerceIn(0, points.size - 1)
      result.add(points[index])
    }
    return result
  }
}