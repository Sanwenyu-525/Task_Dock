//! 胶囊「文件工作区」面板的目录来源。
//!
//! 为什么不能只读 `useFilesWorkspaceStore`：胶囊窗口（dock 窗口）从不挂载文件页，
//! 那个 store 里的 `pinnedDirs` / `recentDirs` 永远停在默认空数组；真值在设置键
//! `file_workspace_layouts.states[<scope>]` 里，由工作台窗口写入。面板每次展开都会
//! 重新挂载，因此在这里按设置快照现算一次即可，不新增跨窗口协议。
//!
//! 取值顺序（去重、保序）：固定目录 → 最近目录 → 当前打开的分栏标签目录。
//! 第三档是兜底：旧现场可能还没写过 `recentDirs`，但分栏里明明开着目录，
//! 面板不该显示「还没有收藏或打开过目录」。

import {
  GLOBAL_STATE_KEY,
  MAX_PINNED_DIRS,
  MAX_RECENT_DIRS,
  type FilesWorkspacePersisted,
  type PersistedState,
} from "./persist";

export interface CapsuleDirs {
  pinned: string[];
  recent: string[];
}

/** 作用域顺序：当前项目优先，其次是常驻的 `global`，最后是其余项目（保序）。 */
function scopeOrder(persisted: FilesWorkspacePersisted, preferredKey: string): PersistedState[] {
  const keys = [preferredKey, GLOBAL_STATE_KEY, ...Object.keys(persisted.states)];
  const seen = new Set<string>();
  const out: PersistedState[] = [];
  for (const key of keys) {
    if (seen.has(key)) continue;
    seen.add(key);
    const state = persisted.states[key];
    if (state) out.push(state);
  }
  return out;
}

export function collectCapsuleDirs(
  persisted: FilesWorkspacePersisted | null,
  preferredKey: string = GLOBAL_STATE_KEY,
): CapsuleDirs {
  if (!persisted) return { pinned: [], recent: [] };
  const scopes = scopeOrder(persisted, preferredKey);

  const pinned: string[] = [];
  const pinnedSet = new Set<string>();
  for (const scope of scopes) {
    for (const path of scope.pinnedDirs ?? []) {
      if (!path || pinnedSet.has(path)) continue;
      pinnedSet.add(path);
      pinned.push(path);
    }
  }

  const recent: string[] = [];
  const recentSet = new Set<string>();
  const pushRecent = (path: string | undefined) => {
    if (!path || pinnedSet.has(path) || recentSet.has(path)) return;
    if (recent.length >= MAX_RECENT_DIRS) return;
    recentSet.add(path);
    recent.push(path);
  };

  for (const scope of scopes) {
    for (const path of scope.recentDirs ?? []) pushRecent(path);
  }
  // 兜底：分栏里开着的目录（活动标签优先，符合「最近用的在最前」）。
  for (const scope of scopes) {
    for (const pane of scope.panes ?? []) {
      const active = pane.tabs.find((tab) => tab.tabId === pane.activeTabId);
      if (active) pushRecent(active.path);
      for (const tab of pane.tabs) pushRecent(tab.path);
    }
  }

  return { pinned: pinned.slice(0, MAX_PINNED_DIRS), recent };
}