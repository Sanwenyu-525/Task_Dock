import { describe, expect, it } from "vitest";

import {
  adjacentReaderPage,
  buildReaderPagePlan,
  pageForReaderAnchor,
  readerAnchorAtScrollY,
  type MeasuredReaderLine,
  type MeasuredReaderParagraph,
  type ReaderMeasuredLayout,
  type ReaderPagePlan,
  type ReaderSourceAnchor,
} from "../novelPagination";

const key = { sourceKey: "book-3/chapter-7/content-v1", generation: "layout-1" };

function line(start: number, end: number, top: number, bottom: number): MeasuredReaderLine {
  return { start, end, top, bottom, exactBoundaries: true };
}

function paragraph(paragraphIndex: number, raw: string, lines: MeasuredReaderLine[], indent = "　　"): MeasuredReaderParagraph {
  return { ...key, paragraphIndex, displayText: indent + raw, indent, lines };
}

function fixture(): ReaderMeasuredLayout {
  return {
    ...key,
    // Deliberately unequal UTF-16 lengths per measured visual line. The emoji
    // cluster has five code units and must remain whole.
    paragraphs: ["甲乙👩‍💻丁戊己庚", "结尾段落"],
    measuredParagraphs: [
      paragraph(0, "甲乙👩‍💻丁戊己庚", [
        line(0, 4, 34, 56),
        line(4, 10, 57, 79),
        line(10, 13, 80, 102),
      ]),
      paragraph(1, "结尾段落", [line(0, 3, 126, 148), line(3, 6, 149, 171)]),
    ],
    decorations: [
      { ...key, id: "header", beforeParagraph: 0, top: 4, bottom: 30 },
      { ...key, id: "note-0", beforeParagraph: 1, top: 105, bottom: 123 },
      { ...key, id: "end", beforeParagraph: 2, top: 174, bottom: 194 },
    ],
    viewport: { width: 360, height: 88 },
    contentHeight: 200,
  };
}

function ready(input = fixture()): ReaderPagePlan {
  const result = buildReaderPagePlan(input);
  expect(result.status).toBe("ready");
  if (result.status !== "ready") throw new Error(result.reason);
  return result;
}

function sourceText(plan: ReaderPagePlan, input: ReaderMeasuredLayout): string[] {
  const output = input.paragraphs.map(() => "");
  for (const page of plan.pages) for (const unit of page.units) {
    if (unit.kind === "line") output[unit.paragraphIndex] += input.paragraphs[unit.paragraphIndex].slice(unit.start, unit.end);
  }
  return output;
}

describe("exact reader pagination", () => {
  it("packs complete measured lines and atomic blocks; raw text appears exactly once without indent", () => {
    const input = fixture();
    const plan = ready(input);
    expect(plan.pages.map(page => [page.top, page.bottom, page.visibleHeight, page.blankHeight])).toEqual([
      [0, 79, 79, 9], [80, 148, 68, 20], [149, 194, 45, 43],
    ]);
    expect(sourceText(plan, input)).toEqual(input.paragraphs);
    expect(plan.pages.flatMap(page => page.units.filter(unit => unit.kind === "decoration").map(unit => unit.id))).toEqual(["header", "note-0", "end"]);
    expect(plan.pages.map(page => page.anchor)).toEqual([
      { sourceKey: key.sourceKey, kind: "chapterStart" },
      { sourceKey: key.sourceKey, kind: "text", paragraphIndex: 0, offset: 8 },
      { sourceKey: key.sourceKey, kind: "text", paragraphIndex: 1, offset: 1 },
    ]);
    expect(plan.tailPadding).toBe(37);
  });

  it("maps exact source positions across different layout generations rather than persisting page index", () => {
    const first = ready();
    const input = fixture();
    const generation = "layout-rotated";
    const reflowed = ready({
      ...input, generation, viewport: { width: 600, height: 72 },
      measuredParagraphs: input.measuredParagraphs.map(item => ({ ...item, generation })),
      decorations: input.decorations.map(item => ({ ...item, generation })),
    });
    const anchor = first.pages[1].anchor;
    expect(pageForReaderAnchor(first, anchor)).toBe(1);
    expect(pageForReaderAnchor(reflowed, anchor)).toBe(1);
    // A narrower available height changes this paragraph's last line to a new
    // page; the same raw text offset still resolves to that line.
    const compact = ready({
      ...input, generation, viewport: { width: 320, height: 45 },
      measuredParagraphs: input.measuredParagraphs.map(item => ({ ...item, generation })),
      decorations: input.decorations.map(item => ({ ...item, generation })),
    });
    expect(pageForReaderAnchor(compact, anchor)).toBeGreaterThan(1);
    expect(sourceText(compact, input)).toEqual(input.paragraphs);
    expect(pageForReaderAnchor(compact, { ...anchor, sourceKey: "another-chapter" })).toBeNull();
  });

  it("resolves exact wrap boundaries to the next line and the terminal offset to the last text line", () => {
    const plan = ready();
    const at = (paragraphIndex: number, offset: number): ReaderSourceAnchor => ({
      sourceKey: key.sourceKey, kind: "text", paragraphIndex, offset,
    });
    expect(pageForReaderAnchor(plan, at(0, 7))).toBe(0);
    expect(pageForReaderAnchor(plan, at(0, 8))).toBe(1);
    expect(pageForReaderAnchor(plan, at(0, 11))).toBe(1);
    expect(pageForReaderAnchor(plan, at(1, 1))).toBe(2);
    expect(pageForReaderAnchor(plan, at(1, 4))).toBe(2);
    expect(pageForReaderAnchor(plan, at(1, 5))).toBeNull();
    expect(pageForReaderAnchor(plan, at(3, 0))).toBeNull();
    expect(pageForReaderAnchor(plan, at(0, 0.5))).toBeNull();
  });

  it("restores a reading scroll offset to the real preceding/next content line without estimating text", () => {
    const plan = ready();
    expect(readerAnchorAtScrollY(plan, 0)).toEqual({ sourceKey: key.sourceKey, kind: "chapterStart" });
    expect(readerAnchorAtScrollY(plan, 65)).toEqual({ sourceKey: key.sourceKey, kind: "text", paragraphIndex: 0, offset: 2 });
    expect(readerAnchorAtScrollY(plan, 79.5)).toEqual({ sourceKey: key.sourceKey, kind: "text", paragraphIndex: 0, offset: 8 });
    expect(readerAnchorAtScrollY(plan, 108)).toEqual({ sourceKey: key.sourceKey, kind: "decoration", id: "note-0", beforeParagraph: 1 });
    expect(readerAnchorAtScrollY(plan, 199)).toEqual({ sourceKey: key.sourceKey, kind: "chapterEnd" });
    expect(readerAnchorAtScrollY(plan, Infinity)).toBeNull();
  });

  it("retains decorations on reflow and falls back only to their source boundary after deletion", () => {
    const input = fixture();
    const plan = ready(input);
    const anchor: ReaderSourceAnchor = { sourceKey: key.sourceKey, kind: "decoration", id: "note-0", beforeParagraph: 1 };
    expect(pageForReaderAnchor(plan, anchor)).toBe(1);
    const withoutNote = ready({ ...input, decorations: input.decorations.filter(item => item.id !== "note-0") });
    expect(pageForReaderAnchor(withoutNote, anchor)).toBe(pageForReaderAnchor(withoutNote, { sourceKey: key.sourceKey, kind: "text", paragraphIndex: 1, offset: 0 }));
    expect(pageForReaderAnchor(plan, { ...anchor, id: "other", beforeParagraph: 99 })).toBeNull();
  });

  it("handles a narrow viewport with 150 real measured lines in one long paragraph", () => {
    const text = "甲".repeat(300);
    const measured = Array.from({ length: 150 }, (_, index) => line(index * 2, index * 2 + 2, index * 21, index * 21 + 20));
    const input: ReaderMeasuredLayout = { ...key, paragraphs: [text], measuredParagraphs: [paragraph(0, text, measured, "")],
      decorations: [], contentHeight: 3150, viewport: { width: 64, height: 62 } };
    const plan = ready(input);
    expect(plan.pages).toHaveLength(50);
    expect(plan.pages.every(page => page.units.length === 3 && page.blankHeight === 0)).toBe(true);
    expect(sourceText(plan, input)).toEqual([text]);
    expect(plan.tailPadding).toBe(0);
    expect(adjacentReaderPage(plan, 0, -1)).toBeNull();
    expect(adjacentReaderPage(plan, 0, 1)).toBe(1);
    expect(adjacentReaderPage(plan, 49, 1)).toBeNull();
    expect(adjacentReaderPage(plan, 50, -1)).toBeNull();
  });

  it("keeps single short chapter and empty-text chapter with actual header, but no fake empty page", () => {
    const short: ReaderMeasuredLayout = {
      ...key, paragraphs: ["短"], measuredParagraphs: [paragraph(0, "短", [line(0, 3, 30, 50)])],
      decorations: [{ ...key, id: "heading", beforeParagraph: 0, top: 0, bottom: 20 }],
      viewport: { width: 320, height: 300 }, contentHeight: 60,
    };
    const plan = ready(short);
    expect(plan.pages).toHaveLength(1);
    expect(plan.tailPadding).toBe(240);
    expect(plan.pages[0].blankHeight).toBe(250);
    expect(sourceText(plan, short)).toEqual(["短"]);
    expect(ready({ ...short, paragraphs: [], measuredParagraphs: [] }).pages).toHaveLength(1);
    expect(buildReaderPagePlan({ ...short, paragraphs: [], measuredParagraphs: [], decorations: [] })).toEqual({ status: "scroll", reason: "empty-layout" });
  });

  it("declines stale or partial geometry, even with the same chapter and plausible measurements", () => {
    const input = fixture();
    expect(buildReaderPagePlan({ ...input, measuredParagraphs: input.measuredParagraphs.slice(0, 1) })).toEqual({ status: "scroll", reason: "incomplete-measurement" });
    expect(buildReaderPagePlan({
      ...input, measuredParagraphs: [input.measuredParagraphs[0], { ...input.measuredParagraphs[1], paragraphIndex: 0 }],
    })).toEqual({ status: "scroll", reason: "incomplete-measurement" });
    expect(buildReaderPagePlan({
      ...input, measuredParagraphs: [{ ...input.measuredParagraphs[0], generation: "previous-width" }, input.measuredParagraphs[1]],
    })).toEqual({ status: "scroll", reason: "stale-measurement" });
    expect(buildReaderPagePlan({ ...input, decorations: [{ ...input.decorations[0], sourceKey: "other-project" }] })).toEqual({ status: "scroll", reason: "stale-measurement" });
  });

  it("rejects source text mismatch, gaps, overlap, missing last offset and approximate boundaries", () => {
    const input = fixture();
    const measured = input.measuredParagraphs[0];
    function candidate(lines: MeasuredReaderLine[]) {
      return buildReaderPagePlan({ ...input, measuredParagraphs: [{ ...measured, lines }, input.measuredParagraphs[1]] });
    }
    expect(buildReaderPagePlan({ ...input, paragraphs: ["另一篇文本", input.paragraphs[1]] })).toEqual({ status: "scroll", reason: "source-mismatch" });
    expect(candidate([line(0, 4, 34, 56), line(5, 13, 57, 79)])).toEqual({ status: "scroll", reason: "inexact-lines" });
    expect(candidate([line(0, 4, 34, 56), line(3, 13, 57, 79)])).toEqual({ status: "scroll", reason: "inexact-lines" });
    expect(candidate([line(0, 4, 34, 56)])).toEqual({ status: "scroll", reason: "inexact-lines" });
    expect(candidate([{ ...measured.lines[0], exactBoundaries: false }, ...measured.lines.slice(1)])).toEqual({ status: "scroll", reason: "inexact-lines" });
    // Split surrogate at UTF-16 offset 5; reject even an erroneous bridge flag.
    expect(candidate([line(0, 5, 34, 56), line(5, 13, 57, 79)])).toEqual({ status: "scroll", reason: "inexact-lines" });
  });

  it("rejects out-of-content, overlapping, oversized and invalid viewport geometry; never crops a note", () => {
    const input = fixture();
    expect(buildReaderPagePlan({ ...input, viewport: { width: 0, height: 88 } })).toEqual({ status: "scroll", reason: "invalid-layout" });
    expect(buildReaderPagePlan({ ...input, viewport: { width: 360, height: Infinity } })).toEqual({ status: "scroll", reason: "invalid-layout" });
    expect(buildReaderPagePlan({ ...input, decorations: [{ ...input.decorations[0], bottom: 201 }] })).toEqual({ status: "scroll", reason: "invalid-layout" });
    expect(buildReaderPagePlan({ ...input, decorations: [{ ...input.decorations[0], bottom: 35 }] })).toEqual({ status: "scroll", reason: "overlapping-geometry" });
    expect(buildReaderPagePlan({ ...input, decorations: [{ ...input.decorations[0], top: 0, bottom: 90 }] })).toEqual({ status: "scroll", reason: "oversized-block" });
    const bigNote = { ...key, id: "note", beforeParagraph: 2, top: 174, bottom: 280 };
    expect(buildReaderPagePlan({ ...input, decorations: [bigNote], contentHeight: 282 })).toEqual({ status: "scroll", reason: "oversized-block" });
  });

  it("orders native measurements by source identity, not arrival order; fast source changes cannot leak", () => {
    const input = fixture();
    expect(ready({ ...input, measuredParagraphs: [...input.measuredParagraphs].reverse(), decorations: [...input.decorations].reverse() })).toEqual(ready(input));
    const newKey = "book-4/chapter-7/content-v2";
    expect(buildReaderPagePlan({ ...input, sourceKey: newKey })).toEqual({ status: "scroll", reason: "stale-measurement" });
  });
});
