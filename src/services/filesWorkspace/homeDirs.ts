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

import {
  GLOBAL_STATE_KEY, MAX_DIR_SECTIONS, normalizeDirSectionName, type HomeDirSection,
} from "../../lib/filesWorkspace/persist";
import {
  addPinnedPath, addRecentPath, assignDirToSection, commitThroughSettings, createSectionId,
  mutateGlobalState, mutateHitScope, pruneSections, readSettingsHomeDirs, safeArray, sameHome,
  sameList, stateHome, storeHoldsDirs, stripPathFromSections, withoutPath,
  type DirMutation, type HomeDirsState,
} from "../../lib/filesWorkspace/homeDirs";
import { normalizePath, samePath } from "../../lib/filesWorkspace/pathUtils";
import { useFilesWorkspaceStore, writeFilesWorkspaceSnapshot, type FilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";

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

// 连续操作同步更新界面，完整快照按 persist 的串行链逐一落库。
// 只有仍持有最后一笔乐观修改的现场可以回滚。同一项目重新 hydrate 也会替换数组。
let pending: { key: string; saved: HomeDirsState; latest: HomeDirsState } | null = null;

function ownsMirror(state: FilesWorkspaceStore, key: string, home: HomeDirsState): boolean {
  return state.stateKey === key && state.pinnedDirs === home.pinned &&
    state.recentDirs === home.recent && state.dirSections === home.sections;
}

function setMirror(home: HomeDirsState): void {
  useFilesWorkspaceStore.setState({
    pinnedDirs: home.pinned, recentDirs: home.recent, dirSections: home.sections,
  });
}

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
  const batch = pending && ownsMirror(store, pending.key, pending.latest)
    ? pending
    : { key: store.stateKey, saved: before, latest: next };
  batch.latest = next;
  pending = batch;
  setMirror(next);
  try {
    await writeFilesWorkspaceSnapshot(useFilesWorkspaceStore.getState);
    batch.saved = next;
  } catch (error) {
    if (ownsMirror(useFilesWorkspaceStore.getState(), batch.key, next)) setMirror(batch.saved);
    throw error;
  } finally {
    if (pending === batch && batch.latest === next) pending = null;
  }
  return true;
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
      const pinned = addPinnedPath(pinnedDirs, target);
      if (pinned === pinnedDirs) return null;
      changed = true;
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

async function commitSectionChange(mutate: DirMutation): Promise<boolean> {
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
  return commitSectionChange(mutate);
}

/** 删除分区：只删分区元数据，分区内目录回到未分区（不删除首页目录、绝不动磁盘）。 */
export async function deleteDirSection(sectionId: string): Promise<boolean> {
  const mutate = (home: HomeDirsState): HomeDirsState => {
    if (!home.sections.some((s) => s.id === sectionId)) return home;
    return { ...home, sections: home.sections.filter((s) => s.id !== sectionId) };
  };
  return commitSectionChange(mutate);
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
  return commitSectionChange(mutate);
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
  return commitSectionChange(mutate);
}