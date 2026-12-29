package dev.taskdock.modules.novelpagecurl

import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.View
import com.facebook.react.views.scroll.ReactScrollView
import java.io.Closeable
import java.lang.ref.WeakReference
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.sqrt

/** Deliberately local: View.draw on the app's one verified reader ScrollView.
 * No screenshots/MediaProjection, no other activity or storage/network. */
internal class PageCurlCaptureSession(
    private val token: String,
    private val sourceGeneration: String,
    reader: ReactScrollView,
    root: View,
) : Closeable {
    companion object {
        private const val PIXELS_PER_PAGE = 1_800_000.0
    }
    private val reader = WeakReference(reader)
    private val root = WeakReference(root)
    private val initialWidth = reader.width
    private val initialHeight = reader.height
    private var outgoing: Bitmap? = null
    private var target: Bitmap? = null
    private var takenOutgoing = false
    private var consumed = false

    private fun main() = Looper.myLooper() == Looper.getMainLooper()

    private fun resolve(requestToken: String, generation: String): ReactScrollView? {
        if (!main() || consumed || token != requestToken || sourceGeneration != generation) return null
        val view = reader.get() ?: return null
        val actualRoot = root.get() ?: return null
        if (!view.isAttachedToWindow || !view.isShown || view.windowVisibility != View.VISIBLE || !actualRoot.isAttachedToWindow ||
            view.windowToken != actualRoot.windowToken || view.width != initialWidth ||
            view.height != initialHeight || initialWidth <= 0 || initialHeight <= 0) return null
        var ancestor = view.parent
        while (ancestor != null && ancestor !== actualRoot) ancestor = ancestor.parent
        return if (ancestor === actualRoot) view else null
    }

    private fun capture(
        requestToken: String,
        generation: String,
        expectedScrollDip: Double,
        visibleHeightDip: Double,
        paper: Int,
    ): Bitmap? {
        val view = resolve(requestToken, generation) ?: return null
        val density = view.resources.displayMetrics.density.toDouble()
        if (!density.isFinite() || density <= 0 || !expectedScrollDip.isFinite() ||
            expectedScrollDip < 0 || !visibleHeightDip.isFinite() || visibleHeightDip <= 0 ||
            visibleHeightDip * density > view.height + density ||
            abs(view.scrollY / density - expectedScrollDip) > 1.0) return null
        val scale = sqrt(PIXELS_PER_PAGE / (view.width.toDouble() * view.height)).coerceAtMost(1.0)
        val w = floor(view.width * scale).toInt().coerceAtLeast(1)
        val h = floor(view.height * scale).toInt().coerceAtLeast(1)
        var bitmap: Bitmap? = null
        return try {
            val allocated = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            bitmap = allocated
            val canvas = Canvas(allocated)
            canvas.drawColor(paper)
            canvas.save()
            canvas.scale(w.toFloat() / view.width, h.toFloat() / view.height)
            canvas.clipRect(0f, 0f, view.width.toFloat(), (visibleHeightDip * density).toFloat())
            // Clip in viewport coordinates first. Like AndroidX drawToBitmap,
            // direct View.draw needs the real native scroll translation; otherwise
            // the snapshot can show the content origin instead of the current page.
            canvas.translate(-view.scrollX.toFloat(), -view.scrollY.toFloat())
            // Capture the actual mounted Reader under the overlay. The overlay
            // is a sibling, not inside this ScrollView; no chrome or other apps.
            view.draw(canvas)
            canvas.restore()
            allocated
        } catch (_: OutOfMemoryError) {
            bitmap?.recycle()
            null
        } catch (_: RuntimeException) {
            bitmap?.recycle()
            null
        }
    }

    fun captureOutgoing(requestToken: String, generation: String, expectedY: Double, visible: Double, paper: Int): Boolean {
        if (takenOutgoing || outgoing != null || target != null) return false
        outgoing = capture(requestToken, generation, expectedY, visible, paper)
        return outgoing != null
    }

    fun captureTarget(requestToken: String, generation: String, expectedY: Double, visible: Double, paper: Int): Boolean {
        if (!takenOutgoing || target != null) return false
        target = capture(requestToken, generation, expectedY, visible, paper)
        return target != null
    }

    /** Transfer the outgoing buffer first to a sibling overlay that hides
     * speculative reader scroll until the exact target is captured. */
    fun takeOutgoing(requestToken: String, generation: String): Bitmap? {
        if (resolve(requestToken, generation) == null || takenOutgoing) return null
        val frame = outgoing ?: return null
        outgoing = null
        takenOutgoing = true
        return frame
    }

    /** The overlay now owns both buffers. Session owns no retained screenshot. */
    fun takeTarget(requestToken: String, generation: String): Bitmap? {
        if (resolve(requestToken, generation) == null || !takenOutgoing) return null
        val frame = target ?: return null
        target = null
        consumed = true
        return frame
    }

    override fun close() {
        // All module callbacks and view teardown execute on the main queue.
        outgoing?.recycle()
        target?.recycle()
        outgoing = null
        target = null
        consumed = true
    }
}

