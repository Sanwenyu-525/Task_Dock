//! 静息态建议行与问候语的纯逻辑用例：建议关键词必须真的能被路由到对应链路，
//! 否则「点一下就有结果」会变成点一下没反应。

import { describe, expect, it } from "vitest";

import { looksLikePhrase } from "./commandPhrases";
import { GLOBAL_SEARCH_SUGGESTIONS, globalSearchGreeting } from "./globalSearchSuggestions";

describe("globalSearchGreeting", () => {
  const at = (hour: number) => new Date(2026, 11, 18, hour, 30);

  it("按本地时间段给一句开场", () => {
    expect(globalSearchGreeting(at(3))).toBe("夜深了");
    expect(globalSearchGreeting(at(8))).toBe("早上好");
    expect(globalSearchGreeting(at(12))).toBe("中午好");
    expect(globalSearchGreeting(at(16))).toBe("下午好");
    expect(globalSearchGreeting(at(22))).toBe("晚上好");
  });

  it("四个时段连续覆盖 24 小时（不出现空问候）", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      expect(globalSearchGreeting(at(hour))).not.toBe("");
    }
  });
});

describe("GLOBAL_SEARCH_SUGGESTIONS", () => {
  it("id 唯一：建议行作为列表 key 与测试锚点都不重复", () => {
    const ids = GLOBAL_SEARCH_SUGGESTIONS.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("句式建议的关键词能被帧表启发式接住（否则点了不会进句式区）", () => {
    const phrases = GLOBAL_SEARCH_SUGGESTIONS.filter((s) => s.kind === "phrase");
    expect(phrases.length).toBeGreaterThan(0);
    for (const s of phrases) expect(looksLikePhrase(s.query)).toBe(true);
  });

  it("普通检索建议不误触发句式解析", () => {
    const searches = GLOBAL_SEARCH_SUGGESTIONS.filter((s) => s.kind === "search");
    expect(searches.length).toBeGreaterThan(0);
    for (const s of searches) expect(looksLikePhrase(s.query)).toBe(false);
  });

  it("每条都有可展示文案（i18n Key 或直接文案）", () => {
    for (const s of GLOBAL_SEARCH_SUGGESTIONS) {
      expect(Boolean(s.labelKey || s.labelText)).toBe(true);
    }
  });
});