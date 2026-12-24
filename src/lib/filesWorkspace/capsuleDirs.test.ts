/**
 * @vitest-environment node
 */
//! 胶囊目录取自设置快照的规则（胶囊窗口没有 hydrate 过文件页 store）：
//! 1. 首页目录优先，且不会在「最近」里重复出现；
//! 2. 首页目录分区随 pinned 合并并过滤非法成员；
//! 3. `recentDirs` 为空时，用分栏里开着的目录兜底（活动标签在前）；
//! 4. 当前项目作用域优先，其次 `global`，再退到其余项目；
//! 5. 空快照 / null 快照都返回空数组，不抛错。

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
    expect(collectCapsuleDirs(null)).toEqual({ pinned: [], sections: [], recent: [] });
    expect(collectCapsuleDirs(persisted({}))).toEqual({ pinned: [], sections: [], recent: [] });
  });

  it("首页目录分区随 pinned 合并：过滤非法成员/仅保留首个归属，空分区保留", () => {
    const out = collectCapsuleDirs(
      persisted({
        [GLOBAL_STATE_KEY]: state({
          pinnedDirs: ["D:\\Work", "D:\\Docs"],
          dirSections: [
            { id: "sec-1", name: "工作", collapsed: false, dirs: ["D:\\Work", "D:\\Ghost"] },
            { id: "sec-2", name: "空分区", collapsed: true, dirs: [] },
            { id: "sec-3", name: "重复", collapsed: false, dirs: ["D:\\Work", "D:\\Docs"] },
          ],
          recentDirs: ["D:\\Work", "D:\\Recent"],
        }),
      }),
    );
    expect(out.pinned).toEqual(["D:\\Work", "D:\\Docs"]);
    expect(out.sections).toEqual([
      { id: "sec-1", name: "工作", collapsed: false, dirs: ["D:\\Work"] },
      { id: "sec-2", name: "空分区", collapsed: true, dirs: [] },
      { id: "sec-3", name: "重复", collapsed: false, dirs: ["D:\\Docs"] },
    ]);
    expect(out.recent).toEqual(["D:\\Recent"]);
  });

  it("畸形/旧快照字段不抛错：pinned/sections/recent/panes 非数组、分区缺 dirs、重复路径大小写", () => {
    const raw = {
      version: 1,
      templates: [],
      recentTemplates: [],
      states: {
        global: {
          tree: { kind: "pane", paneId: "pane-1" },
          panes: [null, { paneId: "pane-1", activeTabId: "x", tabs: "bad" }],
          activePaneId: "pane-1",
          pinnedDirs: ["D:\\Work", "d:\\work", "D:\\Docs", 42],
          recentDirs: "not-array",
          dirSections: [
            null,
            { id: "bad-id", name: "", dirs: [] },
            { id: "sec-1", name: "缺 dirs", collapsed: false },
            { id: "sec-2", name: " 有效分区 ", collapsed: "yes", dirs: [null, "D:\\Work", "d:\\work", "D:\\Ghost"] },
            { id: "sec-2", name: "重复 id", collapsed: false, dirs: ["D:\\Docs"] },
          ],
        },
        "project:p1": {
          tree: { kind: "pane", paneId: "p1" },
          panes: [],
          activePaneId: "p1",
          pinnedDirs: "bad",
          recentDirs: [null, "D:\\Recent", "D:\\Recent"],
          dirSections: "bad",
        },
      },
    } as unknown as FilesWorkspacePersisted;
    expect(() => collectCapsuleDirs(raw, "project:p1")).not.toThrow();
    const out = collectCapsuleDirs(raw, "project:p1");
    expect(out.pinned).toEqual(["D:\\Work", "D:\\Docs"]);
    expect(out.recent).toEqual(["D:\\Recent"]);
    expect(out.sections).toEqual([
      { id: "sec-1", name: "缺 dirs", collapsed: false, dirs: [] },
      { id: "sec-2", name: "有效分区", collapsed: false, dirs: ["D:\\Work"] },
    ]);
  });
});