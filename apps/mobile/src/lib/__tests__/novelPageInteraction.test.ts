import { describe, expect, it } from "vitest";
import { buildReaderPagePlan, type ReaderPagePlan } from "../novelPagination";
import {
  makeReaderPageTurn, normalizeNovelPageMode, NOVEL_PAGE_MODE_OPTIONS,
  readerPageSurface, readerPageSwipeDirection, readerPageTurnCanCommit,
  readerPageTurnConfirmed, shouldClaimReaderPageSwipe,
  type ReaderPageStateInput,
} from "../novelPageInteraction";

const key = { sourceKey: "book/a/chapter/1/rev/10", generation: "wide/17/33" };
const emptyBlockers = { selection: false, search: false, readAloud: false, overlay: false };
const planResult = buildReaderPagePlan({
  ...key, paragraphs: ["甲乙丙丁"],
  measuredParagraphs: [{
    ...key, paragraphIndex: 0, indent: "", displayText: "甲乙丙丁",
    lines: [
      { start: 0, end: 2, top: 10, bottom: 35, exactBoundaries: true },
      { start: 2, end: 4, top: 37, bottom: 62, exactBoundaries: true },
    ],
  }], decorations: [], viewport: { width: 360, height: 36 }, contentHeight: 63,
});
if (planResult.status !== "ready") throw new Error("bad fixture");
const plan: ReaderPagePlan = planResult;

function input(patch: Partial<ReaderPageStateInput> = {}): ReaderPageStateInput {
  return {
    mode: "slide", plan, anchor: plan.pages[0].anchor, observedTop: 0,
    activeSourceKey: key.sourceKey, activeGeneration: key.generation,
    blockers: emptyBlockers, reduceMotion: false, ...patch,
  };
}

const swipe = { dx: -80, dy: 10, touches: 1, elapsedMs: 100, vx: -0.7 };

describe("reader page modes and gestures", () => {
  it("preserves the four requested preferences with scrolling as the old/default setting", () => {
    expect(NOVEL_PAGE_MODE_OPTIONS.map(item => item.label)).toEqual(["滚动", "左右滑动", "无动画", "拟真翻页"]);
    for (const option of NOVEL_PAGE_MODE_OPTIONS) expect(normalizeNovelPageMode(option.value)).toBe(option.value);
    expect(normalizeNovelPageMode(undefined)).toBe("scroll");
    expect(normalizeNovelPageMode({ mode: "slide" })).toBe("scroll");
    expect(normalizeNovelPageMode("fake-curl")).toBe("scroll");
  });

  it("keeps the old scroll renderer even when a plan exists", () => {
    expect(readerPageSurface(input({ mode: "scroll" }))).toEqual({ status: "scroll" });
    expect(makeReaderPageTurn(readerPageSurface(input({ mode: "scroll" })), 1)).toBeNull();
  });

  it("supports actual slide, instant, reduced motion, and labels unavailable curl truthfully", () => {
    expect(readerPageSurface(input())).toMatchObject({ status: "paged", requestedMode: "slide", effectiveMode: "slide", curlUnavailable: false });
    expect(readerPageSurface(input({ mode: "instant" }))).toMatchObject({ status: "paged", effectiveMode: "instant" });
    expect(readerPageSurface(input({ reduceMotion: true }))).toMatchObject({ status: "paged", effectiveMode: "instant" });
    expect(readerPageSurface(input({ mode: "curl" }))).toMatchObject({ status: "paged", requestedMode: "curl", effectiveMode: "slide", curlUnavailable: true });
    expect(readerPageSurface(input({ mode: "curl", reduceMotion: true }))).toMatchObject({ status: "paged", effectiveMode: "instant", curlUnavailable: true });
    expect(readerPageSurface(input({ mode: "curl", curlAvailable: true }))).toMatchObject({ status: "paged", effectiveMode: "curl", curlUnavailable: false });
    expect(readerPageSurface(input({ mode: "curl", curlAvailable: true, reduceMotion: true }))).toMatchObject({ status: "paged", effectiveMode: "instant", curlUnavailable: false });
  });

  it("disables paging during selection, search, read-aloud and existing overlays", () => {
    for (const blocker of Object.keys(emptyBlockers) as Array<keyof typeof emptyBlockers>) {
      const state = readerPageSurface(input({ blockers: { ...emptyBlockers, [blocker]: true } }));
      expect(state).toEqual({ status: "pending", reason: "temporarily-suspended" });
      expect(makeReaderPageTurn(state, 1)).toBeNull();
    }
  });

  it("declines paging until real current source/layout and alignment are confirmed", () => {
    expect(readerPageSurface(input({ plan: null }))).toEqual({ status: "pending", reason: "measurement" });
    expect(readerPageSurface(input({ plan: { status: "scroll", reason: "inexact-lines" } }))).toEqual({ status: "pending", reason: "unavailable" });
    expect(readerPageSurface(input({ activeGeneration: "rotated" }))).toEqual({ status: "pending", reason: "measurement" });
    expect(readerPageSurface(input({ activeSourceKey: "other" }))).toEqual({ status: "pending", reason: "measurement" });
    expect(readerPageSurface(input({ anchor: null }))).toEqual({ status: "pending", reason: "alignment" });
    expect(readerPageSurface(input({ observedTop: 20 }))).toEqual({ status: "pending", reason: "alignment" });
    expect(readerPageSurface(input({ observedTop: null }))).toEqual({ status: "pending", reason: "alignment" });
  });

  it("restores by source anchor after reflow and only admits the observed destination", () => {
    const anchor = plan.pages[1].anchor;
    expect(readerPageSurface(input({ anchor, observedTop: 0 }))).toEqual({ status: "pending", reason: "alignment" });
    expect(readerPageSurface(input({ anchor, observedTop: plan.pages[1].top }))).toMatchObject({ status: "paged", pageIndex: 1 });
  });

  it("claims only early, deliberate single-finger horizontal gestures", () => {
    expect(shouldClaimReaderPageSwipe(swipe, false)).toBe(true);
    expect(shouldClaimReaderPageSwipe({ ...swipe, dx: 80 }, false)).toBe(true);
    expect(shouldClaimReaderPageSwipe({ ...swipe, dx: 5 }, false)).toBe(false);
    expect(shouldClaimReaderPageSwipe({ ...swipe, dy: 85 }, false)).toBe(false);
    expect(shouldClaimReaderPageSwipe({ ...swipe, elapsedMs: 480 }, false)).toBe(false);
    expect(shouldClaimReaderPageSwipe({ ...swipe, touches: 2 }, false)).toBe(false);
    expect(shouldClaimReaderPageSwipe(swipe, true)).toBe(false);
    expect(shouldClaimReaderPageSwipe({ ...swipe, dx: Infinity }, false)).toBe(false);
  });

  it("turns only for sufficient motion or same-direction fling; left means next", () => {
    expect(readerPageSwipeDirection({ ...swipe, touches: 0 }, 360, false)).toBe(1);
    expect(readerPageSwipeDirection({ ...swipe, dx: 80, vx: 0.7 }, 360, false)).toBe(-1);
    expect(readerPageSwipeDirection({ ...swipe, dx: -35, vx: -0.9 }, 360, false)).toBe(1);
    expect(readerPageSwipeDirection({ ...swipe, dx: -35, vx: 0.9 }, 360, false)).toBeNull();
    expect(readerPageSwipeDirection({ ...swipe, dx: -20, vx: 0 }, 360, false)).toBeNull();
    expect(readerPageSwipeDirection({ ...swipe, dy: 100 }, 360, false)).toBeNull();
    expect(readerPageSwipeDirection(swipe, 360, true)).toBeNull();
    expect(readerPageSwipeDirection(swipe, 0, false)).toBeNull();
  });

  it("freezes an exact adjacent source anchor and never navigates into another chapter", () => {
    const first = readerPageSurface(input());
    const second = readerPageSurface(input({ anchor: plan.pages[1].anchor, observedTop: plan.pages[1].top }));
    expect(makeReaderPageTurn(first, -1)).toBeNull();
    expect(makeReaderPageTurn(second, 1)).toBeNull();
    expect(makeReaderPageTurn(second, -1)).toMatchObject({ fromIndex: 1, toIndex: 0, toTop: 0 });
    expect(makeReaderPageTurn(first, 1)).toEqual({
      ...key, fromIndex: 0, fromTop: 0, toIndex: 1, toTop: 37,
      anchor: { sourceKey: key.sourceKey, kind: "text", paragraphIndex: 0, offset: 2 },
      direction: 1, requestedMode: "slide", effectiveMode: "slide",
    });
  });

  it("rejects stale async turns after source/mode/layout/position/selection changes", () => {
    const turn = makeReaderPageTurn(readerPageSurface(input()), 1)!;
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input()))).toBe(true);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ activeSourceKey: "new" })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ activeGeneration: "new" })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ mode: "instant" })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ mode: "curl" })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ reduceMotion: true })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ blockers: { ...emptyBlockers, selection: true } })))).toBe(false);
    expect(readerPageTurnCanCommit(turn, readerPageSurface(input({ anchor: plan.pages[1].anchor, observedTop: 37 })))).toBe(false);
  });

  it("requires actual source-scoped scroll readback for the target, not animation completion", () => {
    const turn = makeReaderPageTurn(readerPageSurface(input()), 1)!;
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: 37 })).toBe(true);
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: 37.5 })).toBe(true);
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: 0 })).toBe(false);
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: NaN })).toBe(false);
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: 37, generation: "rotated" })).toBe(false);
    expect(readerPageTurnConfirmed(turn, { ...key, observedTop: 37, sourceKey: "other" })).toBe(false);
  });
});
