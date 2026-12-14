// 回收站的「受理」层：把用户动作翻译成确认弹窗或后台作业。
//
// 拆出动机：视图里原先混着三类判断——忙态守卫、待清除项的当前状态解析
// （决定弹窗文案是「移出索引」还是「彻底删除」）、以及作业类型与参数，
// 与渲染代码交织在一起。集中到这里后，视图只负责把结果接到工具条与列表。
//
// 不变量：
// - 忙态期间不再受理任何恢复/清除请求，避免重复入队；
// - 清除范围由「缓存页 → 选中快照 → 详情快照」三级查找推断，查不到项的
//   按缺失处理，不假设它仍然存在；
// - 双击恢复只对 `present` 生效，异常项不给这个入口。
import type { Dispatch, KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent, SetStateAction } from "react";

import { recycleEmpty, recyclePurge, recycleRestore, recycleSync } from "../../lib/bridge";
import type { RecycleItem, RecycleSyncStatus, RecycleSyncSummary } from "../../lib/bridge";

import type { RecycleJobApi } from "./recycleJob";
import type { RecycleSelectionApi } from "./recycleSelection";
import type { PurgeScope } from "./recycleMeta";
import type { RecycleConfirm, RestoreConflict } from "./RecycleDialogs";

export interface RecycleActionsDeps {
  actionsBusy: boolean;
  findCachedItem: (id: string) => RecycleItem | null;
  detailSnapshot: RecycleItem | null;
  submitJob: RecycleJobApi["submitJob"];
  commitSelection: RecycleSelectionApi["commitSelection"];
  toggleSelectAllPage: RecycleSelectionApi["toggleSelectAllPage"];
  selectedIds: Set<string>;
  selectedMeta: Map<string, RecycleItem>;
  openDetail: (item: RecycleItem) => void;
  showToast: (message: string, options: { kind: "error" }) => void;
  setConfirm: Dispatch<SetStateAction<RecycleConfirm | null>>;
  setRestoreConflict: Dispatch<SetStateAction<RestoreConflict>>;
  setCtxMenu: Dispatch<SetStateAction<{ x: number; y: number; id: string } | null>>;
  setSync: Dispatch<SetStateAction<RecycleSyncStatus | null>>;
  setSyncSummary: Dispatch<SetStateAction<RecycleSyncSummary | null>>;
}

export function useRecycleActions(deps: RecycleActionsDeps) {
  const {
    actionsBusy,
    findCachedItem,
    detailSnapshot,
    submitJob,
    commitSelection,
    toggleSelectAllPage,
    selectedIds,
    selectedMeta,
    openDetail,
    showToast,
    setConfirm,
    setRestoreConflict,
    setCtxMenu,
    setSync,
    setSyncSummary,
  } = deps;

  const askRestore = (ids: string[]) => {
    if (actionsBusy || !ids.length) return;
    setRestoreConflict("skip");
    setConfirm({ kind: "restore", ids });
  };

  /** 解析待清除项的当前状态：先缓存页，再选中快照，最后详情快照。 */
  const purgeScopeOf = (ids: string[]): PurgeScope => {
    let known = 0;
    let anomaly = 0;
    for (const id of ids) {
      const hit =
        findCachedItem(id) ?? selectedMeta.get(id) ?? (detailSnapshot && detailSnapshot.id === id ? detailSnapshot : null);
      if (!hit) continue;
      known += 1;
      if (hit.state !== "present") anomaly += 1;
    }
    if (known === 0 || anomaly === 0) return "full";
    return anomaly === known ? "indexOnly" : "mixed";
  };

  const askPurge = (ids: string[]) => {
    if (actionsBusy || !ids.length) return;
    setConfirm({ kind: "purge", ids, scope: purgeScopeOf(ids) });
  };

  const runRestore = (ids: string[], conflict: "skip" | "rename") =>
    submitJob("recycle_restore", { count: ids.length, conflict }, (opId) => recycleRestore(ids, conflict, opId));

  const runPurge = (ids: string[]) => submitJob("recycle_purge", { count: ids.length }, (opId) => recyclePurge(ids, opId));

  const runEmpty = (volumes: string[]) =>
    submitJob("recycle_empty", { volumes: volumes.length }, (opId) => recycleEmpty(volumes, opId));

  const startSync = async (force: boolean) => {
    try {
      const status = await recycleSync(force);
      setSync(status);
      if (status.running) setSyncSummary(null);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), { kind: "error" });
    }
  };

  /** 双击只在可恢复的条目上发起恢复：异常项必定失败，不给这种入口。 */
  const onRowDoubleClick = (item: RecycleItem) => {
    if (item.state === "present") askRestore([item.id]);
  };

  const onRowContextMenu = (e: ReactMouseEvent<HTMLDivElement>, item: RecycleItem, _index: number) => {
    e.preventDefault();
    if (!selectedIds.has(item.id)) commitSelection(new Set([item.id]), [item]);
    openDetail(item);
    setCtxMenu({ x: e.clientX, y: e.clientY, id: item.id });
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable='true']")) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      toggleSelectAllPage(true);
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      if (selectedIds.size === 0) return;
      e.preventDefault();
      askPurge([...selectedIds]);
    }
  };

  return {
    askRestore,
    askPurge,
    purgeScopeOf,
    runRestore,
    runPurge,
    runEmpty,
    startSync,
    onRowDoubleClick,
    onRowContextMenu,
    onKeyDown,
  };
}
