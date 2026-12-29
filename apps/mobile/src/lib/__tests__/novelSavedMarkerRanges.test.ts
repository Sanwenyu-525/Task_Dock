import { describe, expect, it } from "vitest";
import { buildNovelMarkerSegments, summarizeSavedNovelMarkers, visibleSavedNovelMarkerRanges } from "../novelSavedMarkerRanges";

const record = (excerpt: string, note = "",kind: "annotation" | "excerpt" = note ? "annotation" : "excerpt") => ({ excerpt, note, kind, savedAt: 1 });

describe("saved novel marker evidence", () => {
  it("only paints uniquely located raw text, including whitespace normalization", () => {
    const paragraph = "甲  乙。丙丁。";
    const ranges = visibleSavedNovelMarkerRanges(record("甲 乙"), paragraph);
    expect(ranges.map(r => paragraph.slice(r.start, r.end))).toEqual(["甲  乙"]);
    expect(visibleSavedNovelMarkerRanges(record("丙丁"), paragraph)).toEqual([{ start: 5, end: 7 }]);
  });
  it("repeated historical excerpt has no invented first anchor; record remains visible as unlocated", () => {
    const note = {excerpt:"回声",note:"旧记录附记",savedAt:1};
    const summary = summarizeSavedNovelMarkers([note], "回声。又有回声。");
    expect(summary.ranges).toEqual([]);
    expect(summary.annotationCount).toBe(0);
    expect(summary.legacyCount).toBe(1);
    expect(summary.unlocatedCount).toBe(1);
    expect(summary.noteBarText).toContain("原文定位待核对");
  });
  it("legacy unique disjoint sentences are retained, but a truncated tail isn't over-painted", () => {
    const paragraph = "第一句。第二句。第三句。";
    const ranges = visibleSavedNovelMarkerRanges({excerpt:"第一句。第三句。",note:"",savedAt:1}, paragraph);
    expect(ranges.map(r => paragraph.slice(r.start, r.end))).toEqual(["第一句。", "第三句。"]);
    expect(visibleSavedNovelMarkerRanges(record("第一句。第三"), paragraph)).toEqual([]);
  });
  it("all same-paragraph exact excerpt and annotation ranges are represented with independent counts", () => {
    const summary = summarizeSavedNovelMarkers([record("甲乙"), record("丙丁", "说明"), record("不存在")], "甲乙丙丁");
    expect(summary.ranges).toEqual([{ start: 0, end: 2, kind: "excerpt" }, { start: 2, end: 4, kind: "annotation" }]);
    expect(summary).toMatchObject({ excerptCount: 2, annotationCount: 1, unlocatedCount: 1 });
  });
  it("lone CR creates two possible physical same-text matches, so both clients suppress the marker", () => {
    const content = "甲\r杜衡\n杜衡";
    const note = record("杜衡", "实际批注");
    for (const mode of ["reader", "editor"] as const) {
      const context = { content, paragraphIndex: 1, mode };
      expect(visibleSavedNovelMarkerRanges(note, "杜衡", context)).toEqual([]);
      expect(summarizeSavedNovelMarkers([note], "杜衡", context)).toMatchObject({ annotationCount: 1, unlocatedCount: 1, ranges: [] });
    }
  });
  it("desktop/backend raw proof parity: collapsed whitespace in a later physical reader paragraph is ambiguous", () => {
    const content = "开场\r甲 乙\n甲　\t乙";
    const annotation = record("甲 乙", "批注");
    expect(visibleSavedNovelMarkerRanges(annotation, "甲　\t乙", { content, paragraphIndex: 1, mode: "reader" })).toEqual([]);
    expect(visibleSavedNovelMarkerRanges(annotation, "甲 乙", { content, paragraphIndex: 1, mode: "editor" })).toEqual([]);
  });
  it("normal LF/CRLF, blank lines and JS-trimmed nonempty paragraph indices keep exact marks", () => {
    const content = "\r\n　\r\n甲\r\n\r\n杜衡";
    for (const mode of ["reader", "editor"] as const) {
      expect(visibleSavedNovelMarkerRanges(record("杜衡"), "杜衡", { content, paragraphIndex: 1, mode }))
        .toEqual([{ start: 0, end: 2 }]);
    }
    expect(visibleSavedNovelMarkerRanges(record("杜衡"), "杜衡", { content: "甲\n\n杜衡", paragraphIndex: 1, mode: "reader" }))
      .toEqual([{ start: 0, end: 2 }]);
    // JavaScript trim skips BOM-only lines but not NEL-only lines.
    expect(visibleSavedNovelMarkerRanges(record("Du"), "Du", { content: "\uFEFF\n\u0085\nDu", paragraphIndex: 1, mode: "reader" }))
      .toEqual([{ start: 0, end: 2 }]);
  });
  it("a lone CR doesn't block an identical physical span or an alternative paragraph without the excerpt", () => {
    const content = "先写\n甲\r不同\n杜衡";
    for (const mode of ["reader", "editor"] as const) {
      expect(visibleSavedNovelMarkerRanges(record("先写"), "先写", { content, paragraphIndex: 0, mode }))
        .toEqual([{ start: 0, end: 2 }]);
    }
    expect(visibleSavedNovelMarkerRanges(record("杜衡"), "杜衡", { content, paragraphIndex: 2, mode: "reader" }))
      .toEqual([{ start: 0, end: 2 }]);
    expect(visibleSavedNovelMarkerRanges(record("不同"), "不同", { content, paragraphIndex: 2, mode: "editor" }))
      .toEqual([{ start: 0, end: 2 }]);
    expect(visibleSavedNovelMarkerRanges(record("甲"), "甲\r不同", { content, paragraphIndex: 1, mode: "reader" }))
      .toEqual([{ start: 0, end: 1 }]);
  });
  it("wrong paragraph text or index in chapter context never paints or rebinds", () => {
    expect(visibleSavedNovelMarkerRanges(record("杜衡"), "杜衡", { content: "甲\r不同\n杜衡", paragraphIndex: 0, mode: "reader" }))
      .toEqual([]);
    expect(visibleSavedNovelMarkerRanges(record("杜衡"), "杜衡", { content: "杜衡", paragraphIndex: -1, mode: "editor" }))
      .toEqual([]);
  });
  it("temporary selection wins only while active; saved marks remain and overlapping annotation takes visible priority", () => {
    const ranges = summarizeSavedNovelMarkers([record("甲乙"), record("乙丙", "批注")], "甲乙丙丁").ranges;
    expect(buildNovelMarkerSegments("甲乙丙丁", ranges, { start: 1, end: 3 })).toEqual([
      { text: "甲", kind: "excerpt" }, { text: "乙丙", kind: "selection" }, { text: "丁", kind: null },
    ]);
    expect(buildNovelMarkerSegments("甲乙丙丁", ranges, null)).toEqual([
      { text: "甲", kind: "excerpt" }, { text: "乙丙", kind: "annotation" }, { text: "丁", kind: null },
    ]);
    expect(buildNovelMarkerSegments("甲乙", [], null)).toEqual([{ text: "甲乙", kind: null }]);
  });
});

it("explicit excerpt with thoughts stays green, explicit annotation stays amber, legacy and unknown retain provenance",()=>{
  const p="甲乙丙丁戊己";
  const entries=[record("甲", "写下想法", "excerpt"),record("乙", "真实批注", "annotation"),
    {excerpt:"丙",note:"历史文字",savedAt:1},{excerpt:"丁",note:"未知类型",savedAt:1,kindUnverified:true as const}];
  const summary=summarizeSavedNovelMarkers(entries,p);
  expect(summary).toMatchObject({excerptCount:1,annotationCount:1,legacyCount:1,unknownCount:1,unlocatedCount:0});
  expect(summary.label).toBe("1 条摘录 · 1 条批注 · 1 条历史记录（类型推测） · 1 条类型待核对");
  expect(buildNovelMarkerSegments(p,summary.ranges,null)).toEqual([
    {text:"甲",kind:"excerpt"},{text:"乙丙",kind:"annotation"},{text:"丁",kind:"unknown"},{text:"戊己",kind:null},
  ]);
  expect(summarizeSavedNovelMarkers([entries[2]],p).noteBarText).toBe("旧记录（推测批注） · 历史文字");
  expect(summarizeSavedNovelMarkers([entries[3]],p)).toMatchObject({noteKind:"unknown",rangeKind:"unknown"});
  expect(summarizeSavedNovelMarkers([record("甲","","excerpt")],p)).toMatchObject({excerptCount:1,annotationCount:0});
  expect(buildNovelMarkerSegments(p,summary.ranges,{start:3,end:4})[2]).toEqual({text:"丁",kind:"selection"});
});
