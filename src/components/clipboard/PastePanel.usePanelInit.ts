//! 逐项粘贴面板的初始化与历史任务恢复流程 hook：从 PastePanel.tsx 拆出。
//! 负责挂载时触发窗口列表刷新、建立逐项兜底顺序，并找回内存活动任务 / 数据库可恢复任务载入；
//! 不在此维护粘贴写入编排。实时事件订阅（onClipboardPaste）仍由主面板注册与处置。
//! 生命周期与原内联 effect 等价：alive 守门、卸载置 false、cleanup 顺序不变，不新增监听或轮询。

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from "react";
import {
  clipboardGroup,
  clipboardPasteActive,
  clipboardPasteJob,
  clipboardPasteItemStates,
  clipboardPasteResumableJob,
  type PasteJob,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import {
  fromJob,
  historyOrderFromRows,
  resumableJobsFn,
  scopeMatchesJob,
  type JobState,
} from "./PastePanel.helpers";

export interface PanelInitDeps {
  groupMode: boolean;
  groupId?: string;
  itemIds?: string[];
  showToast: (message: string, opts: { kind: "warning" | "info" | "error" }) => void;
  jobIdRef: RefObject<string | null>;
  orderSourceRef: RefObject<"current" | "history">;
  setJob: Dispatch<SetStateAction<JobState | null>>;
  setOtherJob: Dispatch<SetStateAction<JobState | null>>;
  setOrderIds: Dispatch<SetStateAction<string[]>>;
  setOrderSource: Dispatch<SetStateAction<"current" | "history">>;
  setOrderError: Dispatch<SetStateAction<string | null>>;
  setResumableJobs: Dispatch<SetStateAction<PasteJob[]>>;
  /** 挂载时触发一次窗口列表刷新（主面板的 loadTargets） */
  reloadTargets: () => void;
}

export interface PanelInitResult {
  /** 载入一个历史/恢复任务：供多任务选择后由主面板再次调用 */
  loadHistoryJob: (j: PasteJob, isAlive?: () => boolean) => Promise<void>;
}

export function usePanelInit(deps: PanelInitDeps): PanelInitResult {
  const {
    groupMode,
    groupId,
    itemIds,
    showToast,
    jobIdRef,
    orderSourceRef,
    setJob,
    setOtherJob,
    setOrderIds,
    setOrderSource,
    setOrderError,
    setResumableJobs,
    reloadTargets,
  } = deps;

  /**
   * 载入一个历史/恢复任务：
   * - 逐项状态以数据库为准，顺序按持久化行 position 升序重建，不依赖当前页面选择；
   * - 载入后当前选择/分组变化不得再覆盖这套顺序（orderSourceRef 守门）。
   */
  async function loadHistoryJob(j: PasteJob, isAlive?: () => boolean) {
    jobIdRef.current = j.id;
    setJob(fromJob(j));
    const rows = await clipboardPasteItemStates(j.id).catch(() => []);
    if (isAlive && !isAlive()) return;
    const persisted: Record<string, string> = {};
    for (const row of rows) persisted[row.item_id] = row.state;
    if (rows.length > 0) {
      orderSourceRef.current = "history";
      setOrderSource("history");
      setOrderIds(historyOrderFromRows(rows));
    }
    setJob((prev) =>
      prev && prev.id === j.id
        ? { ...prev, itemStates: { ...persisted, ...prev.itemStates } }
        : prev,
    );
  }

  useEffect(() => {
    let alive = true;
    const isAlive = () => alive;
    reloadTargets();

    // 兜底顺序：仅在没有历史任务可依据时使用。历史任务载入后顺序由数据库 position 决定，
    // 后续当前选择/分组变化不得覆盖。
    const applyFallbackOrder = () => {
      if (orderSourceRef.current === "history") return;
      if (groupMode) {
        clipboardGroup(groupId!)
          .then((g) => {
            if (alive && orderSourceRef.current !== "history") {
              setOrderIds(g.items.map((i) => i.id));
              setOrderError(null);
            }
          })
          .catch((e) => {
            // 只影响逐项状态的展示顺序；粘贴仍可按后端顺序执行
            if (alive) setOrderError(errorMessage(e));
          });
      } else {
        setOrderIds(itemIds ?? []);
      }
    };
    applyFallbackOrder();

    // 页面打开时找回任务：先看内存里的活动任务，再回退到数据库里「可继续」的任务。
    // 只用 clipboardPasteActive 的话，切走页面/重启应用后暂停任务就再也找不回来了。
    void (async () => {
      try {
        const activeId = await clipboardPasteActive();
        let active: PasteJob | null = activeId
          ? await clipboardPasteJob(activeId).catch(() => null)
          : null;
        if (active && !scopeMatchesJob(active, groupMode, groupId)) {
          setOtherJob(fromJob(active));
          active = null;
        }
        if (active) {
          await loadHistoryJob(active, isAlive);
          return;
        }

        const plural = resumableJobsFn();
        if (plural) {
          // 多任务列表：同范围任务全部列出，由用户明确选择；不同分组的任务互不混入。
          const list = await plural(groupMode ? groupId! : null).catch(() => []);
          if (!alive) return;
          const mine = list.filter((j) => scopeMatchesJob(j, groupMode, groupId));
          const others = list.filter((j) => !scopeMatchesJob(j, groupMode, groupId));
          if (others.length > 0) setOtherJob(fromJob(others[0]));
          if (mine.length === 0) return;
          if (mine.length === 1) {
            // 只有 1 个可恢复任务：保持现有交互，自动载入。
            await loadHistoryJob(mine[0], isAlive);
          } else {
            setResumableJobs(mine);
          }
        } else {
          // 桥接 plural 导出尚未落地：退回现有单任务路径。
          const j = await clipboardPasteResumableJob().catch(() => null);
          if (!alive || !j) return;
          if (!scopeMatchesJob(j, groupMode, groupId)) {
            setOtherJob(fromJob(j));
            return;
          }
          await loadHistoryJob(j, isAlive);
        }
      } catch (e) {
        if (alive) showToast(`读取粘贴任务状态失败：${errorMessage(e)}`, { kind: "warning" });
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId, groupMode]);

  return { loadHistoryJob };
}
