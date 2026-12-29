package dev.taskdock.modules.novelpagecurl

import android.graphics.Bitmap
import android.os.Handler
import android.os.Looper
import android.view.View
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.RootView
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.views.scroll.ReactScrollView
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.lang.ref.WeakReference
import kotlin.math.abs

/** Only a local reader view and its same-root, same-sized sibling overlay.
 * All capture and mutation occurs on MAIN; no permissions, screen captures,
 * disk/cache files, user-data storage or network interfaces. */
class NovelPageCurlModule : Module() {
    private data class Active(
        val token: String,
        val generation: String,
        val session: PageCurlCaptureSession,
        val overlay: WeakReference<PaperCurlView>,
        val reader: WeakReference<ReactScrollView>,
    )
    private var active: Active? = null

    override fun definition() = ModuleDefinition {
        Name("TaskDockNovelPageCurl")
        Events("onInvalidated")
        View(PaperCurlView::class) {}
        AsyncFunction("prepareOutgoingAsync") { token: String, generation: String, readerTag: Int, overlayTag: Int,
                y: Double, visibleHeight: Double, paper: Int, forward: Boolean ->
            runCatching { begin(token, generation, readerTag, overlayTag, y, visibleHeight, paper, forward) }.getOrDefault(false)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("prepareTargetAsync") { token: String, generation: String, y: Double, visibleHeight: Double, paper: Int ->
            runCatching { prepare(token, generation, y, visibleHeight, paper) }.getOrDefault(false)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("dragAsync") { token: String, generation: String, progress: Double, fingerY: Double ->
            runCatching {
                current(token, generation)?.overlay?.get()?.setDrag(token, generation, progress.toFloat(), fingerY.toFloat()) == true
            }.getOrDefault(false)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("settleAsync") { token: String, generation: String, complete: Boolean, reduceMotion: Boolean, promise: Promise ->
            val accepted = runCatching {
                current(token, generation)?.overlay?.get()?.settle(token, generation, complete, reduceMotion) { finished ->
                    promise.resolve(finished)
                } == true
            }.getOrDefault(false)
            if (!accepted) promise.resolve(false)
        }.runOnQueue(Queues.MAIN)
        AsyncFunction("releaseAsync") { token: String, generation: String ->
            val value = active
            if (value == null) true
            else if (value.token != token || value.generation != generation) false
            else { clear(value, false); true }
        }.runOnQueue(Queues.MAIN)
        OnDestroy {
            val cleanup = { active?.let { clear(it, false) }; Unit }
            if (Looper.myLooper() == Looper.getMainLooper()) cleanup()
            else Handler(Looper.getMainLooper()).post { cleanup() }
        }
    }

    private fun resolve(tag: Int): View? {
        if (Looper.myLooper() != Looper.getMainLooper() || tag <= 0) return null
        val context = appContext.reactContext as? ReactContext ?: return null
        return UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag)
    }

    private fun root(view: View): View? {
        var parent = view.parent
        while (parent != null) {
            if (parent is View && parent is RootView) return parent
            parent = parent.parent
        }
        return null
    }

    private fun sameViewport(reader: ReactScrollView, overlay: PaperCurlView): Boolean {
        if (!reader.isAttachedToWindow || !overlay.isAttachedToWindow || !reader.isShown ||
            reader.windowToken != overlay.windowToken || reader.width <= 0 || reader.height <= 0 ||
            reader.width != overlay.width || reader.height != overlay.height ||
            root(reader) == null || root(reader) !== root(overlay) || overlay === reader.parent) return false
        val a = IntArray(2)
        val b = IntArray(2)
        reader.getLocationOnScreen(a)
        overlay.getLocationOnScreen(b)
        return abs(a[0] - b[0]) <= 1 && abs(a[1] - b[1]) <= 1
    }

    private fun current(token: String, generation: String): Active? {
        val value = active ?: return null
        if (value.token != token || value.generation != generation) return null
        val reader = value.reader.get()
        val overlay = value.overlay.get()
        if (reader == null || overlay == null || !sameViewport(reader, overlay)) {
            clear(value, true)
            return null
        }
        return value
    }

    private fun validIdentity(token: String, generation: String): Boolean =
        token.length in 1..128 && generation.length in 1..1024

    private fun begin(token: String, generation: String, readerTag: Int, overlayTag: Int,
                      y: Double, visible: Double, paper: Int, forward: Boolean): Boolean {
        if (!validIdentity(token, generation) || active != null) return false
        val reader = resolve(readerTag) as? ReactScrollView ?: return false
        val overlay = resolve(overlayTag) as? PaperCurlView ?: return false
        val actualRoot = root(reader) ?: return false
        if (!sameViewport(reader, overlay)) return false
        val session = PageCurlCaptureSession(token, generation, reader, actualRoot)
        var frame: Bitmap? = null
        var transferred = false
        try {
            if (!session.captureOutgoing(token, generation, y, visible, paper)) return false
            val bitmap = session.takeOutgoing(token, generation) ?: return false
            frame = bitmap
            if (!overlay.begin(token, generation, bitmap, paper, forward)) return false
            transferred = true
            val value = Active(token, generation, session, WeakReference(overlay), WeakReference(reader))
            active = value
            overlay.onInvalidated = { invalidToken ->
                if (active === value && invalidToken == value.token) clear(value, true)
            }
            return true
        } finally {
            if (!transferred) {
                frame?.recycle()
                session.close()
            }
        }
    }

    private fun prepare(token: String, generation: String, y: Double, visible: Double, paper: Int): Boolean {
        val value = current(token, generation) ?: return false
        if (!value.session.captureTarget(token, generation, y, visible, paper)) return false
        val bitmap = value.session.takeTarget(token, generation) ?: return false
        val accepted = value.overlay.get()?.setTarget(token, generation, bitmap) == true
        if (!accepted) bitmap.recycle()
        return accepted
    }

    private fun clear(value: Active, notify: Boolean) {
        if (active !== value) return
        active = null
        value.overlay.get()?.let { overlay ->
            overlay.onInvalidated = null
            overlay.release(value.token, value.generation)
        }
        value.session.close()
        if (notify) runCatching { sendEvent("onInvalidated", mapOf("token" to value.token, "generation" to value.generation)) }
    }
}
