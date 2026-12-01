//! 工作空间图标注册的覆盖度守卫（NAV-ICON-01…05）。
//!
//! 背景（2026-11-29）：分组图标表只登记了 5 个分组，小说实际有 9 个；二级模块表
//! 也不完整。侧栏 ≤128px 会隐藏文字，缺图标 + 隐藏文字 = 一个不可识别的空白按钮。
//! 这里用**注册表**（`WORKSPACE_PROFILES`）驱动覆盖率校验，不维护第二份模块清单：
//! 新增模块/分组而漏登记图标时，本文件直接失败。

import { describe, expect, it } from "vitest";
import AgentIcon from "../components/ui/AgentIcon";
import {
  LEGACY_SETTING_MODULE_IDS,
  WORKSPACE_PROFILES,
  type WorkspaceModuleId,
} from "../workspace/workspaceProfiles";
import {
  WORKSPACE_DEFAULT_ICON,
  WORKSPACE_MODULE_ICONS,
  WORKSPACE_NAV_GROUP_ICONS,
  workspaceModuleIcon,
  workspaceNavGroupIcon,
} from "./workspaceModuleIcons";

/** 全部 Profile 声明的模块 ID（从注册表推导，不写第二份清单）。 */
function registeredModuleIds(): WorkspaceModuleId[] {
  const ids = new Set<WorkspaceModuleId>();
  for (const profile of Object.values(WORKSPACE_PROFILES)) {
    for (const module of profile.modules) ids.add(module.id);
  }
  return [...ids];
}

/** 全部 Profile 声明的分组 ID。 */
function registeredGroupIds(): string[] {
  const ids = new Set<string>();
  for (const profile of Object.values(WORKSPACE_PROFILES)) {
    for (const group of profile.navGroups ?? []) ids.add(group.id);
  }
  return [...ids];
}

describe("工作空间图标注册表", () => {
  it("NAV-ICON-01：每个已注册模块都有显式图标（不是默认回退）", () => {
    const ids = registeredModuleIds();
    expect(ids.length).toBeGreaterThan(0);
    const missing = ids.filter((id) => !(id in WORKSPACE_MODULE_ICONS));
    expect(missing).toEqual([]);
    for (const id of ids) {
      const Icon = workspaceModuleIcon(id);
      expect(Icon, `模块 ${id} 解析不到图标`).not.toBe(WORKSPACE_DEFAULT_ICON);
    }
  });

  it("NAV-ICON-02：每个已注册分组都有显式图标（不是默认回退）", () => {
    const ids = registeredGroupIds();
    // 小说分组必须被覆盖到；如果这条断言失败，说明 Profile 已不再声明分组。
    expect(ids.length).toBeGreaterThanOrEqual(9);
    const missing = ids.filter((id) => !(id in WORKSPACE_NAV_GROUP_ICONS));
    expect(missing).toEqual([]);
    for (const id of ids) {
      expect(workspaceNavGroupIcon(id), `分组 ${id} 解析不到图标`).not.toBe(
        WORKSPACE_DEFAULT_ICON,
      );
    }
  });

  it("NAV-ICON-03：未知 / 空 ID 返回默认图标，解析函数不返回 null", () => {
    expect(workspaceModuleIcon("future-module")).toBe(WORKSPACE_DEFAULT_ICON);
    expect(workspaceModuleIcon(undefined)).toBe(WORKSPACE_DEFAULT_ICON);
    expect(workspaceModuleIcon(null)).toBe(WORKSPACE_DEFAULT_ICON);
    expect(workspaceModuleIcon("")).toBe(WORKSPACE_DEFAULT_ICON);
    expect(workspaceNavGroupIcon("future-group")).toBe(WORKSPACE_DEFAULT_ICON);
    expect(workspaceNavGroupIcon(undefined)).toBe(WORKSPACE_DEFAULT_ICON);
    // 默认图标本身必须是一个可渲染组件，不能是 undefined。
    expect(WORKSPACE_DEFAULT_ICON).toBeTruthy();
  });

  it("NAV-ICON-04：旧设定入口仍有图标（旧布局不会丢图标）", () => {
    for (const id of LEGACY_SETTING_MODULE_IDS) {
      expect(WORKSPACE_MODULE_ICONS[id], `旧入口 ${id} 缺图标`).toBeTruthy();
    }
  });

  it("NAV-ICON-05：模块图标表的键集合覆盖全部 Profile 模块与旧入口", () => {
    const keys = new Set(Object.keys(WORKSPACE_MODULE_ICONS));
    for (const id of registeredModuleIds()) {
      expect(keys.has(id), `图标表缺少 ${id}`).toBe(true);
    }
    for (const id of LEGACY_SETTING_MODULE_IDS) {
      expect(keys.has(id), `图标表缺少旧入口 ${id}`).toBe(true);
    }
    // 反向：表里不应出现未声明的垃圾键（拼错 ID 会被这条抓住）。
    const known = new Set<string>([...registeredModuleIds(), ...LEGACY_SETTING_MODULE_IDS]);
    const extra = [...keys].filter((key) => !known.has(key));
    expect(extra).toEqual([]);
  });

  it("NAV-ICON-06：开发工作空间的 Agent 模块复用全局 AgentIcon", () => {
    expect(WORKSPACE_MODULE_ICONS.agents).toBe(AgentIcon);
  });

  it("解析结果可直接渲染（组件或 forwardRef 对象）", () => {
    for (const id of registeredModuleIds()) {
      const Icon = workspaceModuleIcon(id);
      expect(["function", "object"]).toContain(typeof Icon);
    }
  });
});
