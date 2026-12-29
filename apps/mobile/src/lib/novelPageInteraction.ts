// Reader page interaction contracts, independent of RN, persistence and I/O.
// Only a fully measured, currently aligned page may be turned.
import { adjacentReaderPage, pageForReaderAnchor, type ReaderPagePlan, type ReaderPaginationResult, type ReaderSourceAnchor } from "./novelPagination";

export type NovelPageMode = "scroll" | "slide" | "instant" | "curl";

export const NOVEL_PAGE_MODE_OPTIONS: readonly { value: NovelPageMode; label: string }[] = [
  { value: "scroll", label: "滚动" },
  { value: "slide", label: "左右滑动" },
  { value: "instant", label: "无动画" },
  { value: "curl", label: "拟真翻页" },
];

export function normalizeNovelPageMode(raw: unknown): NovelPageMode {
  return NOVEL_PAGE_MODE_OPTIONS.find(option => option.value === raw)?.value ?? "scroll";
}

export interface PageInteractionBlockers {
  selection: boolean;
  search: boolean;
  readAloud: boolean;
  overlay: boolean;
}

export type ReaderPageSurface =
  | { status: "scroll" }
  | { status: "pending"; reason: "measurement" | "alignment" | "temporarily-suspended" | "unavailable" }
  | {
      status: "paged";
      plan: ReaderPagePlan;
      pageIndex: number;
      requestedMode: Exclude<NovelPageMode, "scroll">;
      effectiveMode: "slide" | "instant" | "curl";
      /** Requested curl cannot be mislabeled as a real paper animation. */
      curlUnavailable: boolean;
    };

export interface ReaderPageStateInput {
  mode: NovelPageMode;
  plan: ReaderPaginationResult | null;
  /** Exact current source position, not a page number; host owns commit/readback. */
  anchor: ReaderSourceAnchor | null;
  observedTop: number | null;
  activeSourceKey: string;
  activeGeneration: string;
  blockers: PageInteractionBlockers;
  reduceMotion: boolean;
  /** True only when the actual native paper renderer AND host staging are available. */
  curlAvailable?: boolean;
}

export function pageInteractionBlocked(blockers: PageInteractionBlockers): boolean {
  return blockers.selection || blockers.search || blockers.readAloud || blockers.overlay;
}

/** Keep the existing native reader alive and scrolling during a suspended mode;
 * no clip, gesture or progress write while a source/layout is unresolved. */
export function readerPageSurface(input: ReaderPageStateInput): ReaderPageSurface {
  if (input.mode === "scroll") return { status: "scroll" };
  if (pageInteractionBlocked(input.blockers)) return { status: "pending", reason: "temporarily-suspended" };
  const plan = input.plan;
  if (!plan || plan.status !== "ready") {
    return { status: "pending", reason: plan ? "unavailable" : "measurement" };
  }
  if (plan.sourceKey !== input.activeSourceKey || plan.generation !== input.activeGeneration) {
    return { status: "pending", reason: "measurement" };
  }
  const pageIndex = input.anchor ? pageForReaderAnchor(plan, input.anchor) : null;
  if (pageIndex === null || input.observedTop === null || !Number.isFinite(input.observedTop) ||
      Math.abs(input.observedTop - plan.pages[pageIndex].top) > 1) {
    return { status: "pending", reason: "alignment" };
  }
  return {
    status: "paged", plan, pageIndex, requestedMode: input.mode,
    effectiveMode: input.reduceMotion || input.mode === "instant" ? "instant" :
      input.mode === "curl" && input.curlAvailable === true ? "curl" : "slide",
    curlUnavailable: input.mode === "curl" && input.curlAvailable !== true,
  };
}

export interface PageSwipeSample {
  dx: number;
  dy: number;
  elapsedMs: number;
  touches: number;
  vx?: number;
}

/** Do not intercept a long-press or a vertical gesture; textbox/selection
 * ownership is determined by the host blockers before each claim/release. */
export function shouldClaimReaderPageSwipe(sample: PageSwipeSample, blocked: boolean): boolean {
  return !blocked && sample.touches === 1 && Number.isFinite(sample.dx) &&
    Number.isFinite(sample.dy) && Number.isFinite(sample.elapsedMs) &&
    sample.elapsedMs >= 0 && sample.elapsedMs < 300 &&
    Math.abs(sample.dx) >= 18 && Math.abs(sample.dx) > Math.abs(sample.dy) * 1.4;
}

export function readerPageSwipeDirection(
  sample: PageSwipeSample,
  width: number,
  blocked: boolean,
): -1 | 1 | null {
  if (blocked || !Number.isFinite(width) || width <= 0 ||
      !Number.isFinite(sample.dx) || !Number.isFinite(sample.dy) ||
      !Number.isFinite(sample.elapsedMs) || sample.elapsedMs < 0 ||
      Math.abs(sample.dx) < 18 || Math.abs(sample.dx) <= Math.abs(sample.dy) * 1.4) return null;
  // Release typically reports zero touches; two-finger gestures remain excluded.
  if (sample.touches < 0 || sample.touches > 1) return null;
  const distance = Math.max(42, Math.min(120, width * 0.20));
  const fast = Number.isFinite(sample.vx) && Math.abs(sample.dx) >= 32 &&
    Math.abs(sample.vx ?? 0) >= 0.55 && Math.sign(sample.vx ?? 0) === Math.sign(sample.dx);
  return Math.abs(sample.dx) >= distance || fast ? (sample.dx < 0 ? 1 : -1) : null;
}

/** Frozen request: actual source/generation/from/to must be rechecked before
 * the host scrolls and after readback. Never auto-advance to another chapter. */
export interface ReaderPageTurn {
  sourceKey: string;
  generation: string;
  fromIndex: number;
  fromTop: number;
  toIndex: number;
  toTop: number;
  anchor: ReaderSourceAnchor;
  direction: -1 | 1;
  requestedMode: Exclude<NovelPageMode, "scroll">;
  effectiveMode: "slide" | "instant" | "curl";
}

export function makeReaderPageTurn(surface: ReaderPageSurface, direction: -1 | 1): ReaderPageTurn | null {
  if (surface.status !== "paged") return null;
  const { plan, pageIndex } = surface;
  const toIndex = adjacentReaderPage(plan, pageIndex, direction);
  if (toIndex === null) return null;
  return {
    sourceKey: plan.sourceKey, generation: plan.generation,
    fromIndex: pageIndex, fromTop: plan.pages[pageIndex].top,
    toIndex, toTop: plan.pages[toIndex].top,
    anchor: plan.pages[toIndex].anchor, direction, requestedMode: surface.requestedMode, effectiveMode: surface.effectiveMode,
  };
}

/** Called immediately before side effects. A new mode, source or layout, an
 * active selection/search/reader overlay, or a position changed externally
 * invalidates the original turn instead of applying it to a new paragraph. */
export function readerPageTurnCanCommit(turn: ReaderPageTurn, current: ReaderPageSurface): boolean {
  return current.status === "paged" && current.plan.sourceKey === turn.sourceKey &&
    current.plan.generation === turn.generation && current.pageIndex === turn.fromIndex &&
    current.requestedMode === turn.requestedMode && current.effectiveMode === turn.effectiveMode &&
    current.plan.pages[turn.fromIndex]?.top === turn.fromTop &&
    current.plan.pages[turn.toIndex]?.top === turn.toTop;
}

/** Actual host scroll/content-layout readback, not an animation callback alone. */
export function readerPageTurnConfirmed(turn: ReaderPageTurn, actual: {
  sourceKey: string; generation: string; observedTop: number;
}): boolean {
  return turn.sourceKey === actual.sourceKey && turn.generation === actual.generation &&
    Number.isFinite(actual.observedTop) && Math.abs(actual.observedTop - turn.toTop) <= 1;
}
