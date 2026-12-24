//! 「首页目录 / 分区 / 最近」目录的唯一数据源与唯一写入口（胶囊首页 ⇄ 完整页文件工作区）。
//!
//! 数据源（只有一个）：设置键 `file_workspace_layouts` 的
//! `states[*].pinnedDirs / dirSections / recentDirs`。
//! - `pinnedDirs` 字段名沿用历史以兼容旧数据，语义是「首页新增的目录」，不再叫收藏。
//! - `dirSections` 是首页目录分区（自定义命名/顺序/折叠/成员）；分区内的目录仍是
//!   `pinnedDirs` 的子集，未分区的目录在胶囊首页顶部以快捷 chip 呈现。
//! - 同窗口 `useFilesWorkspaceStore` 已 hydrate（完整页挂载）或已持有目录列表时，
//!   store 的 `pinnedDirs / dirSections / recentDirs` 就是这份数据在活跃 scope 上的
//!   **即时镜像**：读写都以它为准，不再回退设置快照——否则刚移除的目录会从旧快照里"复活"。
//! - 未 hydrate（胶囊独立窗口 / 测试）时，读设置快照 `collectCapsuleDirs`。
//!
//! 写入口（只有一套）：目录用 `addPinnedDir / removeHomeDir / togglePinnedDir`，
//! 分区用 `createDirSection / renameDirSection / deleteDirSection / moveDirSection /
//! setDirSectionCollapsed / moveDirToSection`，最近用 `recordRecentDir / clearRecentDirs`。
//! 胶囊首页与完整页共用：
//! - store 可用时：先同步改 store（两侧订阅者同一帧刷新 → 双向即时同步），
//!   再立刻按 store 的完整快照写盘（不等 600ms 防抖）；写盘失败回滚内存并抛错；
//! - store 未 hydrate 时：只改设置键（绝不用未 hydrate 的空现场 snapshot 覆盖工作台状态）。

import { useMemo } from "react";
import {
  GLOBAL_STATE_KEY,
  MAX_DIR_SECTIONS,
  MAX_PINNED_DIRS,
  MAX_RECENT_DIRS,
  normalizeDirSectionName,
  persistFilesWorkspace,
  readFilesWorkspacePersisted,
  type FilesWorkspacePersisted,
  type HomeDirSection,
  type PersistedState,
} from "./persist";
import { collectCapsuleDirs } from "./capsuleDirs";
import { normalizePath, samePath } from "./pathUtils";
import type { SplitNode } from "./model";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";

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
function readSettingsHomeDirs(): HomeDirsState {
  const persisted = readFilesWorkspacePersisted();
  return persisted ? collectCapsuleDirs(persisted) : EMPTY_HOME_DIRS;
}

/** 同窗口 store 是否持有可用的目录列表（已 hydrate 或以 store 数据为准）。 */
function storeHoldsDirs(
  hydrated: boolean,
  pinned: string[],
  recent: string[],
  sections: HomeDirSection[],
): boolean {
  return hydrated || pinned.length > 0 || recent.length > 0 || sections.length > 0;
}

function safeArray<T>(raw: unknown): T[] {
  return Array.isArray(raw) ? (raw as T[]) : [];
}

/** 命令式读当前首页目录/分区/最近（单一数据源）。 */
export function readHomeDirs(): HomeDirsState {
  const s = useFilesWorkspaceStore.getState();
  const sections = safeArray<HomeDirSection>(s.dirSections);
  const pinned = safeArray<string>(s.pinnedDirs);
  const recent = safeArray<string>(s.recentDirs);
  if (storeHoldsDirs(s.hydrated, pinned, recent, sections)) {
    return { pinned, sections, recent };
  }
  return readSettingsHomeDirs();
}

/** 胶囊首页与完整页共用的响应式读取（单一数据源）。 */
export function useHomeDirs(): HomeDirsState {
  const hydrated = useFilesWorkspaceStore((s) => s.hydrated);
  const storePinned = useFilesWorkspaceStore((s) => s.pinnedDirs);
  const storeSections = useFilesWorkspaceStore((s) => s.dirSections);
  const storeRecent = useFilesWorkspaceStore((s) => s.recentDirs);
  // 设置变化（未 hydrate 路径的真值）驱动重算。
  const settings = useSettingsStore((s) => s.settings);
  return useMemo(() => {
    const sections = safeArray<HomeDirSection>(storeSections);
    const pinned = safeArray<string>(storePinned);
    const recent = safeArray<string>(storeRecent);
    if (storeHoldsDirs(hydrated, pinned, recent, sections)) {
      return { pinned, sections, recent };
    }
    void settings;
    return readSettingsHomeDirs();
  }, [hydrated, storePinned, storeSections, storeRecent, settings]);
}

// ── 纯变更函数（store 镜像与设置快照两条路径共用同一套去重/上限口径）──

const withoutPath = (list: string[], target: string): string[] =>
  list.filter((p) => !samePath(p, target));

const addPinnedPath = (pinned: string[], target: string): string[] =>
  pinned.some((p) => samePath(p, target))
    ? pinned
    : [target, ...pinned].slice(0, MAX_PINNED_DIRS);

const addRecentPath = (recent: string[], target: string): string[] =>
  [target, ...withoutPath(recent, target)].slice(0, MAX_RECENT_DIRS);

const sameList = (a: string[], b: string[]): boolean =>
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

const sameHome = (a: HomeDirsState, b: HomeDirsState): boolean =>
  sameList(a.pinned, b.pinned) &&
  sameList(a.recent, b.recent) &&
  sameSections(a.sections, b.sections);

/** 分区内的目录必须留在当前 pinned 列表里；顺序不变，无效/重复成员被清理。 */
function pruneSections(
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
function stripPathFromSections(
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

function stateHome(state: PersistedState): HomeDirsState {
  return {
    pinned: state.pinnedDirs ?? [],
    sections: state.dirSections ?? [],
    recent: state.recentDirs ?? [],
  };
}

function createSectionId(existing: HomeDirSection[]): string {
  const base = `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  let id = base;
  let suffix = 1;
  while (existing.some((section) => section.id === id)) {
    id = `${base}-${suffix}`;
    suffix += 1;
  }
  return id;
}

type DirMutation = (current: HomeDirsState) => HomeDirsState;

/**
 * store 可用时的提交：同步改 store（两侧同一帧刷新）→ 立刻写入完整快照 → 失败回滚并抛错。
 * 返回 false 表示无变化（不产生多余写盘）。
 */
async function commitThroughStore(mutate: DirMutation): Promise<boolean> {
  const store = useFilesWorkspaceStore.getState();
  const before: HomeDirsState = {
    pinned: store.pinnedDirs,
    sections: store.dirSections ?? [],
    recent: store.recentDirs,
  };
  const next = mutate(before);
  if (sameHome(next, before)) return false;
  useFilesWorkspaceStore.setState({
    pinnedDirs: next.pinned,
    recentDirs: next.recent,
    dirSections: next.sections,
  });
  try {
    const snap = useFilesWorkspaceStore.getState().snapshot();
    await persistFilesWorkspace((current) => {
      // 与 store 的 writeSnapshot 同序：活跃键移到末尾（LRU），写完整快照。
      const states = { ...current.states };
      delete states[snap.stateKeyRef];
      states[snap.stateKeyRef] = snap.stateData;
      return { ...current, states };
    }, snap.stateKeyRef);
  } catch (error) {
    useFilesWorkspaceStore.setState({
      pinnedDirs: before.pinned,
      recentDirs: before.recent,
      dirSections: before.sections,
    });
    throw error;
  }
  return true;
}

/** store 未 hydrate：只读-改-写设置键（collection 合并口径见 `collectCapsuleDirs`）。 */
async function commitThroughSettings(
  mutate: (current: FilesWorkspacePersisted) => FilesWorkspacePersisted,
): Promise<void> {
  await persistFilesWorkspace(mutate, GLOBAL_STATE_KEY);
}

/** 在设置键里改 global scope（不存在则新建合法态）。 */
function mutateGlobalState(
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
function mutateHitScope(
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

function storeActive(): boolean {
  const s = useFilesWorkspaceStore.getState();
  return storeHoldsDirs(s.hydrated, s.pinnedDirs, s.recentDirs, s.dirSections ?? []);
}

/** 把目录加入首页（已存在则不重复写入）。 */
export async function addPinnedDir(rawPath: string): Promise<boolean> {
  const target = normalizePath(rawPath);
  if (!target) return false;
  if (storeActive()) {
    return commitThroughStore((cur) => {
      const pinned = addPinnedPath(cur.pinned, target);
      if (pinned === cur.pinned) return cur;
      return {
        pinned,
        sections: pruneSections(cur.sections, pinned),
        recent: cur.recent,
      };
    });
  }
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      const pinnedDirs = state.pinnedDirs ?? [];
      if (pinnedDirs.some((p) => samePath(p, target))) return null;
      changed = true;
      const pinned = [target, ...pinnedDirs].slice(0, MAX_PINNED_DIRS);
      return {
        ...state,
        pinnedDirs: pinned,
        dirSections: pruneSections(state.dirSections ?? [], pinned),
      };
    }),
  );
  return changed;
}

/** 完整页「固定/取消固定」切换：已在首页目录则移除，否则加入首页目录。 */
export async function togglePinnedDir(rawPath: string): Promise<void> {
  const target = normalizePath(rawPath);
  if (!target) return;
  if (storeActive()) {
    await commitThroughStore((cur) => {
      const exists = cur.pinned.some((p) => samePath(p, target));
      if (exists) {
        const pinned = withoutPath(cur.pinned, target);
        return {
          pinned,
          sections: stripPathFromSections(cur.sections, target),
          recent: cur.recent,
        };
      }
      const pinned = addPinnedPath(cur.pinned, target);
      return {
        pinned,
        sections: pruneSections(cur.sections, pinned),
        recent: cur.recent,
      };
    });
    return;
  }
  await commitThroughSettings((current) => {
    const states = { ...current.states };
    const order = [GLOBAL_STATE_KEY, ...Object.keys(states)];
    for (const key of order) {
      const state = states[key];
      if (!state) continue;
      if ((state.pinnedDirs ?? []).some((p) => samePath(p, target))) {
        states[key] = {
          ...state,
          pinnedDirs: withoutPath(state.pinnedDirs ?? [], target),
          dirSections: stripPathFromSections(state.dirSections ?? [], target),
        };
        return { ...current, states };
      }
    }
    return mutateGlobalState(current, (g) => {
      const pinned = addPinnedPath(g.pinnedDirs ?? [], target);
      return {
        ...g,
        pinnedDirs: pinned,
        dirSections: pruneSections(g.dirSections ?? [], pinned),
      };
    });
  });
}

/**
 * 胶囊首页「移除」：首页目录行从 pinnedDirs 移除（同时清掉分区归属）；
 * 仅在最近里的行从 `recentDirs` 移除。只改列表数据，不碰磁盘。
 */
export async function removeHomeDir(rawPath: string): Promise<boolean> {
  const target = normalizePath(rawPath);
  if (!target) return false;
  if (storeActive()) {
    return commitThroughStore((cur) => {
      if (cur.pinned.some((p) => samePath(p, target))) {
        return {
          pinned: withoutPath(cur.pinned, target),
          sections: stripPathFromSections(cur.sections, target),
          recent: cur.recent,
        };
      }
      if (cur.recent.some((p) => samePath(p, target))) {
        return {
          pinned: cur.pinned,
          sections: cur.sections,
          recent: withoutPath(cur.recent, target),
        };
      }
      return cur;
    });
  }
  let changed = false;
  await commitThroughSettings((current) =>
    mutateHitScope(current, target, (state, inPinned) => {
      changed = true;
      if (inPinned) {
        return {
          ...state,
          pinnedDirs: withoutPath(state.pinnedDirs ?? [], target),
          dirSections: stripPathFromSections(state.dirSections ?? [], target),
        };
      }
      return {
        ...state,
        recentDirs: withoutPath(state.recentDirs ?? [], target),
        // 历史脏数据里可能只挂在分区、不在 pinned：一并摘掉，保持成员引用完整。
        dirSections: stripPathFromSections(state.dirSections ?? [], target),
      };
    }),
  );
  return changed;
}

/** 记录最近访问目录（置顶去重，有界）。 */
export async function recordRecentDir(rawPath: string): Promise<void> {
  const target = normalizePath(rawPath);
  if (!target) return;
  if (storeActive()) {
    await commitThroughStore((cur) => {
      const recent = addRecentPath(cur.recent, target);
      if (sameList(recent, cur.recent)) return cur;
      return { pinned: cur.pinned, sections: cur.sections, recent };
    });
    return;
  }
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => ({
      ...state,
      recentDirs: addRecentPath(state.recentDirs ?? [], target),
    })),
  );
}

/** 清空最近目录（首页目录与分区不受影响）。 */
export async function clearRecentDirs(): Promise<void> {
  if (storeActive()) {
    await commitThroughStore((cur) =>
      cur.recent.length === 0
        ? cur
        : { pinned: cur.pinned, sections: cur.sections, recent: [] },
    );
    return;
  }
  await commitThroughSettings((current) => {
    const states = { ...current.states };
    let changed = false;
    for (const key of Object.keys(states)) {
      const state = states[key];
      if (!state || (state.recentDirs ?? []).length === 0) continue;
      states[key] = { ...state, recentDirs: [] };
      changed = true;
    }
    return changed ? { ...current, states } : current;
  });
}

// ── 目录分区（同一持久化结构：states[*].dirSections，与目录同处写入）──

/** 把目标目录分配到指定分区；`sectionId = null` 表示移出分区（回到未分区）。 */
function assignDirToSection(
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

/**
 * 新建分区（可选：创建后立即把 `initialPath` 移入该分区）。
 * 返回 null 表示名称非法 / 重名 / 达到数量上限 / 目标分区无效，不产生写入。
 * 名称与唯一性由调用方先校验并提示，这里再兜一层并发/脏数据保护。
 */
export async function createDirSection(
  rawName: string,
  initialPath?: string,
): Promise<HomeDirSection | null> {
  const name = normalizeDirSectionName(rawName);
  if (!name) return null;
  const target = initialPath ? normalizePath(initialPath) : "";
  // 用可变容器承载闭包里新建的分区，避免 TS 把 `let created = null` 的控制流收窄成 never。
  const outcome: { section?: HomeDirSection } = {};
  const mutate = (home: HomeDirsState): HomeDirsState => {
    if (home.sections.length >= MAX_DIR_SECTIONS) return home;
    if (home.sections.some((s) => s.name.toLowerCase() === name.toLowerCase())) return home;
    let pinned = home.pinned;
    let member: string | null = null;
    if (target) {
      const existing = pinned.find((p) => samePath(p, target));
      if (existing) {
        member = existing;
      } else {
        pinned = addPinnedPath(pinned, target);
        member = pinned[0] ?? null;
      }
    }
    let sections = home.sections;
    if (member) {
      sections = sections.map((section) =>
        section.dirs.some((p) => samePath(p, member!))
          ? { ...section, dirs: withoutPath(section.dirs, member!) }
          : section,
      );
    }
    const section: HomeDirSection = {
      id: createSectionId(sections),
      name,
      collapsed: false,
      dirs: member ? [member] : [],
    };
    outcome.section = section;
    const nextSections = pruneSections([...sections, section], pinned);
    return { pinned, sections: nextSections, recent: home.recent };
  };

  if (storeActive()) {
    await commitThroughStore(mutate);
    const done = outcome.section;
    return done ? { ...done, dirs: [...done.dirs] } : null;
  }
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      // 未 hydrate 的胶囊窗口只写 global scope；若目标目录只在项目 scope 里，
      // 先补进 global.pinnedDirs，保证 normalizeState 的成员引用校验不会丢弃分区成员。
      let home = stateHome(state);
      if (target && !home.pinned.some((p) => samePath(p, target))) {
        home = { ...home, pinned: addPinnedPath(home.pinned, target) };
      }
      const next = mutate(home);
      if (!outcome.section || next === home) return null;
      return {
        ...state,
        pinnedDirs: next.pinned,
        dirSections: pruneSections(next.sections, next.pinned),
      };
    }),
  );
  const done = outcome.section;
  return done ? { ...done, dirs: [...done.dirs] } : null;
}

/** 把首页目录移入指定分区；`sectionId = null` 时移出分区（回到顶部未分区 chips）。 */
export async function moveDirToSection(
  rawPath: string,
  sectionId: string | null,
): Promise<boolean> {
  const target = normalizePath(rawPath);
  if (!target) return false;
  if (storeActive()) {
    let changed = false;
    await commitThroughStore((cur) => {
      const next = assignDirToSection(cur, target, sectionId);
      if (!next || next === cur) return cur;
      changed = true;
      return next;
    });
    return changed;
  }
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      let home = stateHome(state);
      let pinnedChanged = false;
      if (!home.pinned.some((p) => samePath(p, target))) {
        // 兼容：目录来自其它 scope 的合并结果时，补进 global 后再归属分区。
        home = { ...home, pinned: addPinnedPath(home.pinned, target) };
        pinnedChanged = true;
      }
      const next = assignDirToSection(home, target, sectionId);
      if (!next || (!pinnedChanged && next === home)) return null;
      changed = true;
      return {
        ...state,
        pinnedDirs: next.pinned,
        dirSections: pruneSections(next.sections, next.pinned),
      };
    }),
  );
  return changed;
}

/** 把目录移出分区，回到首页顶部未分区 chips。 */
export async function removeDirFromSection(rawPath: string): Promise<boolean> {
  return moveDirToSection(rawPath, null);
}

/** 重命名分区（重名/空名不做变更并返回 false）。 */
export async function renameDirSection(
  sectionId: string,
  rawName: string,
): Promise<boolean> {
  const name = normalizeDirSectionName(rawName);
  if (!name) return false;
  const mutate = (home: HomeDirsState): HomeDirsState => {
    const target = home.sections.find((s) => s.id === sectionId);
    if (!target) return home;
    if (target.name === name) return home;
    if (
      home.sections.some(
        (s) => s.id !== sectionId && s.name.toLowerCase() === name.toLowerCase(),
      )
    ) {
      return home;
    }
    return {
      ...home,
      sections: home.sections.map((s) => (s.id === sectionId ? { ...s, name } : s)),
    };
  };
  if (storeActive()) return commitThroughStore(mutate);
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      const home = stateHome(state);
      const next = mutate(home);
      if (next === home) return null;
      changed = true;
      return { ...state, dirSections: next.sections };
    }),
  );
  return changed;
}

/** 删除分区：只删分区元数据，分区内目录回到未分区（不删除首页目录、绝不动磁盘）。 */
export async function deleteDirSection(sectionId: string): Promise<boolean> {
  const mutate = (home: HomeDirsState): HomeDirsState => {
    if (!home.sections.some((s) => s.id === sectionId)) return home;
    return { ...home, sections: home.sections.filter((s) => s.id !== sectionId) };
  };
  if (storeActive()) return commitThroughStore(mutate);
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      const home = stateHome(state);
      const next = mutate(home);
      if (next === home) return null;
      changed = true;
      return { ...state, dirSections: next.sections };
    }),
  );
  return changed;
}

/** 分区排序：`direction = -1` 上移、`1` 下移（越界无变化返回 false）。 */
export async function moveDirSection(
  sectionId: string,
  direction: -1 | 1,
): Promise<boolean> {
  const mutate = (home: HomeDirsState): HomeDirsState => {
    const index = home.sections.findIndex((s) => s.id === sectionId);
    const swap = index + direction;
    if (index < 0 || swap < 0 || swap >= home.sections.length) return home;
    const sections = [...home.sections];
    [sections[index], sections[swap]] = [sections[swap], sections[index]];
    return { ...home, sections };
  };
  if (storeActive()) return commitThroughStore(mutate);
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      const home = stateHome(state);
      const next = mutate(home);
      if (next === home) return null;
      changed = true;
      return { ...state, dirSections: next.sections };
    }),
  );
  return changed;
}

/** 折叠/展开分区（状态持久化，跨窗口同帧同步）。 */
export async function setDirSectionCollapsed(
  sectionId: string,
  collapsed: boolean,
): Promise<boolean> {
  const mutate = (home: HomeDirsState): HomeDirsState => {
    const target = home.sections.find((s) => s.id === sectionId);
    if (!target || target.collapsed === collapsed) return home;
    return {
      ...home,
      sections: home.sections.map((s) => (s.id === sectionId ? { ...s, collapsed } : s)),
    };
  };
  if (storeActive()) return commitThroughStore(mutate);
  let changed = false;
  await commitThroughSettings((current) =>
    mutateGlobalState(current, (state) => {
      const home = stateHome(state);
      const next = mutate(home);
      if (next === home) return null;
      changed = true;
      return { ...state, dirSections: next.sections };
    }),
  );
  return changed;
}