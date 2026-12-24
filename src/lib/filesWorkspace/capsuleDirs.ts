//! 胶囊「文件工作区」面板的目录来源。
//!
//! 为什么不能只读 `useFilesWorkspaceStore`：胶囊窗口（dock 窗口）从不挂载文件页，
//! 那个 store 里的 `pinnedDirs` / `recentDirs` 永远停在默认空数组；真值在设置键
//! `file_workspace_layouts.states[<scope>]` 里，由工作台窗口写入。面板每次展开都会
//! 重新挂载，因此在这里按设置快照现算一次即可，不新增跨窗口协议。
//!
//! 取值顺序（去重、保序）：首页目录 → 最近目录 → 当前打开的分栏标签目录。
//! 第三档是兜底：旧现场可能还没写过 `recentDirs`，但分栏里明明开着目录，
//! 面板不该显示「还没有目录」。
//! 首页目录分区与目录一并跨 scope 合并：分区内目录只保留存在于合并后 `pinned` 的路径，
//! 且同一目录只归属最先出现的分区（避免脏数据造成重复卡片）。

import {
  GLOBAL_STATE_KEY,
  MAX_DIR_SECTIONS,
  MAX_PINNED_DIRS,
  MAX_RECENT_DIRS,
  type FilesWorkspacePersisted,
  type HomeDirSection,
  type PersistedState,
} from "./persist";

export interface CapsuleDirs {
  pinned: string[];
  sections: HomeDirSection[];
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
  if (!persisted) return { pinned: [], sections: [], recent: [] };
  const scopes = scopeOrder(persisted, preferredKey);

  const pinned: string[] = [];
  const pinnedKeys = new Set<string>();
  for (const scope of scopes) {
    if (!Array.isArray(scope.pinnedDirs)) continue;
    for (const path of scope.pinnedDirs) {
      if (typeof path !== "string" || !path) continue;
      const key = path.toLowerCase();
      if (pinnedKeys.has(key)) continue;
      pinnedKeys.add(key);
      pinned.push(path);
    }
  }

  const recent: string[] = [];
  const recentSet = new Set<string>();
  const pushRecent = (path: string | undefined) => {
    if (typeof path !== "string" || !path) return;
    const key = path.toLowerCase();
    if (pinnedKeys.has(key) || recentSet.has(key)) return;
    if (recent.length >= MAX_RECENT_DIRS) return;
    recentSet.add(key);
    recent.push(path);
  };

  for (const scope of scopes) {
    if (!Array.isArray(scope.recentDirs)) continue;
    for (const path of scope.recentDirs) pushRecent(path);
  }
  // 兜底：分栏里开着的目录（活动标签优先，符合「最近用的在最前」）。
  for (const scope of scopes) {
    if (!Array.isArray(scope.panes)) continue;
    for (const pane of scope.panes) {
      if (!pane || typeof pane !== "object" || !Array.isArray(pane.tabs)) continue;
      const active = pane.tabs.find((tab) => tab.tabId === pane.activeTabId);
      if (active) pushRecent(active.path);
      for (const tab of pane.tabs) pushRecent(tab.path);
    }
  }

  const boundedPinned = pinned.slice(0, MAX_PINNED_DIRS);
  const pinnedByKey = new Map(boundedPinned.map((path) => [path.toLowerCase(), path]));
  const sections: HomeDirSection[] = [];
  const seenSectionIds = new Set<string>();
  const claimedDirs = new Set<string>();
  for (const scope of scopes) {
    if (!Array.isArray(scope.dirSections)) continue;
    for (const section of scope.dirSections) {
      if (sections.length >= MAX_DIR_SECTIONS) break;
      if (!section || typeof section !== "object") continue;
      if (typeof section.id !== "string" || !section.id || seenSectionIds.has(section.id)) continue;
      const sectionName = typeof section.name === "string" ? section.name.trim() : "";
      if (!sectionName) continue;
      const dirs: string[] = [];
      if (Array.isArray(section.dirs)) {
        for (const path of section.dirs) {
          if (typeof path !== "string" || !path) continue;
          const key = path.toLowerCase();
          const canonical = pinnedByKey.get(key);
          if (!canonical || claimedDirs.has(key)) continue;
          claimedDirs.add(key);
          dirs.push(canonical);
        }
      }
      seenSectionIds.add(section.id);
      sections.push({
        id: section.id,
        name: sectionName,
        collapsed: section.collapsed === true,
        dirs,
      });
    }
  }
  return { pinned: boundedPinned, sections, recent };
}