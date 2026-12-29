import { describe, expect, it } from "vitest";
import {
  alignMergeSegments,
  buildMergedContent,
  buildMergedDraft,
  computeMergeStats,
  countWords,
  detectParagraphSeparator,
  hasTitleConflict,
  isMergeReady,
  mergeProgress,
  resolveChoice,
  segmentKindLabel,
  splitParagraphs,
  type MergeChoice,
} from "./novelDraftMerge";

const P0 = "未改的第一段，两边一字不差。";
const P1_BASE = "间隔一刻钟响一次，像替看不见的船报时。";
const P1_DESKTOP = "间隔一刻钟响一次。老周说，这是给雾里的船报时。";
const P1_PHONE = "间隔半小时响一次，林夏把两个间隔并排记在笔记里。";
const P2_BASE = "第二段保持原样。";
const P2_DESKTOP = "第二段保持原样。";
const P2_PHONE = "第二段保持原样，手机上补了一句新的观察。";
const P3_BASE = "第三段是电脑侧的旧文。";
const P3_DESKTOP = "第三段是电脑侧改写后的新文，还加了钥匙的细节。";
const P3_PHONE = "第三段是电脑侧的旧文。";
const P4_PHONE = "这是手机纯新增的收尾段。";

function threeWayContent() {
  const base = [P0, P1_BASE, P2_BASE, P3_BASE].join("\n\n");
  const computer = [P0, P1_DESKTOP, P2_DESKTOP, P3_DESKTOP].join("\n\n");
  const phone = [P0, P1_PHONE, P2_PHONE, P3_PHONE, P4_PHONE].join("\n\n");
  return { base, computer, phone };
}

describe("splitParagraphs", () => {
  it("按空行分段并兼容单换行，去除空白段与首尾空格", () => {
    expect(splitParagraphs("第一段\n\n第二段\r\n第三段\n\n  ")).toEqual([
      "第一段",
      "第二段",
      "第三段",
    ]);
    expect(splitParagraphs("")).toEqual([]);
    expect(splitParagraphs(null)).toEqual([]);
  });

  it("countWords 按非空白字符计数", () => {
    expect(countWords("你 好\n世界")).toBe(4);
    expect(countWords("")).toBe(0);
  });

  it("detectParagraphSeparator 沿用原稿分隔习惯", () => {
    expect(detectParagraphSeparator("a\n\nb")).toBe("\n\n");
    expect(detectParagraphSeparator("a\nb")).toBe("\n");
  });
});

describe("alignMergeSegments", () => {
  it("把未改、仅电脑改、仅手机改、双方都改与纯新增对齐到同一基线脊柱", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);

    expect(segments.map((s) => s.kind)).toEqual([
      "same",
      "both",
      "phone",
      "desktop",
      "phone",
    ]);
    expect(segments.map((s) => s.inserted)).toEqual([false, false, false, false, true]);
    expect(segments.map((s) => s.competing)).toEqual([false, true, false, false, false]);

    // 基线段与三栏文本保留。
    expect(segments[1].base).toBe(P1_BASE);
    expect(segments[1].computer).toBe(P1_DESKTOP);
    expect(segments[1].phone).toBe(P1_PHONE);
    // 纯新增段基线与电脑列为空。
    expect(segments[4].base).toBeNull();
    expect(segments[4].computer).toBeNull();
    expect(segments[4].phone).toBe(P4_PHONE);
  });

  it("单侧改动与新增有默认沿用选择，竞争段默认未决", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);

    expect(segments[0].defaultChoice).toBe("computer");
    expect(segments[1].defaultChoice).toBeUndefined();
    expect(segments[2].defaultChoice).toBe("phone");
    expect(segments[3].defaultChoice).toBe("computer");
    expect(segments[4].defaultChoice).toBe("phone");
  });

  it("双方改成相同内容时不算竞争，自动沿用电脑稿", () => {
    const segments = alignMergeSegments("旧文", "共同的新文", "共同的新文");
    expect(segments).toHaveLength(1);
    expect(segments[0].kind).toBe("both");
    expect(segments[0].competing).toBe(false);
    expect(segments[0].defaultChoice).toBe("computer");
  });

  it("一侧删除、另一侧改写也算竞争", () => {
    const segments = alignMergeSegments("基线段", null, "手机改写段");
    expect(segments[0].kind).toBe("both");
    expect(segments[0].competing).toBe(true);
    expect(segments[0].desktopDeleted).toBe(true);
    expect(segments[0].defaultChoice).toBeUndefined();
  });

  it("segmentKindLabel 标注新增与删除后缀", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);
    expect(segmentKindLabel(segments[0])).toBe("未改");
    expect(segmentKindLabel(segments[1])).toBe("双方都改");
    expect(segmentKindLabel(segments[4])).toBe("仅手机改 · 新增");
    expect(segmentKindLabel(alignMergeSegments("旧", null, "旧")[0])).toBe(
      "仅电脑改 · 电脑删除",
    );
  });

  it("对齐结果确定：相同输入多次计算完全一致", () => {
    const input = threeWayContent();
    const a = alignMergeSegments(input.base, input.computer, input.phone);
    const b = alignMergeSegments(input.base, input.computer, input.phone);
    expect(a).toEqual(b);
  });
});

describe("mergeProgress 与 resolveChoice", () => {
  it("只统计需要显式决定的竞争段，逐段决定后就绪", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);

    expect(mergeProgress(segments, undefined)).toEqual({
      required: 1,
      decided: 0,
      ready: false,
      missing: 1,
    });

    const progress = mergeProgress(segments, { "seg-1": "both" });
    expect(progress).toEqual({ required: 1, decided: 1, ready: true, missing: 0 });
  });

  it("显式选择优先于默认；未决竞争段兜底为电脑", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);
    expect(resolveChoice(segments[2], undefined)).toBe("phone");
    expect(resolveChoice(segments[2], { "seg-2": "computer" })).toBe("computer");
    expect(resolveChoice(segments[1], {})).toBe("computer");
  });
});

describe("buildMergedContent", () => {
  it("按段顺序输出；保留双方时电脑在前、手机在后，空侧跳过", () => {
    const { base, computer, phone } = threeWayContent();
    const segments = alignMergeSegments(base, computer, phone);
    const decisions: Record<string, MergeChoice> = {
      "seg-1": "both",
      "seg-2": "phone",
      "seg-3": "computer",
    };

    const content = buildMergedContent(segments, decisions, "\n\n");
    const paragraphs = content.split("\n\n");
    expect(paragraphs).toEqual([
      P0,
      P1_DESKTOP,
      P1_PHONE,
      P2_PHONE,
      P3_DESKTOP,
      P4_PHONE,
    ]);
  });

  it("选择手机时电脑删除段不会被保留；选择电脑时手机新增段被丢弃", () => {
    const segments = alignMergeSegments("旧段", null, "手机改写");
    expect(buildMergedContent(segments, { "seg-0": "phone" }, "\n")).toBe("手机改写");
    expect(buildMergedContent(segments, { "seg-0": "computer" }, "\n")).toBe("");

    const insertSegments = alignMergeSegments(
      "原有段",
      "原有段",
      "原有段\n\n手机新增",
    );
    // seg-1 为手机纯新增段；改选电脑后该段被丢弃。
    expect(buildMergedContent(insertSegments, { "seg-1": "computer" }, "\n\n")).toBe(
      "原有段",
    );
  });
});

describe("buildMergedDraft", () => {
  it("汇总分类计数、决定计数与字数统计", () => {
    const { base, computer, phone } = threeWayContent();
    const draft = buildMergedDraft({
      baseContent: base,
      computerContent: computer,
      phoneContent: phone,
      computerTitle: "北堤的钟声",
      phoneTitle: "北堤的钟声（补写）",
      decisions: { "seg-1": "computer" },
      titleChoice: "computer",
    });

    expect(draft.segments).toHaveLength(5);
    expect(draft.summary).toMatchObject({
      total: 5,
      unchanged: 1,
      desktopOnly: 1,
      phoneOnly: 2,
      bothChanged: 1,
      competing: 1,
      autoAdopted: 3,
      inserted: 1,
    });
    expect(draft.progress.ready).toBe(true);
    expect(draft.titleConflict).toBe(true);
    expect(draft.title).toBe("北堤的钟声");
    expect(draft.choiceCounts.computer).toBeGreaterThanOrEqual(3);
    expect(draft.choiceCounts.phone).toBeGreaterThanOrEqual(1);
    expect(draft.stats.addedChars).toBeGreaterThan(0);
  });

  it("标题：保留电脑 / 使用手机 / 手动修改；手动为空时阻塞", () => {
    const base = "正文";
    const computer = "正文";
    const phone = "正文";
    const common = {
      baseContent: base,
      computerContent: computer,
      phoneContent: phone,
      computerTitle: "电脑标题",
      phoneTitle: "手机标题",
    };

    expect(buildMergedDraft({ ...common, titleChoice: "computer" }).title).toBe("电脑标题");
    expect(buildMergedDraft({ ...common, titleChoice: "phone" }).title).toBe("手机标题");

    const manual = buildMergedDraft({
      ...common,
      titleChoice: "manual",
      manualTitle: "  自定义标题  ",
    });
    expect(manual.title).toBe("自定义标题");
    expect(manual.titleError).toBeNull();

    const emptyManual = buildMergedDraft({
      ...common,
      titleChoice: "manual",
      manualTitle: "   ",
    });
    expect(emptyManual.title).toBe("");
    expect(emptyManual.titleError).toBe("手动标题不能为空");
    expect(isMergeReady(emptyManual)).toBe(false);
  });

  it("标题一致时不视为冲突，手机标题选择不影响结果", () => {
    const draft = buildMergedDraft({
      baseContent: "x",
      computerContent: "x",
      phoneContent: "x",
      computerTitle: "同一标题",
      phoneTitle: "同一标题",
      titleChoice: "phone",
    });
    expect(draft.titleConflict).toBe(false);
    expect(draft.title).toBe("同一标题");
    expect(hasTitleConflict("A", "A")).toBe(false);
    expect(hasTitleConflict("A", "B")).toBe(true);
    expect(hasTitleConflict("", "B")).toBe(false);
  });

  it("未决定竞争段时 not ready，且结果确定", () => {
    const { base, computer, phone } = threeWayContent();
    const draft = buildMergedDraft({
      baseContent: base,
      computerContent: computer,
      phoneContent: phone,
      computerTitle: "T",
      phoneTitle: "T",
    });
    expect(isMergeReady(draft)).toBe(false);
    expect(draft.progress.missing).toBe(1);

    const again = buildMergedDraft({
      baseContent: base,
      computerContent: computer,
      phoneContent: phone,
      computerTitle: "T",
      phoneTitle: "T",
    });
    expect(draft).toEqual(again);
  });
});

describe("computeMergeStats", () => {
  it("统计纯新增与纯删除的非空白字符", () => {
    expect(computeMergeStats("甲段。", "甲段。新增。")).toMatchObject({
      addedChars: 3,
      removedChars: 0,
      netChars: 3,
    });
    expect(computeMergeStats("甲段。删除。", "甲段。")).toMatchObject({
      addedChars: 0,
      removedChars: 3,
      netChars: -3,
    });
  });

  it("忽略空白与换行差异", () => {
    const stats = computeMergeStats("第一段\n\n第二段", "第一段\n第二段");
    expect(stats.addedChars).toBe(0);
    expect(stats.removedChars).toBe(0);
  });
});


describe("lossless source boundaries", () => {
  const exact = (content: string, expected: string) =>
    expect(new TextEncoder().encode(content)).toEqual(new TextEncoder().encode(expected));

  it("all computer / all phone choices reconstruct exact original bytes including leading and trailing whitespace", () => {
    const base = "甲\n\n乙\n丙";
    const computer = "\r\n  甲  \r\n\r\n\t\r\n新段\r\n丙\r\n \t";
    const phone = "\n甲\n\n\n\t乙  \n\n末尾\n\n";
    const rows = alignMergeSegments(base, computer, phone);
    const all = (choice: MergeChoice) => Object.fromEntries(rows.map((row) => [row.id, choice]));
    exact(buildMergedContent(rows, all("computer"), "\n"), computer);
    exact(buildMergedContent(rows, all("phone"), "\n"), phone);
  });

  it("equivalent CRLF/LF defaults to byte-exact desktop and does not duplicate common insertions", () => {
    const desktop = "  甲\r\n\r\n\r\n乙  \r\n";
    const phone = desktop.replace(/\r\n/g, "\n");
    const draft = buildMergedDraft({ baseContent: "甲", computerContent: desktop,
      phoneContent: phone, computerTitle: "章", phoneTitle: "章" });
    expect(draft.progress.required).toBe(0);
    exact(draft.content, desktop);
    const same = buildMergedDraft({ baseContent: desktop, computerContent: desktop,
      phoneContent: phone, computerTitle: "章", phoneTitle: "章" });
    expect(same.segments.map((row) => row.kind)).toEqual(["same","same"]);
    exact(same.content, desktop);
  });

  it("intentional indentation, trailing spaces, blank-run and terminal-line changes remain actual choices", () => {
    const rows = alignMergeSegments("甲\n乙", "  甲 \n\n\n乙\n", "\t甲\n乙  \n ");
    expect(rows[0].competing).toBe(true);
    expect(rows[1].competing).toBe(true);
    const chosen = { [rows[0].id]: "computer" as const, [rows[1].id]: "phone" as const };
    exact(buildMergedContent(rows, chosen, "\n"), "  甲 \n乙  \n ");
    const formatting = alignMergeSegments("甲\n乙", "甲\n\n\n乙", "甲\n乙");
    expect(formatting[1].formattingChanged).toBe(true);
    expect(formatting[1].defaultChoice).toBe("computer");
    exact(buildMergedContent(formatting, {}, "\n"), "甲\n\n\n乙");
  });

  it("mixed choices retain each selected paragraph boundary rather than global newline normalization", () => {
    const rows = alignMergeSegments("甲\n乙\n丙", "  甲\r\n\r\n乙\r\n丙  \r\n",
      "甲\n乙手机\n\n\n丙\n");
    exact(buildMergedContent(rows, {
      [rows[0].id]: "computer", [rows[1].id]: "phone", [rows[2].id]: "computer",
    }, "\n"), "  甲\n乙手机\r\n丙  \r\n");
  });

  it("auto-append and prepend reuse real boundaries without duplicating an existing final newline", () => {
    const appended = alignMergeSegments("甲\r\n", "甲\r\n", "甲\n\n\n  新段\n");
    exact(buildMergedContent(appended, undefined, "\n"), "甲\n\n\n  新段\n");
    const prepended = alignMergeSegments("甲", "甲", "新段\r\n\r\n\r\n甲");
    exact(buildMergedContent(prepended, undefined, "\n"), "新段\r\n\r\n\r\n甲");
  });

  it("whitespace-only manuscript is not deletion; exact empty and blank inputs remain distinct", () => {
    const rows = alignMergeSegments("", " \r\n\t\r\n", "");
    exact(buildMergedContent(rows, {}, "\n"), " \r\n\t\r\n");
    exact(buildMergedContent(rows, { [rows[0].id]: "phone" }, "\n"), "");
    const both = alignMergeSegments("甲", "电脑  ", " 手机 ");
    exact(buildMergedContent(both, { [both[0].id]: "both" }, "\r\n\r\n"), "电脑  \r\n\r\n 手机 ");
  });
});
