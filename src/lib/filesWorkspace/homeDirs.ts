//! 首页目录规则和设置快照操作。窗口现场由 services/filesWorkspace/homeDirs 协调。

import {
  GLOBAL_STATE_KEY,
  MAX_PINNED_DIRS,
  MAX_RECENT_DIRS,
  persistFilesWorkspace,
  readFilesWorkspacePersisted,
  type FilesWorkspacePersisted,
  type HomeDirSection,
  type PersistedState,
} from "./persist";
import { collectCapsuleDirs } from "./capsuleDirs";
import { samePath } from "./pathUtils";
import type { SplitNode } from "./model";

export interface HomeDirsState {
  pinned: string[];
  sections: HomeDirSection[];
  recent: string[];
}

const EMPTY_HOME_DIRS: HomeDirsState = { pinned: [], sections: [], recent: [] };

/** 单窗格默认树（与 `model.defaultTree()` 同形，这里内联避免反向依赖）。 */
function defaultPaneTree(): SplitNode {
  return { type: "pane", paneId: "pane-1" };
}

/**
 * 取（必要时新建）全局 scope 态。
 * 陷阱：`normalizeState` 会丢弃没有合法 tree 的 state——把目录写进一个空壳 scope，
 * 下次读取就被静默丢掉。新建态必须自带合法 tree + 空 panes。
 */
function ensureGlobalState(states: Record<string, PersistedState>): PersistedState {
  const existing = states[GLOBAL_STATE_KEY];
  if (existing) return existing;
  return {
    tree: defaultPaneTree(),
    panes: [],
    activePaneId: "pane-1",
    pinnedDirs: [],
    dirSections: [],
    recentDirs: [],
  };
}

/** 读设置快照里的首页目录/分区/最近（按 `collectCapsuleDirs` 口径合并各 scope）。 */
export function readSettingsHomeDirs(): HomeDirsState {
  const persisted = readFilesWorkspacePersisted();
  return persisted ? collectCapsuleDirs(persisted) : EMPTY_HOME_DIRS;
}

/** 同窗口 store 是否持有可用的目录列表（已 hydrate 或以 store 数据为准）。 */
export function storeHoldsDirs(
  hydrated: boolean,
  pinned: string[],
  recent: string[],
  sections: HomeDirSection[],
): boolean {
  return hydrated || pinned.length > 0 || recent.length > 0 || sections.length > 0;
}

export function safeArray<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

// ── 纯变更函数（store 镜像与设置快照两条路径共用同一套去重/上限口径）──

export const withoutPath = (list: string[], target: string): string[] =>
  list.filter((p) => !samePath(p, target));

export const addPinnedPath = (pinned: string[], target: string): string[] =>
  pinned.some((p) => samePath(p, target))
    ? pinned
    : [target, ...pinned].slice(0, MAX_PINNED_DIRS);

export const addRecentPath = (recent: string[], target: string): string[] =>
  [target, ...withoutPath(recent, target)].slice(0, MAX_RECENT_DIRS);

export const sameList = (a: string[], b: string[]): boolean =>
  a === b || (a.length === b.length && a.every((item, index) => item === b[index]));

const sameSections = (a: HomeDirSection[], b: HomeDirSection[]): boolean => {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every(
    (s, i) =>
      s.id === b[i].id &&
      s.name === b[i].name &&
      s.collapsed === b[i].collapsed &&
      sameList(s.dirs, b[i].dirs),
  );
};

export const sameHome = (a: HomeDirsState, b: HomeDirsState): boolean =>
  sameList(a.pinned, b.pinned) &&
  sameList(a.recent, b.recent) &&
  sameSections(a.sections, b.sections);

/** 分区内的目录必须留在当前 pinned 列表里；顺序不变，无效/重复成员被清理。 */
export function pruneSections(
  sections: HomeDirSection[],
  pinned: string[],
): HomeDirSection[] {
  const pinnedByKey = new Map(pinned.map((path) => [path.toLowerCase(), path]));
  const claimed = new Set<string>();
  let changed = false;
  const out = sections.map((section) => {
    const dirs: string[] = [];
    for (const path of section.dirs) {
      const key = path.toLowerCase();
      const canonical = pinnedByKey.get(key);
      if (!canonical || claimed.has(key)) {
        changed = true;
        continue;
      }
      claimed.add(key);
      dirs.push(canonical);
    }
    return dirs.length === section.dirs.length && dirs.every((p, i) => p === section.dirs[i])
      ? section
      : { ...section, dirs };
  });
  return changed ? out : sections;
}

/** 从所有分区里摘掉目标目录；目标不在任何分区时返回原引用。 */
export function stripPathFromSections(
  sections: HomeDirSection[],
  target: string,
): HomeDirSection[] {
  let changed = false;
  const out = sections.map((section) => {
    if (!section.dirs.some((p) => samePath(p, target))) return section;
    changed = true;
    return { ...section, dirs: withoutPath(section.dirs, target) };
  });
  return changed ? out : sections;
}

export function stateHome(state: PersistedState): HomeDirsState {
  return {
    pinned: state.pinnedDirs ?? [],
    sections: state.dirSections ?? [],
    recent: state.recentDirs ?? [],
  };
}

export function createSectionId(existing: HomeDirSection[]): string {
  const base = `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let id = base;
  let suffix = 1;
  while (existing.some((section) => section.id === id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

export type DirMutation = (current: HomeDirsState) => HomeDirsState;

/** store 未 hydrate：只读-改-写设置键（collection 合并口径见 `collectCapsuleDirs`）。 */
export async function commitThroughSettings(
  mutate: (current: FilesWorkspacePersisted) => FilesWorkspacePersisted,
): Promise<void> {
  await persistFilesWorkspace(mutate, GLOBAL_STATE_KEY);
}

/** 在设置键里改 global scope（不存在则新建合法态）。 */
export function mutateGlobalState(
  current: FilesWorkspacePersisted,
  edit: (state: PersistedState) => PersistedState | null,
): FilesWorkspacePersisted {
  const states = { ...current.states };
  const state = ensureGlobalState(states);
  const next = edit(state);
  if (!next) return current;
  states[GLOBAL_STATE_KEY] = next;
  return { ...current, states };
}

/** 在设置键里找到第一条命中 target 的 scope（global 优先，保序），并就地改写。 */
export function mutateHitScope(
  current: FilesWorkspacePersisted,
  target: string,
  edit: (state: PersistedState, inPinned: boolean) => PersistedState,
): FilesWorkspacePersisted {
  const states = { ...current.states };
  const order = [GLOBAL_STATE_KEY, ...Object.keys(states)];
  for (const key of order) {
    const state = states[key];
    if (!state) continue;
    const pinned = (state.pinnedDirs ?? []).some((p) => samePath(p, target));
    const recent = (state.recentDirs ?? []).some((p) => samePath(p, target));
    const inSection = (state.dirSections ?? []).some((s) =>
      s.dirs.some((p) => samePath(p, target)),
    );
    if (!pinned && !recent && !inSection) continue;
    states[key] = edit(state, pinned);
    return { ...current, states };
  }
  return current;
}

/** 把目标目录分配到指定分区；`sectionId = null` 表示移出分区（回到未分区）。 */
export function assignDirToSection(
  home: HomeDirsState,
  target: string,
  sectionId: string | null,
): HomeDirsState | null {
  const canonical = home.pinned.find((p) => samePath(p, target));
  if (!canonical) return null;
  if (sectionId !== null && !home.sections.some((s) => s.id === sectionId)) return null;
  const sections = home.sections.map((section) => {
    if (sectionId !== null && section.id === sectionId) {
      if (section.dirs.some((p) => samePath(p, canonical))) return section;
      return { ...section, dirs: [...section.dirs, canonical] };
    }
    if (!section.dirs.some((p) => samePath(p, canonical))) return section;
    return { ...section, dirs: withoutPath(section.dirs, canonical) };
  });
  if (sameSections(sections, home.sections)) return home;
  return { ...home, sections };
}
