//! 场景工作区的 UI 状态（zustand）。
//!
//! 为什么放在 store 而不是面板里：
//! - 「进入场景」会启动多个程序并等待导航层校验，可能持续十几秒；面板会因切页、
//!   收起或解除吸附而卸载，逐项结果必须活过组件生命周期；
//! - 进入结果按场景 id 保存，重开面板仍能看到「哪一项失败了、为什么」。
//!
//! 约束：
//! - 不做轮询：列表只在面板打开与写操作后刷新，`load` 用代次丢弃过期快照；
//! - 进入全局单飞：一次只允许进入一个场景。后端互斥槽是权威（并发进入返回可重试
//!   冲突），前端单飞只是第一道防线；现场恢复与工作流各自还受后端全局单实例约束，
//!   两个场景同时进入会互相抢占前台，因此这里直接拒绝而不是排队堆积；
//! - 取消经 `cancelEnter` 转发后端：取消与超时只在项间生效，已启动项不回滚；
//! - 清单是整体覆盖语义（后端 `scenario_save`），store 不做本地乐观改写：
//!   写成功后用后端返回值落状态，失败保持原样并给出错误文案。

import { create } from "zustand";
import {
  onWorkflowRunProgress,
  onWorkspaceRestoreProgress,
  scenarioDelete,
  scenarioDuplicate,
  scenarioEnter,
  scenarioEnterCancel,
  scenarioGet,
  scenarioList,
  scenarioSave,
  workflowRunDetail,
  workspaceGet,
  type RestoreSummary,
  type WorkflowRunDetail,
  type WorkspaceRestoreProgress,
  type ScenarioDetail,
  type ScenarioEnterItemResult,
  type ScenarioEnterResult,
  type ScenarioSaveInput,
  type ScenarioSummary,
} from "../lib/bridge";
import { createSubscriptionScope } from "../lib/subscriptions";
import { errorMessage } from "../lib/errors";

interface ScenarioState {
  summaries: ScenarioSummary[];
  loading: boolean;
  /** 是否完成过一次成功加载（决定空态文案） */
  loaded: boolean;
  error: string | null;
  /** 正在进入的场景 id；null 表示当前没有在途的进入 */
  enteringId: string | null;
  /** 正在请求取消进入的场景 id；null 表示没有在途的取消请求 */
  cancellingId: string | null;
  /** 编辑器打开的场景详情（新建草稿由面板自己持有） */
  editing: ScenarioDetail | null;
  /** 每个场景最近一次进入结果（卸载后仍可查看） */
  results: Record<string, ScenarioEnterResult>;
  /** 异步现场/工作流动作的事件状态；不做轮询，事件缺失时保留「已受理」。 */
  progressByItem: Record<string, { status: ScenarioAsyncStatus; detail: string }>;
  activeSnapshotId: string | null;
  activeWorkflowId: string | null;

  load: (opts?: { force?: boolean }) => Promise<void>;
  openEditor: (id: string) => Promise<ScenarioDetail>;
  closeEditor: () => void;
  save: (input: ScenarioSaveInput) => Promise<string>;
  remove: (id: string) => Promise<void>;
  duplicate: (id: string) => Promise<string>;
  /** 进入场景；已有在途进入时返回 null（不排队、不并发）。 */
  enter: (id: string) => Promise<ScenarioEnterResult | null>;
  /** 请求取消在途进入：幂等；取消只在项间生效，已启动项不回滚。 */
  cancelEnter: (id: string) => Promise<boolean>;
  clearResult: (id: string) => void;
  applyRestoreProgress: (event: WorkspaceRestoreProgress) => void;
  applyWorkflowProgress: (detail: WorkflowRunDetail) => void;
  /**
   * 重挂载/重试时主动查询异步项终态：workflow 项查运行详情，snapshot 项查快照详情；
   * 常驻事件订阅（不依赖视图挂载）之外的第二道兜底。
   */
  reconcileAsyncResults: () => Promise<void>;
}

// ── 常驻事件订阅（不依赖 ScenarioWorkspaceView 挂载生命周期）──────────────
// 面板卸载后事件照常写入 store；重挂载时进度已在，另有 reconcileAsyncResults 兜底。
let scenarioEventsStarted = false;
/** 首次进入或面板挂载时启动一次；订阅失败不阻断进入（后端互斥槽仍是权威）。 */
export function ensureScenarioEventSubscription(): void {
  if (scenarioEventsStarted) return;
  scenarioEventsStarted = true;
  try {
    const scope = createSubscriptionScope();
    scope.add(
      onWorkspaceRestoreProgress((event) => {
        useScenarioStore.getState().applyRestoreProgress(event);
      }),
    );
    scope.add(
      onWorkflowRunProgress((detail) => {
        useScenarioStore.getState().applyWorkflowProgress(detail);
      }),
    );
  } catch (e) {
    scenarioEventsStarted = false;
    console.warn("场景事件订阅失败（进入仍可用，进度以最终结果为准）", e);
  }
}

export type ScenarioAsyncStatus = "accepted" | "running" | "completed" | "partial" | "failed" | "cancelled";

export const scenarioItemProgressKey = (kind: string, id: string) => `${kind}:${id}`;
/** 执行实例 + 子操作维度的事件关联键（2026-11-29 起）。 */
export const scenarioRunProgressKey = (
  kind: "snapshot" | "workflow",
  runId: string,
  refId: string,
) => `${kind}:${runId}:${refId}`;

const TERMINAL_ASYNC: readonly ScenarioAsyncStatus[] = ["completed", "partial", "failed", "cancelled"];

/**
 * 异步项的事件关联键：有 refId（2026-11-29 契约）按「执行实例 + 子操作」精确关联；
 * 旧结果回退 kind:label（label 即后端 UUID），迁移期两套键并存读取。
 */
export function scenarioAsyncProgressKey(
  item: Pick<ScenarioEnterItemResult, "kind" | "label" | "refId">,
  runId: string | undefined,
): string {
  if ((item.kind === "snapshot" || item.kind === "workflow") && item.refId && runId) {
    return scenarioRunProgressKey(item.kind, runId, item.refId);
  }
  return scenarioItemProgressKey(item.kind, item.label);
}

/**
 * 几何恢复逐项摘要：只统计带几何数据的条目，旧快照（无几何）不追加文案。
 * 文案与后端逐项原因同口径：applied=原位恢复、converged=布局变化已收敛、
 * skipped/failed=未调整（主动跳过或系统拒绝）。
 */
export function geometryProgressDetail(summary: RestoreSummary): string {
  let applied = 0;
  let converged = 0;
  let skipped = 0;
  let failed = 0;
  for (const item of summary.items) {
    if (item.geometry === "applied") applied += 1;
    else if (item.geometry === "converged") converged += 1;
    else if (item.geometry === "skipped") skipped += 1;
    else if (item.geometry === "failed") failed += 1;
  }
  const parts: string[] = [];
  if (applied > 0) parts.push(`${applied} 项已按原位恢复`);
  if (converged > 0) parts.push(`${converged} 项因显示器布局变化已收敛到可见区域`);
  if (failed > 0) parts.push(`${failed} 项未能调整位置`);
  if (skipped > 0) parts.push(`${skipped} 项保持当前状态`);
  return parts.length > 0 ? `；窗口几何：${parts.join("，")}` : "";
}

function restoreProgressState(summary: RestoreSummary): { status: ScenarioAsyncStatus; detail: string } {
  const base = `恢复 ${summary.restored}，跳过 ${summary.skipped}，失败 ${summary.failed}，取消 ${summary.cancelled}`;
  const detail = `${base}${geometryProgressDetail(summary)}`;
  if (summary.cancelled > 0) return { status: "cancelled", detail };
  if (summary.failed === 0 && summary.skipped === 0) return { status: "completed", detail };
  if (summary.restored > 0) return { status: "partial", detail };
  return { status: "failed", detail };
}

/** 请求代次：只接受最新一次 `load` 的响应。 */
let loadSeq = 0;
/**
 * 写操作代次：`save/remove/duplicate` 落地后 +1。
 * 与 `useDropTargetsStore` 同一理由：写操作之前发出的 load 带的是旧快照，
 * 直接应用会回滚刚完成的新增/编辑/删除。
 */
let mutationSeq = 0;

const sortByUpdated = (items: ScenarioSummary[]): ScenarioSummary[] =>
  [...items].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));

export const useScenarioStore = create<ScenarioState>((set, get) => {
  const runLoad = async (force: boolean, attempt: number): Promise<void> => {
    if (attempt === 0) {
      const { loading, loaded } = get();
      if (loaded && !force) return;
      if (loading && !force) return;
    }
    const seq = ++loadSeq;
    const epoch = mutationSeq;
    set({ loading: true });
    try {
      const summaries = await scenarioList();
      if (seq !== loadSeq) return;
      if (epoch !== mutationSeq) {
        if (attempt < 1) return runLoad(force, attempt + 1);
        return;
      }
      set({
        summaries: sortByUpdated(Array.isArray(summaries) ? summaries : []),
        loaded: true,
        error: null,
      });
    } catch (e) {
      if (seq !== loadSeq) return;
      // 读取失败保留旧列表并明确置错，不伪装成「还没有场景」
      set({ error: errorMessage(e) });
    } finally {
      if (seq === loadSeq) set({ loading: false });
    }
  };

  const reloadAfterWrite = async (): Promise<void> => {
    // 写成功后一律以列表接口的权威结果为准：摘要里的条目计数由后端从 JSON 计算，
    // 前端不自己拼一份，避免两处口径分叉。
    await runLoad(true, 0);
  };

  return {
    summaries: [],
    loading: false,
    loaded: false,
    error: null,
    enteringId: null,
    cancellingId: null,
    editing: null,
    results: {},
    progressByItem: {},
    activeSnapshotId: null,
    activeWorkflowId: null,

    load: (opts) => runLoad(opts?.force === true, 0),

    openEditor: async (id) => {
      const detail = await scenarioGet(id);
      set({ editing: detail, error: null });
      return detail;
    },

    closeEditor: () => set({ editing: null }),

    save: async (input) => {
      const { id } = await scenarioSave(input);
      mutationSeq += 1;
      set((s) => ({
        error: null,
        editing: s.editing?.id === id || input.id == null ? null : s.editing,
      }));
      await reloadAfterWrite();
      return id;
    },

    remove: async (id) => {
      await scenarioDelete(id);
      mutationSeq += 1;
      set((s) => {
        const results = { ...s.results };
        delete results[id];
        return {
          results,
          editing: s.editing?.id === id ? null : s.editing,
          error: null,
        };
      });
      await reloadAfterWrite();
    },

    duplicate: async (id) => {
      const { id: newId } = await scenarioDuplicate(id);
      mutationSeq += 1;
      set({ error: null });
      await reloadAfterWrite();
      return newId;
    },

    enter: async (id) => {
      // 全局单飞：不排队，避免两个场景互相抢前台、也让用户看清「正在进入哪一个」
      if (get().enteringId !== null) return null;
      ensureScenarioEventSubscription();
      const oldResult = get().results[id];
      set((s) => {
        const progressByItem = { ...s.progressByItem };
        for (const item of oldResult?.items ?? []) {
          if (item.kind === "snapshot" || item.kind === "workflow") {
            // 新旧两种键都清（迁移期并存）
            delete progressByItem[scenarioItemProgressKey(item.kind, item.label)];
            if (item.refId && oldResult?.runId) {
              delete progressByItem[scenarioRunProgressKey(item.kind, oldResult.runId, item.refId)];
            }
          }
        }
        const results = { ...s.results };
        delete results[id];
        return {
          enteringId: id,
          activeSnapshotId: null,
          activeWorkflowId: null,
          results,
          progressByItem,
          error: null,
        };
      });
      try {
        const detail = await scenarioGet(id);
        set({ activeSnapshotId: detail.snapshotId, activeWorkflowId: detail.linkedWorkflowId });
        const result = await scenarioEnter(id);
        set((s) => ({
          enteringId: null,
          activeSnapshotId: null,
          activeWorkflowId: null,
          results: { ...s.results, [id]: result },
        }));
        // 进入会刷新 last_entered_at：重取一次保证摘要与后端一致
        mutationSeq += 1;
        await reloadAfterWrite();
        return result;
      } catch (e) {
        set({ enteringId: null, activeSnapshotId: null, activeWorkflowId: null, error: errorMessage(e) });
        throw e;
      }
    },

    clearResult: (id) =>
      set((s) => {
        const results = { ...s.results };
        delete results[id];
        const progressByItem = { ...s.progressByItem };
        for (const item of s.results[id]?.items ?? []) {
          if (item.kind === "snapshot" || item.kind === "workflow") {
            delete progressByItem[scenarioItemProgressKey(item.kind, item.label)];
            if (item.refId && s.results[id]?.runId) {
              delete progressByItem[
                scenarioRunProgressKey(item.kind, s.results[id].runId, item.refId)
              ];
            }
          }
        }
        return { results, progressByItem };
      }),

    cancelEnter: async (id) => {
      // 只对在途进入发起取消；幂等转发后端，false（未在途）不算错误。
      if (get().enteringId !== id) return false;
      set({ cancellingId: id });
      try {
        return await scenarioEnterCancel(id);
      } finally {
        set({ cancellingId: null });
      }
    },

    applyRestoreProgress: (event) => {
      // 精确关联：按「执行实例 + 恢复 operation_id」匹配本 store 内的 snapshot 项；
      // 无 operation_id 的旧事件/旧结果回退 label（快照 id）匹配。已终态的记录不被覆盖。
      const state = get();
      const keys = new Set<string>();
      for (const result of Object.values(state.results)) {
        for (const item of result.items) {
          if (item.kind !== "snapshot") continue;
          if (item.refId && result.runId) {
            if (event.operation_id && item.refId === event.operation_id) {
              keys.add(scenarioRunProgressKey("snapshot", result.runId, item.refId));
            }
          } else if (!item.refId && item.label === event.snapshot_id) {
            keys.add(scenarioItemProgressKey("snapshot", item.label));
          }
        }
      }
      if (keys.size === 0) return;
      const applyTo = (progress: { status: ScenarioAsyncStatus; detail: string }) => {
        set((s) => {
          const next = { ...s.progressByItem };
          let changed = false;
          for (const key of keys) {
            const current = next[key];
            if (current && TERMINAL_ASYNC.includes(current.status)) continue;
            next[key] = progress;
            changed = true;
          }
          return changed ? { progressByItem: next } : {};
        });
      };
      if (event.phase === "error") {
        applyTo({ status: "failed", detail: event.error ?? "工作现场恢复失败" });
        return;
      }
      if (event.phase === "done" && event.summary) {
        applyTo(restoreProgressState(event.summary));
        return;
      }
      if (event.phase === "started" || event.phase === "running" || event.phase === "item-done") {
        applyTo({
          status: "running",
          detail:
            event.total > 0
              ? `正在恢复 ${Math.min(event.index + 1, event.total)}/${event.total}`
              : "正在恢复工作现场",
        });
      }
    },

    applyWorkflowProgress: (detail) => {
      // 精确关联：按「执行实例 + 工作流 run_id」匹配 workflow 项；手动运行同一
      // 工作流产生的新 run_id 与场景实例记录不匹配，不会改写旧记录。
      const state = get();
      const keys = new Set<string>();
      for (const result of Object.values(state.results)) {
        for (const item of result.items) {
          if (item.kind !== "workflow") continue;
          if (item.refId && result.runId) {
            if (item.refId === detail.id) {
              keys.add(scenarioRunProgressKey("workflow", result.runId, item.refId));
            }
          } else if (!item.refId && item.label === detail.workflow_id) {
            keys.add(scenarioItemProgressKey("workflow", item.label));
          }
        }
      }
      if (keys.size === 0) return;
      const failedSteps = detail.steps.filter((step) => step.status === "failed").length;
      let status: ScenarioAsyncStatus;
      if (!detail.finished_at) status = "running";
      else if (detail.status === "cancelled") status = "cancelled";
      else if (detail.status === "failed" || detail.status === "interrupted") status = "failed";
      else if (failedSteps > 0) status = "partial";
      else status = "completed";
      const detailText = `${detail.completed_steps}/${detail.total_steps} 步${failedSteps > 0 ? `，${failedSteps} 步失败` : ""}`;
      set((s) => {
        const next = { ...s.progressByItem };
        let changed = false;
        for (const key of keys) {
          const current = next[key];
          // 终态守卫：只接受受理/运行中的后续事件，避免迟到旧事件改写结果。
          if (current && !["accepted", "running"].includes(current.status)) continue;
          next[key] = { status, detail: detailText };
          changed = true;
        }
        return changed ? { progressByItem: next } : {};
      });
    },

    reconcileAsyncResults: async () => {
      const state = get();
      const pending: { item: ScenarioEnterItemResult; runId?: string }[] = [];
      for (const result of Object.values(state.results)) {
        for (const item of result.items) {
          if (item.kind !== "snapshot" && item.kind !== "workflow") continue;
          const key = scenarioAsyncProgressKey(item, result.runId);
          const current = state.progressByItem[key];
          if (current && TERMINAL_ASYNC.includes(current.status)) continue;
          if (!item.refId && !(item.kind === "snapshot" && item.snapshotId)) continue;
          pending.push({ item, runId: result.runId });
        }
      }
      if (pending.length === 0) return;
      await Promise.all(
        pending.map(async ({ item, runId }) => {
          try {
            if (item.kind === "workflow" && item.refId) {
              const detail = await workflowRunDetail(item.refId);
              useScenarioStore.getState().applyWorkflowProgress(detail);
            } else if (item.kind === "snapshot" && item.snapshotId) {
              // 恢复的逐项终态已持久化在快照行内：按 last_result 汇总为终态展示
              const detail = await workspaceGet(item.snapshotId);
              let restored = 0;
              let failed = 0;
              let skipped = 0;
              let cancelled = 0;
              for (const snapshotItem of detail.items) {
                if (snapshotItem.last_restored_at == null) continue;
                if (snapshotItem.last_result === "restored") restored += 1;
                else if (snapshotItem.last_result === "failed") failed += 1;
                else if (snapshotItem.last_result === "cancelled") cancelled += 1;
                else skipped += 1;
              }
              const hasResult = restored + failed + skipped + cancelled > 0;
              const progress = hasResult
                ? restoreProgressState({
                    snapshot_id: item.snapshotId as string,
                    total: detail.items.length,
                    restored,
                    failed,
                    skipped,
                    cancelled,
                    items: [],
                  })
                : { status: "accepted" as ScenarioAsyncStatus, detail: "后台操作已受理，暂无恢复记录" };
              set((s) => {
                const key = scenarioAsyncProgressKey(item, runId);
                const current = s.progressByItem[key];
                if (current && TERMINAL_ASYNC.includes(current.status)) return {};
                return { progressByItem: { ...s.progressByItem, [key]: progress } };
              });
            }
          } catch {
            // 终态查询失败保持现状（accepted/running 展示 + 后续事件仍会推进）
          }
        }),
      );
    },
  };
});
