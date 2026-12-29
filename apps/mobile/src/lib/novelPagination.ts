// Pure page plan from an exact native, fully measured reading layout. No character
// estimate, guessed line wraps, storage or drawing. All Y coordinates are in one
// layout generation, relative to the existing ScrollView content (DIP).
export interface ReaderLayoutKey {
  /** Immutable chapter/source version; different text/source must use a new key. */
  sourceKey: string;
  /** Changes for viewport, font, line height, decorations, or selection layout. */
  generation: string;
}

export interface MeasuredReaderLine {
  /** UTF-16 offsets in the displayed text (including explicit indent). */
  start: number;
  end: number;
  top: number;
  bottom: number;
  /** Native Layout + ICU verified both boundaries; approximation is not accepted. */
  exactBoundaries: boolean;
}

export interface MeasuredReaderParagraph extends ReaderLayoutKey {
  paragraphIndex: number;
  /** Echo of the actual mounted Text, not a separately reconstructed measurement. */
  displayText: string;
  indent: string;
  lines: readonly MeasuredReaderLine[];
}

/** Non-text blocks (heading, chapter ending, note/review bar). They are atomic;
 * if a block cannot fit a page, use scrolling rather than cut an interaction. */
export interface MeasuredReaderDecoration extends ReaderLayoutKey {
  id: string;
  /** Position between source paragraphs, 0 before first; n after last. */
  beforeParagraph: number;
  top: number;
  bottom: number;
}

export interface ReaderMeasuredLayout extends ReaderLayoutKey {
  paragraphs: readonly string[];
  measuredParagraphs: readonly MeasuredReaderParagraph[];
  decorations: readonly MeasuredReaderDecoration[];
  viewport: { width: number; height: number };
  contentHeight: number;
}

export type ReaderSourceAnchor =
  | { sourceKey: string; kind: "chapterStart" }
  | { sourceKey: string; kind: "chapterEnd" }
  | { sourceKey: string; kind: "text"; paragraphIndex: number; offset: number }
  | { sourceKey: string; kind: "decoration"; id: string; beforeParagraph: number };

export interface ReaderPageLine {
  kind: "line";
  paragraphIndex: number;
  /** Raw paragraph offsets, excluding the first-line display indent. */
  start: number;
  end: number;
  top: number;
  bottom: number;
}

export interface ReaderPageDecoration {
  kind: "decoration";
  id: string;
  beforeParagraph: number;
  top: number;
  bottom: number;
}

export type ReaderPageUnit = ReaderPageLine | ReaderPageDecoration;

export interface ReaderPage {
  /** Exact ScrollView coordinates. Renderer clips the remainder of the viewport. */
  top: number;
  bottom: number;
  visibleHeight: number;
  blankHeight: number;
  anchor: ReaderSourceAnchor;
  units: readonly ReaderPageUnit[];
}

export interface ReaderPagePlan extends ReaderLayoutKey {
  status: "ready";
  viewport: { width: number; height: number };
  /** Additional end padding is needed so native scroll can align the final page. */
  tailPadding: number;
  pages: readonly ReaderPage[];
  paragraphLengths: readonly number[];
}

export type ReaderPaginationFailure =
  | "invalid-layout"
  | "incomplete-measurement"
  | "stale-measurement"
  | "source-mismatch"
  | "inexact-lines"
  | "overlapping-geometry"
  | "oversized-block"
  | "empty-layout";

export type ReaderPaginationResult =
  | ReaderPagePlan
  | { status: "scroll"; reason: ReaderPaginationFailure };

function scroll(reason: ReaderPaginationFailure): ReaderPaginationResult {
  return { status: "scroll", reason };
}

function isFinitePositive(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function sameLayout(key: ReaderLayoutKey, value: ReaderLayoutKey): boolean {
  return key.sourceKey === value.sourceKey && key.generation === value.generation;
}

function withinContent(top: number, bottom: number, total: number): boolean {
  return Number.isFinite(top) && Number.isFinite(bottom) && top >= 0 && bottom > top && bottom <= total;
}

/** A native ICU boundary certificate is required; also reject a malformed UTF-16
 * boundary independently (e.g. a stale/malformed bridge response). */
function scalarBoundary(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const left = text.charCodeAt(offset - 1);
  const right = text.charCodeAt(offset);
  return !(left >= 0xd800 && left <= 0xdbff && right >= 0xdc00 && right <= 0xdfff);
}

function anchorForUnit(sourceKey: string, unit: ReaderPageUnit): ReaderSourceAnchor {
  if (unit.kind === "line") {
    return { sourceKey, kind: "text", paragraphIndex: unit.paragraphIndex, offset: unit.start };
  }
  return { sourceKey, kind: "decoration", id: unit.id, beforeParagraph: unit.beforeParagraph };
}

export function buildReaderPagePlan(input: ReaderMeasuredLayout): ReaderPaginationResult {
  const { sourceKey, generation, paragraphs, measuredParagraphs, decorations, viewport, contentHeight } = input;
  if (!sourceKey || !generation || !isFinitePositive(viewport.width) ||
      !isFinitePositive(viewport.height) || !isFinitePositive(contentHeight)) {
    return scroll("invalid-layout");
  }
  if (measuredParagraphs.length !== paragraphs.length) return scroll("incomplete-measurement");

  const byIndex = new Map<number, MeasuredReaderParagraph>();
  for (const measured of measuredParagraphs) {
    if (!sameLayout(input, measured)) return scroll("stale-measurement");
    if (!Number.isSafeInteger(measured.paragraphIndex) || measured.paragraphIndex < 0 ||
        measured.paragraphIndex >= paragraphs.length || byIndex.has(measured.paragraphIndex)) {
      return scroll("incomplete-measurement");
    }
    byIndex.set(measured.paragraphIndex, measured);
  }
  const decorationsByIndex = new Map<number, MeasuredReaderDecoration[]>();
  const decorationIds = new Set<string>();
  for (const decoration of decorations) {
    if (!sameLayout(input, decoration)) return scroll("stale-measurement");
    if (!decoration.id || decorationIds.has(decoration.id) ||
        !Number.isSafeInteger(decoration.beforeParagraph) ||
        decoration.beforeParagraph < 0 || decoration.beforeParagraph > paragraphs.length ||
        !withinContent(decoration.top, decoration.bottom, contentHeight)) {
      return scroll("invalid-layout");
    }
    decorationIds.add(decoration.id);
    const list = decorationsByIndex.get(decoration.beforeParagraph) ?? [];
    list.push(decoration);
    decorationsByIndex.set(decoration.beforeParagraph, list);
  }

  // Explicit source order, never sort text by estimated vertical/character size.
  const units: ReaderPageUnit[] = [];
  for (let index = 0; index <= paragraphs.length; index++) {
    for (const decoration of (decorationsByIndex.get(index) ?? []).sort((a, b) => a.top - b.top)) {
      units.push({ kind: "decoration", id: decoration.id, beforeParagraph: index,
        top: decoration.top, bottom: decoration.bottom });
    }
    if (index === paragraphs.length) break;
    const raw = paragraphs[index];
    const measured = byIndex.get(index);
    if (!measured || !measured.lines.length) return scroll("incomplete-measurement");
    if (!raw.length || measured.displayText !== measured.indent + raw) return scroll("source-mismatch");

    let expectedStart = 0;
    for (const line of measured.lines) {
      if (!line.exactBoundaries || !Number.isSafeInteger(line.start) ||
          !Number.isSafeInteger(line.end) || line.start !== expectedStart ||
          line.end <= line.start || line.end > measured.displayText.length ||
          !scalarBoundary(measured.displayText, line.start) ||
          !scalarBoundary(measured.displayText, line.end) ||
          !withinContent(line.top, line.bottom, contentHeight)) {
        return scroll("inexact-lines");
      }
      // The indent is a visual prefix. It cannot shift raw annotation or TTS indices.
      const start = Math.max(0, line.start - measured.indent.length);
      const end = Math.max(0, line.end - measured.indent.length);
      if (!scalarBoundary(raw, start) || !scalarBoundary(raw, end)) return scroll("inexact-lines");
      units.push({ kind: "line", paragraphIndex: index, start, end, top: line.top, bottom: line.bottom });
      expectedStart = line.end;
    }
    if (expectedStart !== measured.displayText.length) return scroll("inexact-lines");
  }
  if (units.length === 0) return scroll("empty-layout");

  let priorBottom = 0;
  for (const unit of units) {
    if (unit.top < priorBottom) return scroll("overlapping-geometry");
    if (unit.bottom - unit.top > viewport.height) return scroll("oversized-block");
    priorBottom = unit.bottom;
  }

  const pages: ReaderPage[] = [];
  let pageTop = 0;
  let current: ReaderPageUnit[] = [];
  function finishPage() {
    const first = current[0];
    const last = current[current.length - 1];
    if (!first || !last) return;
    const visibleHeight = last.bottom - pageTop;
    pages.push({
      top: pageTop, bottom: last.bottom, visibleHeight,
      blankHeight: viewport.height - visibleHeight,
      anchor: pages.length ? anchorForUnit(sourceKey, first) : { sourceKey, kind: "chapterStart" },
      units: current,
    });
    current = [];
  }
  for (const unit of units) {
    if (unit.bottom > pageTop + viewport.height) {
      finishPage();
      // Skip decorative whitespace, not source content. Each measured unit is
      // assigned exactly once. A pathological top inset cannot yield a blank page.
      pageTop = unit.top;
    }
    current.push(unit);
  }
  finishPage();
  const lastPage = pages[pages.length - 1];
  return {
    status: "ready", sourceKey, generation, viewport: { ...viewport },
    tailPadding: Math.max(0, lastPage.top + viewport.height - contentHeight),
    pages, paragraphLengths: paragraphs.map(text => text.length),
  };
}

/** Locate an immutable source anchor after a width/font/height reflow. A removed
 * decoration falls back to the adjacent source boundary; another source never
 * inherits this anchor. Character offsets at a wrap belong to the next line. */
export function pageForReaderAnchor(plan: ReaderPagePlan, anchor: ReaderSourceAnchor): number | null {
  if (anchor.sourceKey !== plan.sourceKey) return null;
  if (anchor.kind === "chapterStart") return 0;
  if (anchor.kind === "chapterEnd") return plan.pages.length - 1;
  let paragraphIndex: number;
  let offset: number;
  if (anchor.kind === "decoration") {
    if (!Number.isSafeInteger(anchor.beforeParagraph) || anchor.beforeParagraph < 0 ||
        anchor.beforeParagraph > plan.paragraphLengths.length) return null;
    const exact = plan.pages.findIndex(page => page.units.some(unit =>
      unit.kind === "decoration" && unit.id === anchor.id && unit.beforeParagraph === anchor.beforeParagraph));
    if (exact >= 0) return exact;
    if (anchor.beforeParagraph === plan.paragraphLengths.length) return plan.pages.length - 1;
    paragraphIndex = anchor.beforeParagraph;
    offset = 0;
  } else {
    paragraphIndex = anchor.paragraphIndex;
    offset = anchor.offset;
  }
  const rawLength = plan.paragraphLengths[paragraphIndex];
  if (!Number.isSafeInteger(paragraphIndex) || rawLength === undefined ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > rawLength) return null;
  let finalPage: number | null = null;
  for (let i = 0; i < plan.pages.length; i++) {
    for (const unit of plan.pages[i].units) {
      if (unit.kind !== "line" || unit.paragraphIndex !== paragraphIndex) continue;
      if (offset >= unit.start && offset < unit.end) return i;
      if (unit.end === rawLength) finalPage = i;
    }
  }
  return offset === rawLength ? finalPage : null;
}

/** From real ScrollView offset: recover the visible source line, not page index
 * or a guessed character count. Between blocks prefer the next measured unit. */
export function readerAnchorAtScrollY(plan: ReaderPagePlan, y: number): ReaderSourceAnchor | null {
  if (!Number.isFinite(y)) return null;
  if (y <= 0) return { sourceKey: plan.sourceKey, kind: "chapterStart" };
  for (const page of plan.pages) {
    for (const unit of page.units) {
      if (unit.bottom > y) return anchorForUnit(plan.sourceKey, unit);
    }
  }
  return { sourceKey: plan.sourceKey, kind: "chapterEnd" };
}

/** One committed page at a time; no auto chapter switch or out-of-range index. */
export function adjacentReaderPage(plan: ReaderPagePlan, current: number, direction: -1 | 1): number | null {
  if (!Number.isSafeInteger(current) || current < 0 || current >= plan.pages.length ||
      (direction !== -1 && direction !== 1)) return null;
  const next = current + direction;
  return next >= 0 && next < plan.pages.length ? next : null;
}
