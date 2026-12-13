//! 公共图标/颜色映射：白名单包含 V2 新增图标，未知键回退稳定语义。

import { describe, expect, it } from "vitest";

import { GROUP_COLOR_KEYS, GROUP_ICON_KEYS, groupColorClass, groupIcon } from "./visuals";

describe("grouping visuals", () => {
  it("包含浏览器需要的扩展图标", () => {
    for (const key of ["globe", "code", "book", "graduation-cap", "sparkles", "network", "wrench"]) {
      expect(GROUP_ICON_KEYS).toContain(key);
    }
  });

  it("未知图标回退 Folder，未知颜色回退 neutral", () => {
    expect(groupIcon("not-a-key")).toBe(groupIcon("folder"));
    expect(groupColorClass("not-a-color")).toBe("is-neutral");
    expect(GROUP_COLOR_KEYS).toEqual([
      "neutral",
      "accent",
      "green",
      "amber",
      "red",
      "blue",
    ]);
  });
});
