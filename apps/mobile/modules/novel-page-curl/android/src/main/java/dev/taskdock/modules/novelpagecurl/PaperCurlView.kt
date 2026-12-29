package dev.taskdock.modules.novelpagecurl

import android.animation.Animator
import android.animation.AnimatorListenerAdapter
import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import android.os.Looper
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs

/** Sibling overlay only. It draws the actually mounted outgoing/target pages
 * as textured bitmaps, deforms the outgoing page mesh, paints its backside
 * and casts a moving shadow over the actual destination. It never scrolls,
 * stores manuscript data, or captures any other view. */
class PaperCurlView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
    private val texture = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val shade = Paint(Paint.ANTI_ALIAS_FLAG)
    private val backPath = Path()
    private val destination = RectF()
    private var token: String? = null
    private var generation: String? = null
    private var outgoing: Bitmap? = null
    private var target: Bitmap? = null
    private var paper = Color.WHITE
    private var forward = true
    private var progress = 0f
    private var touchY = .5f
    private var animation: ValueAnimator? = null
    /** Adapter must restore only a still-current speculative host position. */
    var onInvalidated: ((String) -> Unit)? = null
    private fun main() = Looper.myLooper() == Looper.getMainLooper()
    private fun matches(value: String, currentGeneration: String) =
        main() && token == value && generation == currentGeneration && isAttachedToWindow

    init {
        setWillNotDraw(false)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        // The JS host retains the responder already claimed by the reader;
        // overlay itself does not compete for a selection handle or touch.
        isClickable = false
        isFocusable = false
        visibility = INVISIBLE
    }

    /** On success owns the frame. On failure caller still owns it. */
    fun begin(value: String, currentGeneration: String, bitmap: Bitmap, paperColor: Int, isForward: Boolean): Boolean {
        if (!main() || !isAttachedToWindow || value.isBlank() || currentGeneration.isBlank() ||
            bitmap.isRecycled || bitmap.width <= 0 || bitmap.height <= 0 || width <= 0 || height <= 0 ||
            token != null) return false
        token = value
        generation = currentGeneration
        outgoing = bitmap
        target = null
        paper = paperColor
        forward = isForward
        progress = 0f
        touchY = .5f
        visibility = VISIBLE
        invalidate()
        return true
    }

    /** Before this arrives, the outgoing frame stays static and obscures the
     * speculative native scroll. On failure host restores its old anchor. */
    fun setTarget(value: String, currentGeneration: String, bitmap: Bitmap): Boolean {
        val old = outgoing ?: return false
        if (!matches(value, currentGeneration) || target != null || bitmap.isRecycled ||
            old.width != bitmap.width || old.height != bitmap.height) return false
        target = bitmap
        invalidate()
        return true
    }

    fun setDrag(value: String, currentGeneration: String, fraction: Float, fingerVertical: Float): Boolean {
        if (!matches(value, currentGeneration) || target == null ||
            !fraction.isFinite() || !fingerVertical.isFinite() || animation != null) return false
        progress = fraction.coerceIn(0f, 1f)
        touchY = fingerVertical.coerceIn(0f, 1f)
        invalidate()
        return true
    }

    /** Finish visual interpolation only. The JS host decides actual commit and
     * reports progress only after native scroll/readback. Reduced motion jumps
     * directly to endpoint and still uses the same transaction. */
    fun settle(value: String, currentGeneration: String, complete: Boolean, reduceMotion: Boolean, ended: (Boolean) -> Unit): Boolean {
        if (!matches(value, currentGeneration) || target == null || animation != null) return false
        val to = if (complete) 1f else 0f
        if (reduceMotion || abs(to - progress) < .005f) {
            progress = to
            invalidate()
            ended(true)
            return true
        }
        val next = ValueAnimator.ofFloat(progress, to).apply {
            duration = (240 * abs(to - progress)).toLong().coerceAtLeast(90)
            interpolator = DecelerateInterpolator()
        }
        animation = next
        var canceled = false
        next.addUpdateListener {
            if (matches(value, currentGeneration) && animation === next) {
                progress = it.animatedValue as Float
                invalidate()
            }
        }
        next.addListener(object : AnimatorListenerAdapter() {
            override fun onAnimationCancel(animation: Animator) { canceled = true }
            override fun onAnimationEnd(animator: Animator) {
                if (animation !== next) { ended(false); return }
                animation = null
                val current = matches(value, currentGeneration) && !canceled
                if (current) {
                    progress = to
                    invalidate()
                }
                ended(current)
            }
        })
        next.start()
        return true
    }

    /** Host removes overlay after actual commit/restoration readback. */
    fun release(value: String, currentGeneration: String): Boolean {
        if (!matches(value, currentGeneration)) return false
        clear(invalidateHost = false)
        return true
    }

    private fun clear(invalidateHost: Boolean) {
        val old = token
        token = null
        generation = null
        val running = animation
        animation = null
        running?.cancel()
        outgoing?.let { if (!it.isRecycled) it.recycle() }
        target?.let { if (!it.isRecycled) it.recycle() }
        outgoing = null
        target = null
        progress = 0f
        visibility = INVISIBLE
        invalidate()
        if (invalidateHost && old != null) onInvalidated?.invoke(old)
    }

    override fun onDetachedFromWindow() {
        clear(invalidateHost = true)
        super.onDetachedFromWindow()
    }

    override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
        super.onSizeChanged(w, h, oldw, oldh)
        // Reflow invalidates pixel textures/geometry, never re-stretches stale
        // typography to another orientation.
        if (token != null && (w != oldw || h != oldh)) clear(invalidateHost = true)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val old = outgoing ?: return
        if (old.isRecycled || width <= 0 || height <= 0) return
        destination.set(0f, 0f, width.toFloat(), height.toFloat())
        canvas.drawColor(paper)
        val next = target
        if (progress <= 0f || next == null || next.isRecycled) {
            canvas.drawBitmap(old, null, destination, texture)
            return
        }
        canvas.drawBitmap(next, null, destination, texture)
        if (progress >= 1f) return
        val frame = PaperCurlMesh.frame(width.toFloat(), height.toFloat(), progress, touchY, forward) ?: return
        val c = frame.foldCenterX
        val r = frame.foldRadius
        // Cast shadow on the destination beneath the fold. It is clipped to
        // this viewport and moves with drag progress; no global dimmer.
        val shadowStart = if (forward) c else c - 2f * r
        val shadowEnd = if (forward) c + 2f * r else c
        val edge = Color.argb(100, 0, 0, 0)
        val transparent = Color.TRANSPARENT
        shade.shader = LinearGradient(shadowStart, 0f, shadowEnd, 0f,
            if (forward) edge else transparent, if (forward) transparent else edge, Shader.TileMode.CLAMP)
        val left = shadowStart.coerceIn(0f, width.toFloat())
        val right = shadowEnd.coerceIn(0f, width.toFloat())
        if (right > left) canvas.drawRect(left, 0f, right, height.toFloat(), shade)
        shade.shader = null
        // The actual outgoing page texture is mapped to the cylinder and
        // folding plane, not a rotated/translated placeholder rectangle.
        canvas.drawBitmapMesh(old, PaperCurlMesh.COLUMNS, PaperCurlMesh.ROWS, frame.vertices, 0, null, 0, texture)
        backPath.reset()
        val stride = PaperCurlMesh.COLUMNS + 1
        for (row in 0 until PaperCurlMesh.ROWS) for (column in 0 until PaperCurlMesh.COLUMNS) {
            if (!frame.backCells[row * PaperCurlMesh.COLUMNS + column]) continue
            val a = (row * stride + column) * 2
            val b = a + 2
            val d = a + stride * 2
            val e = d + 2
            val v = frame.vertices
            backPath.moveTo(v[a], v[a + 1])
            backPath.lineTo(v[b], v[b + 1])
            backPath.lineTo(v[e], v[e + 1])
            backPath.lineTo(v[d], v[d + 1])
            backPath.close()
        }
        // Face-away cells get blank paper, not mirrored fake text. The
        // crease shading is localized to the page itself.
        shade.color = paper
        canvas.drawPath(backPath, shade)
        shade.shader = LinearGradient(c - r, 0f, c + r, 0f,
            intArrayOf(Color.argb(7, 0, 0, 0), Color.argb(72, 0, 0, 0), Color.argb(8, 255, 255, 255)),
            floatArrayOf(0f, .52f, 1f), Shader.TileMode.CLAMP)
        canvas.drawPath(backPath, shade)
        shade.shader = null
    }
}
