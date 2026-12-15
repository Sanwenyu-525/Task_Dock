/**
 * @vitest-environment node
 */
//! 胶囊目录取自设置快照的规则（胶囊窗口没有 hydrate 过文件页 store）：
//! 1. 固定目录优先，且不会在「最近」里重复出现；
//! 2. `recentDirs` 为空时，用分栏里开着的目录兜底（活动标签在前）；
//! 3. 当前项目作用域优先，其次 `global`，再退到其余项目；
//! 4. 空快照 / null 快照都返回空数组，不抛错。

import { describe, expect, it } from "vitest";

import { collectCapsuleDirs } from "./capsuleDirs";
import type { FilesWorkspacePersisted, PersistedPane, PersistedState } from "./persist";
import { GLOBAL_STATE_KEY } from "./persist";

function pane(activeTabId: string, paths: string[]): PersistedPane {
  return {
    paneId: "pane-1",
    activeTabId,
    tabs: paths.map((path, i) => ({ tabId: `tab-${i}`, path }) as PersistedPane["tabs"][number]),
  };
}

function state(partial: Partial<PersistedState>): PersistedState {
  return {
    tree: { kind: "pane", paneId: "pane-1" } as unknown as PersistedState["tree"],
    panes: [],
    activePaneId: "pane-1",
    ...partial,
  };
}

function persisted(states: Record<string, PersistedState>): FilesWorkspacePersisted {
  return { version: 1, states, templates: [], recentTemplates: [] };
}

describe("collectCapsuleDirs", () => {
  it("固定目录在前，且不在最近里重复", () => {
    const out = collectCapsuleDirs(
      persisted({
        [GLOBAL_STATE_KEY]: state({
          pinnedDirs: ["D:\\Work\\TaskDock"],
          recentDirs: ["D:\\Work\\TaskDock", "C:\\Users\\ASUS\\Downloads"],
        }),
      }),
    );
    expect(out.pinned).toEqual(["D:\\Work\\TaskDock"]);
    expect(out.recent).toEqual(["C:\\Users\\ASUS\\Downloads"]);
  });

  it("recentDirs 为空时用分栏里开着的目录兜底，活动标签排在前面", () => {
    const out = collectCapsuleDirs(
      persisted({
        [GLOBAL_STATE_KEY]: state({
          recentDirs: [],
          panes: [pane("tab-1", ["D:\\A", "D:\\B"])],
        }),
      }),
    );
    expect(out.recent).toEqual(["D:\\B", "D:\\A"]);
  });

  it("当前项目作用域优先于 global", () => {
    const out = collectCapsuleDirs(
      persisted({
        [GLOBAL_STATE_KEY]: state({ recentDirs: ["D:\\Global"] }),
        "project:p1": state({ recentDirs: ["D:\\Project"] }),
      }),
      "project:p1",
    );
    expect(out.recent).toEqual(["D:\\Project", "D:\\Global"]);
  });

  it("空快照与 null 都返回空数组", () => {
    expect(collectCapsuleDirs(null)).toEqual({ pinned: [], recent: [] });
    expect(collectCapsuleDirs(persisted({}))).toEqual({ pinned: [], recent: [] });
  });
});