// 「工作区 → 我的工作区」宫格回归（2026-12-23 修复）：
// 场景工作区 / 工作流自 S4.2 起已由「远程动作」页提供真实能力，不得再以灰色占位出现；
// 开发工作台 / 工作现场仍无移动端数据链路，必须继续是不可点的占位。
import { describe, expect, it } from "vitest";

import { entryById } from "../../lib/entryRegistry";
import { ROUTE_KEYS } from "../../lib/nav";
import {
  WORKSPACE_MINE_ENTRIES,
  mineEntryMatchesRegistry,
  minePlaceholderEntries,
  mineRealEntries,
} from "../workspaceMineEntries";

describe("WORKSPACE_MINE_ENTRIES", () => {
  it("场景工作区与工作流是真实入口，统一落到远程动作页", () => {
    const real = mineRealEntries();
    expect(real.map((entry) => entry.label)).toEqual(["场景工作区", "工作流"]);
    for (const entry of real) {
      expect(entry.route).toBe("remote_actions");
      expect(ROUTE_KEYS).toContain(entry.route);
      expect(entry.hint?.trim()).toBeTruthy();
    }
  });

  it("真实入口的 id / 名称 / 图标与入口注册表一致（两边派生自同一份元数据）", () => {
    for (const entry of mineRealEntries()) {
      const meta = entryById(entry.id);
      expect(meta).toBeDefined();
      expect(meta?.availability).toBe("available");
      expect(meta?.label).toBe(entry.label);
      expect(meta?.icon).toBe(entry.icon);
      expect(meta?.launch).toEqual({ kind: "route", route: entry.route });
    }
  });

  it("开发工作台与工作现场保持占位：没有落点，提供真实未接入原因", () => {
    const placeholders = minePlaceholderEntries();
    expect(placeholders.map((entry) => entry.label)).toEqual(["开发工作台", "工作现场"]);
    for (const entry of placeholders) {
      expect(entry.route).toBeUndefined();
      expect(entry.hint).toBeUndefined();
      expect(entry.unavailableReason?.trim()).toBeTruthy();
    }
  });

  it("占位入口不得是注册表里已可用的能力（防止占位再次过时）", () => {
    for (const entry of minePlaceholderEntries()) {
      const meta = entryById(entry.id);
      if (meta) {
        expect(meta.availability).toBe("unavailable");
        expect(entry.unavailableReason).toBe(meta.reason);
      }
    }
  });

  it("四个入口全部与注册表一致，不出现「已可用却标灰」或「不可用却可点」", () => {
    expect(WORKSPACE_MINE_ENTRIES).toHaveLength(4);
    for (const entry of WORKSPACE_MINE_ENTRIES) {
      expect(mineEntryMatchesRegistry(entry)).toBe(true);
    }
  });
  it("检测不可用入口被赋予假路由，以及过时的未接入解释", () => {
    const entry = minePlaceholderEntries().find((item) => item.id === "dev-workbench")!;
    expect(mineEntryMatchesRegistry({ ...entry, route: "remote_actions" })).toBe(false);
    expect(mineEntryMatchesRegistry({ ...entry, unavailableReason: "等待同步" })).toBe(false);
    const workflow = mineRealEntries().find((item) => item.id === "workflow")!;
    expect(workflow.hint).toBe(entryById("workflow")?.description);
  });
});
