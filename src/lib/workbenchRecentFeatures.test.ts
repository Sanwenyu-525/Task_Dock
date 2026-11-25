/**
 * @vitest-environment jsdom
 */
//! 「最近访问功能」记录（P1，ADR-0013）：只存入口 id 的短列表，读取必须收敛脏值。

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  normalizeRecentFeatureIds,
  pushRecentFeatureId,
  readRecentFeatureIds,
  RECENT_FEATURES_LIMIT,
  RECENT_FEATURES_STORAGE_KEY,
  writeRecentFeatureIds,
} from "./workbenchRecentFeatures";

beforeEach(() => window.localStorage.clear());
afterEach(() => window.localStorage.clear());

describe("normalizeRecentFeatureIds", () => {
  it("只保留非空字符串、去重并按上限截断", () => {
    expect(
      normalizeRecentFeatureIds([
        "tasks",
        "",
        "  ",
        null,
        42,
        "tasks",
        " agents ",
        "clipboard",
        "inbox",
        "shelf",
      ]),
    ).toEqual(["tasks", "agents", "clipboard", "inbox", "shelf"].slice(0, RECENT_FEATURES_LIMIT));
  });

  it("非数组输入退化为空列表，不抛错", () => {
    expect(normalizeRecentFeatureIds(null)).toEqual([]);
    expect(normalizeRecentFeatureIds({ ids: ["tasks"] })).toEqual([]);
  });
});

describe("pushRecentFeatureId", () => {
  it("把 id 提到队首，不产生重复项", () => {
    expect(pushRecentFeatureId(["tasks", "agents"], "agents")).toEqual(["agents", "tasks"]);
  });

  it("超出上限时丢弃最旧的一条", () => {
    const current = ["a", "b", "c", "d"];
    expect(pushRecentFeatureId(current, "e")).toEqual(["e", "a", "b", "c"]);
  });

  it("空 id 不改动现有列表", () => {
    expect(pushRecentFeatureId(["tasks"], "   ")).toEqual(["tasks"]);
  });
});

describe("读写最近访问", () => {
  it("写入后能按原顺序读回", () => {
    writeRecentFeatureIds(["agents", "tasks"]);
    expect(readRecentFeatureIds()).toEqual(["agents", "tasks"]);
  });

  it("损坏的 JSON 退化为空列表", () => {
    window.localStorage.setItem(RECENT_FEATURES_STORAGE_KEY, "{not json");
    expect(readRecentFeatureIds()).toEqual([]);
  });

  it("写入空列表时清除键，避免残留旧记录", () => {
    writeRecentFeatureIds(["tasks"]);
    writeRecentFeatureIds([]);
    expect(window.localStorage.getItem(RECENT_FEATURES_STORAGE_KEY)).toBeNull();
    expect(readRecentFeatureIds()).toEqual([]);
  });
});
