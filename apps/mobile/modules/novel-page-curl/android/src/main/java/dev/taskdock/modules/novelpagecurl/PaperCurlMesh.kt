package dev.taskdock.modules.novelpagecurl

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin

/** Pure deformation mesh. Texture coordinates are the bitmap's original grid;
 * only positions are warped, so backward turns do not mirror readable text. */
internal object PaperCurlMesh {
    const val COLUMNS = 48
    const val ROWS = 16

    data class Frame(
        val vertices: FloatArray,
        /** Cells facing away from the reader; paint paper back over texture. */
        val backCells: BooleanArray,
        val foldCenterX: Float,
        val foldRadius: Float,
    )

    fun frame(width: Float, height: Float, progress: Float, touchY: Float, forward: Boolean): Frame? {
        if (!width.isFinite() || !height.isFinite() || width <= 0f || height <= 0f ||
            !progress.isFinite() || !touchY.isFinite() || progress !in 0f..1f || touchY !in 0f..1f) return null
        val radius = min(width * .13f, height * .11f).coerceAtLeast(1f)
        val p = progress
        // Start at the trailing edge; at 1 the entire outgoing cylinder has
        // crossed the opposite edge (including its farthest forward point).
        val fold = width * (1f - p) - radius * 1.45f * p
        val tilt = width * .13f * (touchY - .5f) * sin(PI * p).toFloat()
        val vertices = FloatArray((COLUMNS + 1) * (ROWS + 1) * 2)
        val back = BooleanArray(COLUMNS * ROWS)
        fun normalizedX(x: Float) = if (forward) x else width - x
        fun foldAt(y: Float) = fold + tilt * (2f * y / height - 1f)
        fun bend(x: Float, y: Float): Pair<Float, Float> {
            val u = normalizedX(x)
            val f = foldAt(y)
            val s = u - f
            if (s <= 0f || p == 0f) return x to y
            val theta = min(s / radius, PI.toFloat())
            val extra = (s - PI.toFloat() * radius).coerceAtLeast(0f)
            val curvedX = f + radius * sin(theta) - extra
            val z = radius * (1f - cos(theta))
            // A small perspective contraction around the finger height gives
            // the lifted paper depth without changing source content indices.
            val centerY = height * touchY
            val actualY = centerY + (y - centerY) * (1f - .10f * z / (2f * radius))
            return (if (forward) curvedX else width - curvedX) to actualY
        }
        for (row in 0..ROWS) for (column in 0..COLUMNS) {
            val at = (row * (COLUMNS + 1) + column) * 2
            val x = width * column / COLUMNS
            val y = height * row / ROWS
            val (dx, dy) = bend(x, y)
            vertices[at] = dx
            vertices[at + 1] = dy
        }
        for (row in 0 until ROWS) for (column in 0 until COLUMNS) {
            val u = normalizedX(width * (column + .5f) / COLUMNS)
            val y = height * (row + .5f) / ROWS
            back[row * COLUMNS + column] = p > 0f && u - foldAt(y) > radius * (PI / 2).toFloat()
        }
        return Frame(vertices, back, if (forward) fold else width - fold, radius)
    }
}
