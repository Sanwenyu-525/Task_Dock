package dev.taskdock.modules.noveltextlayout

import android.icu.text.BreakIterator
import android.os.Build
import android.os.Looper
import android.text.Layout
import android.view.View
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.RootView
import com.facebook.react.uimanager.UIManagerHelper
import com.facebook.react.views.text.ReactTextView
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

/** Read only the actual mounted RN Text layout. No storage, permissions, logging, network or selection mutation. */
class NovelTextLayoutModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("TaskDockNovelTextLayout")
    AsyncFunction("pointAsync") { tag: Int, expected: String, pageX: Double, pageY: Double ->
      runCatching { point(tag, expected, pageX, pageY) }.getOrNull()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("linesAsync") { tag: Int, expected: String, contentTag: Int ->
      runCatching { measuredLines(tag, expected, contentTag) }.getOrNull()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("scrollOffsetAsync") { tag: Int ->
      runCatching {
        val view = resolve(tag) as? android.widget.ScrollView ?: return@runCatching null
        val density = view.resources.displayMetrics.density
        if (!density.isFinite() || density <= 0f) return@runCatching null
        (view.scrollY/density).toDouble()
      }.getOrNull()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("boundsAsync") { tag: Int, contentTag: Int ->
      runCatching {
        val view = resolve(tag) ?: return@runCatching null
        relativeBounds(view, contentTag)
      }.getOrNull()
    }.runOnQueue(Queues.MAIN)
    AsyncFunction("caretAsync") { tag: Int, expected: String, offset: Int, affinityEnd: Boolean ->
      runCatching {
        val source = live(tag, expected) ?: return@runCatching null
        if (offset !in 0..expected.length || !boundary(expected, offset)) return@runCatching null
        geometry(source, offset, affinityEnd)
      }.getOrNull()
    }.runOnQueue(Queues.MAIN)
  }

  private data class Source(
    val view: ReactTextView, val layout: Layout, val density: Float,
    val rootX: Int, val rootY: Int, val contentX: Int, val contentY: Int
  )

  private fun live(tag: Int, expected: String): Source? {
    if (Looper.myLooper() != Looper.getMainLooper() || tag <= 0 || expected.isEmpty()) return null
    val context = appContext.reactContext as? ReactContext ?: return null
    val view = UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag) as? ReactTextView ?: return null
    if (!view.isAttachedToWindow || view.width <= 0 || view.height <= 0 || view.text.toString() != expected) return null
    val layout = view.layout ?: return null
    if (layout.text.toString() != expected || layout.lineCount <= 0) return null
    // RN TouchesHelper.pageX/Y are relative to the RootReactView, NOT the screen/status bar.
    var parent: android.view.ViewParent? = view.parent
    var root: View? = null
    while (parent != null) {
      if (parent is View && parent is RootView) { root = parent; break }
      parent = parent.parent
    }
    val actualRoot = root ?: return null
    val rootAt = IntArray(2); val viewAt = IntArray(2)
    actualRoot.getLocationOnScreen(rootAt); view.getLocationOnScreen(viewAt)
    val density = view.resources.displayMetrics.density
    if (!density.isFinite() || density <= 0f) return null
    return Source(view, layout, density, viewAt[0]-rootAt[0],viewAt[1]-rootAt[1],
      view.totalPaddingLeft-view.scrollX,view.totalPaddingTop-view.scrollY)
  }

  private fun resolve(tag: Int): View? {
    if (Looper.myLooper() != Looper.getMainLooper() || tag <= 0) return null
    val context = appContext.reactContext as? ReactContext ?: return null
    return UIManagerHelper.getUIManagerForReactTag(context, tag)?.resolveView(tag)
      ?.takeIf { it.isAttachedToWindow && it.width > 0 && it.height > 0 }
  }

  // All geometry belongs to the actual native ScrollView content, not its
  // scrolling viewport. Subtract screen coordinates while in one UI callback.
  private fun relativeBounds(view: View, contentTag: Int): Map<String, Double>? {
    val content = resolve(contentTag) ?: return null
    var parent = view.parent
    while (parent != null && parent !== content) parent = parent.parent
    if (parent !== content) return null
    val at = IntArray(2); val origin = IntArray(2)
    view.getLocationOnScreen(at); content.getLocationOnScreen(origin)
    val density = view.resources.displayMetrics.density
    if (!density.isFinite() || density <= 0f) return null
    val top = ((at[1] - origin[1])/density).toDouble()
    return mapOf("top" to top, "bottom" to (top+view.height/density), "width" to (view.width/density).toDouble())
  }

  private fun measuredLines(tag: Int, expected: String, contentTag: Int): Map<String, Any>? {
    val source = live(tag, expected) ?: return null
    val rect = relativeBounds(source.view, contentTag) ?: return null
    val textTop = rect["top"]!! + source.contentY/source.density
    val layout = source.layout
    val it = iterator(expected) ?: return null
    if (layout.lineCount > 12000) return null
    val lines = ArrayList<Map<String, Any>>(layout.lineCount)
    var previous = 0
    for (line in 0 until layout.lineCount) {
      val start = layout.getLineStart(line)
      val end = layout.getLineEnd(line)
      if (start != previous || end <= start || end > expected.length || !it.isBoundary(start) || !it.isBoundary(end)) return null
      val top = textTop + layout.getLineTop(line)/source.density
      val bottom = textTop + layout.getLineBottom(line)/source.density
      if (!top.isFinite() || !bottom.isFinite() || bottom <= top || top < -0.5 || bottom > rect["bottom"]!!+0.5) return null
      lines.add(mapOf("start" to start, "end" to end, "top" to top, "bottom" to bottom, "exactBoundaries" to true))
      previous = end
    }
    if (previous != expected.length) return null
    return mapOf("displayText" to expected, "width" to rect["width"]!!, "lines" to lines)
  }
  // Android ICU grapheme boundaries: never split a surrogate, combining sequence or emoji ZWJ cluster.
  private fun iterator(expected: String): BreakIterator? {
    if (Build.VERSION.SDK_INT < 24) return null
    return BreakIterator.getCharacterInstance(Locale.ROOT).also { it.setText(expected) }
  }
  private fun boundary(expected: String, offset: Int): Boolean =
    offset == 0 || offset == expected.length || iterator(expected)?.isBoundary(offset) == true
  private fun nearest(source: Source, expected: String, raw: Int, x: Float): Int? {
    val offset = raw.coerceIn(0, expected.length)
    if (boundary(expected, offset)) return offset
    val it = iterator(expected) ?: return null
    val left = it.preceding(offset).takeIf { it != BreakIterator.DONE } ?: 0
    val right = it.following(offset).takeIf { it != BreakIterator.DONE } ?: expected.length
    val x1 = source.layout.getPrimaryHorizontal(left)
    val x2 = source.layout.getPrimaryHorizontal(right)
    return if (abs(x-x1) <= abs(x-x2)) left else right
  }
  private fun point(tag: Int, expected: String, pageX: Double, pageY: Double): Map<String, Any>? {
    if (!pageX.isFinite() || !pageY.isFinite()) return null
    val source = live(tag, expected) ?: return null
    val x = (pageX*source.density-source.rootX-source.contentX).toFloat()
    val y = (pageY*source.density-source.rootY-source.contentY)
    val offset = when {
      y < 0 -> 0
      y >= source.layout.height -> expected.length
      else -> {
        val line=source.layout.getLineForVertical(y.roundToInt().coerceIn(0,(source.layout.height-1).coerceAtLeast(0)))
        val raw=source.layout.getOffsetForHorizontal(line,x)
        nearest(source,expected,raw,x) ?: return null
      }
    }
    return geometry(source,offset,false)
  }
  private fun geometry(source: Source, offset: Int, affinityEnd: Boolean): Map<String, Any>? {
    val layout=source.layout
    var line=layout.getLineForOffset(offset)
    var x=layout.getPrimaryHorizontal(offset)
    // At a soft wrap an end caret belongs to the preceding visual line, not the next line's start.
    if (affinityEnd && line>0 && offset==layout.getLineStart(line) && offset==layout.getLineEnd(line-1)) {
      line -= 1
      x=if(layout.getParagraphDirection(line)>0) layout.getLineRight(line) else layout.getLineLeft(line)
    }
    if(!x.isFinite())return null
    val density=source.density
    return mapOf("offset" to offset,
      "left" to ((source.contentX+x)/density).toDouble(),
      "top" to ((source.contentY+layout.getLineTop(line))/density).toDouble(),
      "height" to ((layout.getLineBottom(line)-layout.getLineTop(line))/density).toDouble(),
      "rootLeft" to (source.rootX/density).toDouble(),
      "rootTop" to (source.rootY/density).toDouble(),
      "width" to (source.view.width/density).toDouble(),
      "textHeight" to (source.view.height/density).toDouble())
  }
}
