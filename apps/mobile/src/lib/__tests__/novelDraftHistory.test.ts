// 本机草稿历史纯函数：规范化、去重、delta、上限裁剪、行级 diff、恢复校验、
// 策略摘要与体积估算、设置边界、笔记生成、自动留痕时机、已发送标记。
import { describe, expect, it, vi } from "vitest";

import {
  addDraftHistoryVersion,
  buildDraftHistoryNoteBody,
  buildDraftHistoryNoteTitle,
  DEFAULT_DRAFT_HISTORY_SETTINGS,
  diffDraftHistoryLines,
  draftHistoryFirstLine,
  draftHistoryCapacityNote,
  formatDraftDelta,
  formatDraftHistoryBytes,
  formatDraftHistoryTime,
  formatDraftHistoryTimeShort,
  getDraftHistoryDelta,
  getOlderDraftVersion,
  isSameDraftHistoryContent,
  markDraftHistoryVersionSent,
  normalizeDraftHistoryMap,
  normalizeDraftHistorySettings,
  recomputeDraftDeltas,
  shouldAutoSnapshot,
  summarizeDraftHistoryPolicy,
  validateDraftHistoryRestore,
  type NovelDraftHistoryVersion,
} from "../novelDraftHistory";

const BASE_TIME = new Date("2026-12-23T01:30:00+08:00").getTime();

function makeVersion(overrides: Partial<NovelDraftHistoryVersion> & { id: string }): NovelDraftHistoryVersion {
  const content = overrides.content ?? "正文";
  return {
    projectId: "p-1",
    chapterId: "c-1",
    title: "第一章",
    content,
    savedAt: BASE_TIME,
    trigger: "auto",
    wordCount: content.replace(/\s/g, "").length,
    deltaWords: null,
    sentTag: false,
    ...overrides,
  };
}

function addVersion(
  versions: NovelDraftHistoryVersion[],
  content: string,
  options: {
    id?: string;
    trigger?: NovelDraftHistoryVersion["trigger"];
    savedAt?: number;
    title?: string;
    settings?: Parameters<typeof addDraftHistoryVersion>[2];
    sentTag?: boolean;
  } = {},
) {
  return addDraftHistoryVersion(
    versions,
    {
      id: options.id ?? `v-${versions.length + 1}`,
      projectId: "p-1",
      chapterId: "c-1",
      title: options.title ?? "第一章",
      content,
      savedAt: options.savedAt ?? BASE_TIME + versions.length * 60_000,
      trigger: options.trigger ?? "auto",
      sentTag: options.sentTag,
    },
    options.settings,
    BASE_TIME,
  );
}

describe("normalizeDraftHistoryMap", () => {
  it("规范化字段、换行与时间；坏条目逐条丢弃", () => {
    const raw = {
      "p-1": {
        "c-1": [
          {
            id: "v-1",
            title: "  第一章  ",
            content: "第一段\r\n第二段",
            savedAt: "not-a-number",
            trigger: "manual",
            wordCount: 999,
            deltaWords: 12,
            sentTag: true,
          },
          { id: "v-bad-content", title: "x" },
          { id: "", content: "x" },
          "not-an-object",
        ],
        "c-long": [
          { id: "v-long", content: "x".repeat(200_001), savedAt: 1 },
        ],
      },
      "p-2": { "c-9": [{ id: "v-9", content: "其他书" }] },
    };

    const map = normalizeDraftHistoryMap(raw);
    expect(Object.keys(map)).toEqual(["p-1", "p-2"]);
    const list = map["p-1"]["c-1"];
    expect(list).toHaveLength(1);
    const v = list[0];
    expect(v.title).toBe("第一章");
    expect(v.content).toBe("第一段\n第二段");
    expect(v.savedAt).toBe(0);
    expect(v.trigger).toBe("manual");
    expect(v.wordCount).toBe(6);
    expect(v.sentTag).toBe(true);
    // 排序与 delta 由规范化统一重算：只有一条，delta 为 null。
    expect(v.deltaWords).toBeNull();
    expect(map["p-1"]["c-long"]).toBeUndefined();
  });

  it("按保存时间倒序，并按相邻更旧版本重算 delta", () => {
    const raw = {
      "p-1": {
        "c-1": [
          { id: "old", content: "旧", savedAt: 100, trigger: "auto" },
          { id: "new", content: "新版本多了字", savedAt: 200, trigger: "manual" },
        ],
      },
    };
    const list = normalizeDraftHistoryMap(raw)["p-1"]["c-1"];
    expect(list.map((v) => v.id)).toEqual(["new", "old"]);
    expect(list[0].deltaWords).toBe(5);
    expect(list[1].deltaWords).toBeNull();
  });

  it("scope 过滤未知作品与失效章节；损坏顶层结构返回空 map", () => {
    const raw = {
      "p-1": { "c-1": [{ id: "a", content: "x" }], "c-gone": [{ id: "b", content: "y" }] },
      "p-2": { "c-1": [{ id: "c", content: "z" }] },
    };
    const scope = {
      projectIds: new Set(["p-1"]),
      chapters: { "p-1": new Set(["c-1"]) },
    };
    const map = normalizeDraftHistoryMap(raw, scope);
    expect(Object.keys(map)).toEqual(["p-1"]);
    expect(Object.keys(map["p-1"])).toEqual(["c-1"]);

    expect(normalizeDraftHistoryMap(null)).toEqual({});
    expect(normalizeDraftHistoryMap([1, 2])).toEqual({});
    expect(normalizeDraftHistoryMap("{broken}")).toEqual({});
  });
});

describe("normalizeDraftHistorySettings", () => {
  it("合法值原样保留；缺省 / 非法值回落默认", () => {
    expect(normalizeDraftHistorySettings({ autoIntervalMin: 5, maxVersions: 50 })).toEqual({
      autoIntervalMin: 5,
      maxVersions: 50,
    });
    expect(normalizeDraftHistorySettings({ autoIntervalMin: 0, maxVersions: 10 })).toEqual({
      autoIntervalMin: 0,
      maxVersions: 10,
    });
    expect(normalizeDraftHistorySettings({ autoIntervalMin: 7, maxVersions: 99 })).toEqual(
      DEFAULT_DRAFT_HISTORY_SETTINGS,
    );
    expect(normalizeDraftHistorySettings(null)).toEqual(DEFAULT_DRAFT_HISTORY_SETTINGS);
    expect(normalizeDraftHistorySettings("x")).toEqual(DEFAULT_DRAFT_HISTORY_SETTINGS);
    expect(
      normalizeDraftHistorySettings({ autoIntervalMin: "3", maxVersions: "20" }),
    ).toEqual(DEFAULT_DRAFT_HISTORY_SETTINGS);
  });
});

describe("addDraftHistoryVersion", () => {
  it("首版 delta 为 null；新版本相对最近一版计算字数差", () => {
    const first = addVersion([], "旧稿正文", { id: "a" });
    expect(first.added).toBe(true);
    if (!first.added) throw new Error("expected added");
    expect(first.version.deltaWords).toBeNull();
    expect(first.version.wordCount).toBe(4);

    const second = addVersion(first.versions, "旧稿正文增加了新句子", { id: "b" });
    expect(second.added).toBe(true);
    if (!second.added) throw new Error("expected added");
    expect(second.version.deltaWords).toBe(6);
    expect(second.versions[0].id).toBe("b");
    expect(second.versions[1].id).toBe("a");
  });

  it("与最近版本正文相同（仅换行差异）时去重，不产生新版本", () => {
    const first = addVersion([], "同一段\n正文", { id: "a" });
    if (!first.added) throw new Error("expected added");
    const duplicate = addVersion(first.versions, "同一段\r\n正文", { id: "b" });
    expect(duplicate.added).toBe(false);
    if (duplicate.added) throw new Error("expected duplicate");
    expect(duplicate.reason).toBe("duplicate");
    expect(duplicate.versions).toHaveLength(1);
  });

  it("缺少 id / 归属或正文超限时返回 invalid 且不改原数组", () => {
    const result = addDraftHistoryVersion(
      [],
      { id: "", projectId: "p", chapterId: "c", title: "t", content: "x", trigger: "auto" },
    );
    expect(result.added).toBe(false);
    if (result.added) throw new Error("expected invalid");
    expect(result.reason).toBe("invalid");

    const long = addDraftHistoryVersion(
      [],
      {
        id: "x",
        projectId: "p",
        chapterId: "c",
        title: "t",
        content: "字".repeat(200_001),
        trigger: "auto",
      },
    );
    expect(long.added).toBe(false);
  });

  it("超过 maxVersions 时丢弃最旧版本，并重算相邻 delta", () => {
    const settings = { autoIntervalMin: 3, maxVersions: 10 } as const;
    let versions: NovelDraftHistoryVersion[] = [];
    for (let i = 1; i <= 12; i += 1) {
      const result = addVersion(versions, `正文${i}`, {
        id: `v-${i}`,
        savedAt: BASE_TIME + i * 1000,
        settings,
      });
      if (!result.added) throw new Error(`add ${i} failed`);
      versions = result.versions;
    }
    expect(versions).toHaveLength(10);
    expect(versions.map((v) => v.id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `v-${12 - i}`),
    );
    expect(versions[9].deltaWords).toBeNull();
    // v-12 相对 v-11：字数都是 3（“正文N”），差为 0。
    expect(versions[0].deltaWords).toBe(0);
  });

  it("before_send / before_restore 触发与 sentTag 原样落模型", () => {
    const result = addVersion([], "发送前内容", {
      id: "s1",
      trigger: "before_send",
      sentTag: true,
    });
    if (!result.added) throw new Error("expected added");
    expect(result.version.trigger).toBe("before_send");
    expect(result.version.sentTag).toBe(true);
  });
});

describe("delta 与首行摘要", () => {
  it("getDraftHistoryDelta 支持当前稿与历史版本", () => {
    const a = makeVersion({ id: "a", content: "旧", savedAt: 100 });
    const b = makeVersion({ id: "b", content: "新稿内容", savedAt: 200 });
    const versions = recomputeDraftDeltas([b, a]);

    expect(getDraftHistoryDelta(versions, "b")).toBe(3);
    expect(getDraftHistoryDelta(versions, "a")).toBeNull();
    expect(getDraftHistoryDelta(versions, "current", "当前更多字")).toBe(
      "当前更多字".length - b.wordCount,
    );
    expect(getDraftHistoryDelta(versions, "missing")).toBeNull();
  });

  it("formatDraftDelta 文案", () => {
    expect(formatDraftDelta(null)).toBe("初始版本");
    expect(formatDraftDelta(36)).toBe("+36 字");
    expect(formatDraftDelta(-12)).toBe("-12 字");
    expect(formatDraftDelta(0)).toBe("字数未变");
  });

  it("draftHistoryFirstLine 取首个非空行并截断", () => {
    expect(draftHistoryFirstLine("\n  \n第一行内容", 4)).toBe("第一行内…");
    expect(draftHistoryFirstLine("")).toBe("（空正文）");
  });
});

describe("行级 diff", () => {
  it("识别新增 / 删除 / 改写行并统计字数", () => {
    const oldText = ["相同行", "旧句子", "结尾"].join("\n");
    const newText = ["相同行", "新句子", "结尾", "追加行"].join("\n");
    const diff = diffDraftHistoryLines(oldText, newText);

    expect(diff.addedLines).toBe(2); // 新句子 + 追加行（旧句子被替换时按删除/新增各计）
    expect(diff.removedLines).toBe(1);
    expect(diff.changedLines).toBe(1);
    expect(diff.wordDelta).toBe(
      newText.replace(/\s/g, "").length - oldText.replace(/\s/g, "").length,
    );
    expect(diff.ops.some((o) => o.type === "added" && o.text === "追加行")).toBe(true);
    expect(diff.ops.some((o) => o.type === "removed" && o.text === "旧句子")).toBe(true);
  });

  it("完全相同内容无增删", () => {
    const diff = diffDraftHistoryLines("a\nb", "a\nb");
    expect(diff.addedLines).toBe(0);
    expect(diff.removedLines).toBe(0);
    expect(diff.changedLines).toBe(0);
    expect(diff.wordDelta).toBe(0);
  });
});

describe("恢复校验", () => {
  it("目标缺失 / 空正文 / 与当前一致均拦截；正常目标通过", () => {
    expect(validateDraftHistoryRestore(null).ok).toBe(false);
    expect(
      validateDraftHistoryRestore({ content: "   " }, "当前").reason,
    ).toContain("为空");
    const target = { content: "旧版本" };
    expect(
      validateDraftHistoryRestore(target, "旧版本").ok,
    ).toBe(false);
    expect(
      validateDraftHistoryRestore(target, "当前不同的内容").ok,
    ).toBe(true);
    // 不传 currentContent 时只校验目标自身。
    expect(validateDraftHistoryRestore(target).ok).toBe(true);
  });
});

describe("策略摘要与体积", () => {
  it("默认摘要含频率 / 上限 / 占用；关闭自动留痕文案变化", () => {
    const summary = summarizeDraftHistoryPolicy(DEFAULT_DRAFT_HISTORY_SETTINGS);
    expect(summary).toContain("自动留痕：每 3 分钟");
    expect(summary).toContain("最多 20 个版本");
    expect(summary).toMatch(/占用约 \d+(\.\d+)? (KB|MB|B)/);

    const off = summarizeDraftHistoryPolicy({ autoIntervalMin: 0, maxVersions: 50 });
    expect(off).toContain("自动留痕：已关闭");
    expect(off).toContain("最多 50 个版本");
  });

  it("体积按 UTF-8 字符估算（中文 3 字节），空历史为 0 KB", () => {
    const versions = [makeVersion({ id: "a", content: "中文" })];
    const bytes = versions.reduce(
      (sum, v) => sum + Buffer.byteLength(v.title + v.content, "utf8") + 180,
      0,
    );
    // “中文”6 字节 + 标题“第一章”9 字节 + 180 结构开销
    expect(bytes).toBe(195);
    expect(formatDraftHistoryBytes(bytes)).toBe("195 B");
    expect(formatDraftHistoryBytes(0)).toBe("0 KB");
    expect(formatDraftHistoryBytes(2048)).toBe("2 KB");
    expect(formatDraftHistoryBytes(1_500_000)).toBe("1.4 MB");
  });

  it("容量说明在关闭自动留痕时强调关键快照保留", () => {
    const note = draftHistoryCapacityNote({ autoIntervalMin: 0, maxVersions: 20 });
    expect(note).toContain("手动留痕");
    expect(note).toContain("发送到电脑前");
    expect(note).toContain("恢复前备份");

    const on = draftHistoryCapacityNote({ autoIntervalMin: 5, maxVersions: 10 });
    expect(on).toContain("每 5 分钟");
    expect(on).toContain("最多保留 10 个版本");
    expect(note).toContain("仅裁剪已核实同源的最旧版本");
    expect(note).toContain("未核实的旧历史保留");
    expect(on).toContain("旧历史不自动认领或清除");
    expect(on).toContain("尚未达到50版可提高上限后重试");
  });
});

describe("笔记生成", () => {
  it("标题优先章节名并带短时间；正文含元信息与全文", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(BASE_TIME);
    try {
      const version = makeVersion({
        id: "v",
        title: "雾里的灯塔",
        content: "正文第一段",
        savedAt: new Date("2026-12-23T01:30:00+08:00").getTime(),
        trigger: "before_send",
        wordCount: 5,
      });
      expect(buildDraftHistoryNoteTitle(version, "雾里的灯塔（草稿）")).toBe(
        "雾里的灯塔（草稿）（01:30）",
      );
      expect(buildDraftHistoryNoteTitle(version)).toBe("雾里的灯塔（01:30）");
      expect(buildDraftHistoryNoteTitle({ ...version, title: "  " })).toBe(
        "未命名章节（01:30）",
      );

      const body = buildDraftHistoryNoteBody(version);
      expect(body).toContain("【本机草稿历史 · 另存为笔记】");
      expect(body).toContain("章节：雾里的灯塔");
      expect(body).toContain("触发方式：发送到电脑前");
      expect(body).toContain("字数：5");
      expect(body).toContain("正文第一段");
    } finally {
      clock.mockRestore();
    }
  });
});

describe("自动留痕时机", () => {
  it("关闭时永不触发；首次（无有效时间）触发；到达间隔触发", () => {
    expect(shouldAutoSnapshot(1000, 1000 + 3 * 60_000, 0)).toBe(false);
    expect(shouldAutoSnapshot(0, 1000, 3)).toBe(true);
    expect(shouldAutoSnapshot(NaN, 1000, 3)).toBe(true);
    expect(shouldAutoSnapshot(1000, 1000 + 2 * 60_000, 3)).toBe(false);
    expect(shouldAutoSnapshot(1000, 1000 + 3 * 60_000, 3)).toBe(true);
  });
});

describe("已发送标记", () => {
  it("按 savedAt 精确标记；缺省回退最近 before_send / 最近一版；幂等", () => {
    const v1 = makeVersion({ id: "v1", savedAt: 100, trigger: "auto" });
    const v2 = makeVersion({ id: "v2", savedAt: 200, trigger: "before_send" });
    const v3 = makeVersion({ id: "v3", savedAt: 300, trigger: "manual" });
    const versions = [v3, v2, v1];

    const marked = markDraftHistoryVersionSent(versions, 200);
    expect(marked[1].sentTag).toBe(true);
    expect(marked[0].sentTag).toBeFalsy();

    const fallback = markDraftHistoryVersionSent(versions);
    expect(fallback[1].sentTag).toBe(true);

    const latest = markDraftHistoryVersionSent([v1]);
    expect(latest[0].sentTag).toBe(true);

    expect(markDraftHistoryVersionSent(marked, 200)).toBe(marked);
    expect(markDraftHistoryVersionSent([])).toEqual([]);
  });
});

describe("时间格式化", () => {
  it("今天 / 昨天 / 跨年", () => {
    const now = new Date("2026-12-23T10:00:00+08:00").getTime();
    expect(formatDraftHistoryTime(new Date("2026-12-23T09:32:00+08:00").getTime(), now)).toBe(
      "今天 09:32",
    );
    expect(formatDraftHistoryTime(new Date("2026-12-22T22:10:00+08:00").getTime(), now)).toBe(
      "昨天 22:10",
    );
    expect(formatDraftHistoryTime(new Date("2026-11-01T08:00:00+08:00").getTime(), now)).toBe(
      "11-01 08:00",
    );
    expect(formatDraftHistoryTime(new Date("2025-12-01T08:00:00+08:00").getTime(), now)).toBe(
      "2025-12-01 08:00",
    );
    expect(formatDraftHistoryTimeShort(new Date("2026-12-23T09:32:00+08:00").getTime(), now)).toBe(
      "09:32",
    );
    expect(formatDraftHistoryTimeShort(new Date("2026-11-01T08:00:00+08:00").getTime(), now)).toBe(
      "11-01 08:00",
    );
  });
});

describe("去重与前驱查询", () => {
  it("isSameDraftHistoryContent 仅统一换行；首尾空格视为正文差异", () => {
    expect(isSameDraftHistoryContent("a\r\nb", "a\nb")).toBe(true);
    expect(isSameDraftHistoryContent("a b", "a b")).toBe(true);
    expect(isSameDraftHistoryContent(" a b ", "a b")).toBe(false);
    expect(isSameDraftHistoryContent("a", "b")).toBe(false);
  });

  it("getOlderDraftVersion：当前稿取第一条，历史版本取其后一条", () => {
    const a = makeVersion({ id: "a" });
    const b = makeVersion({ id: "b" });
    const versions = [b, a];
    expect(getOlderDraftVersion(versions, "current")).toBe(b);
    expect(getOlderDraftVersion(versions, "b")).toBe(a);
    expect(getOlderDraftVersion(versions, "a")).toBeNull();
  });
});
