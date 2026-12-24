// 小说展示纯函数测试：字数 / 更新时间 / 章节号 / 封面字 / 正文分段。
import { describe, expect, it } from "vitest";

import {
  formatChapterNo,
  formatChapterOrdinal,
  formatNovelUpdatedAt,
  formatNovelWords,
  novelCoverChar,
  novelStatusLabel,
  novelTone,
  splitNovelParagraphs,
} from "../novelFormat";

describe("formatNovelWords", () => {
  it("不足一万显示带千分位的字数；满一万显示万字并去掉多余的 .0", () => {
    expect(formatNovelWords(0)).toBe("0 字");
    expect(formatNovelWords(2340)).toBe("2,340 字");
    expect(formatNovelWords(9999)).toBe("9,999 字");
    expect(formatNovelWords(10000)).toBe("1 万字");
    expect(formatNovelWords(24150)).toBe("2.4 万字");
    expect(formatNovelWords(120000)).toBe("12 万字");
  });

  it("负数与非法值按 0 处理", () => {
    expect(formatNovelWords(-5)).toBe("0 字");
    expect(formatNovelWords(Number.NaN)).toBe("0 字");
  });
});

describe("formatNovelUpdatedAt", () => {
  it("今天 / 昨天带时刻，更早只给日期", () => {
    const now = new Date(2026, 11, 22, 15, 30, 0).getTime();
    expect(formatNovelUpdatedAt(new Date(2026, 11, 22, 14, 30, 0).getTime(), now)).toBe("今天 14:30");
    expect(formatNovelUpdatedAt(new Date(2026, 11, 21, 22, 14, 0).getTime(), now)).toBe("昨天 22:14");
    expect(formatNovelUpdatedAt(new Date(2026, 11, 18, 9, 0, 0).getTime(), now)).toBe("12 月 18 日");
  });

  it("跨年补年份；非法时间戳返回空串", () => {
    const now = new Date(2026, 0, 2, 8, 0, 0).getTime();
    expect(formatNovelUpdatedAt(new Date(2025, 11, 30, 9, 0, 0).getTime(), now)).toBe("2025 年 12 月 30 日");
    expect(formatNovelUpdatedAt(0, now)).toBe("");
  });
});

describe("章节标签与封面字", () => {
  it("第 n 章与两位序号", () => {
    expect(formatChapterNo(1)).toBe("第 1 章");
    expect(formatChapterNo(12)).toBe("第 12 章");
    expect(formatChapterOrdinal(1)).toBe("01");
    expect(formatChapterOrdinal(9)).toBe("09");
    expect(formatChapterOrdinal(10)).toBe("10");
    expect(formatChapterOrdinal(123)).toBe("123");
  });

  it("封面字取第一个非空白字符（含代理对字符）；空名兜底「书」", () => {
    expect(novelCoverChar("  雾港纪事")).toBe("雾");
    expect(novelCoverChar("")).toBe("书");
    expect(novelCoverChar("   ")).toBe("书");
    expect(novelCoverChar("𠀀书")).toBe("𠀀");
  });

  it("状态文案：active → 进行中，其余 → 已归档", () => {
    expect(novelStatusLabel("active")).toBe("进行中");
    expect(novelStatusLabel("archived")).toBe("已归档");
    expect(novelStatusLabel("paused")).toBe("已归档");
  });

  it("封面色调按 id 稳定映射到 1..3", () => {
    for (const id of ["b1", "b2", "b3", "project-abc", ""]) {
      const tone = novelTone(id);
      expect([1, 2, 3]).toContain(tone);
      expect(novelTone(id)).toBe(tone);
    }
  });
});

describe("splitNovelParagraphs", () => {
  it("按换行切段，去空行与首尾空白", () => {
    expect(splitNovelParagraphs("第一段\n\n  第二段  \r\n\n第三段\n")).toEqual([
      "第一段",
      "第二段",
      "第三段",
    ]);
  });

  it("空正文返回空数组", () => {
    expect(splitNovelParagraphs("")).toEqual([]);
    expect(splitNovelParagraphs(" \n \n")).toEqual([]);
  });
});