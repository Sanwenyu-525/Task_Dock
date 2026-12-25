//! 外部入口写入后的业务刷新桥（v86）。
//!
//! 背景：`planning-changed` 只由 MCP bridge 广播；独立 CLI、REST 服务与受控文件
//! 导入都不会发它。若只同步操作状态，用户会看到「A 改完了」但列表还是旧数据。
//!
//! 做法：订阅统一操作 store 合并后发出的新提交，对**非 MCP** 的 committed 操作
//! 做一次去抖的业务刷新，复用各 store 既有的刷新入口（不新增轮询、不整页重载）。
//! MCP 仍然只走 `planning-changed`，避免同一次写入刷两遍。

import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { refreshPlanningFromExternalChange } from "../store/usePlanningStore";
import { useTasksStore } from "../store/useTasksStore";
import { useNotesStore } from "../store/useNotesStore";

/** 规划域的 resourceKind（其余按任务/笔记处理）。 */
const PLANNING_KINDS = new Set(["feature", "step", "milestone", "project"]);
const DEBOUNCE_MS = 250;
/** 操作已从 store 淘汰后仍可能经游标补到，保留有限的近期提交 ID。 */
const SEEN_LIMIT = 500;

let unsubscribe: (() => void) | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;
const pendingKinds = new Set<string>();
const pendingPlanningProjects = new Set<string>();
const seen = new Set<string>();

function schedule(kind: string, projectId: string): void {
  if (kind) pendingKinds.add(kind);
  // 只有规划域操作能影响规划刷新范围；笔记/任务不得覆盖其项目归属。
  if (PLANNING_KINDS.has(kind)) pendingPlanningProjects.add(projectId);
  if (timer !== null) return;
  timer = setTimeout(flush, DEBOUNCE_MS);
  (timer as unknown as { unref?: () => void }).unref?.();
}

function flush(): void {
  timer = null;
  const kinds = new Set(pendingKinds);
  const projects = [...pendingPlanningProjects];
  pendingKinds.clear();
  pendingPlanningProjects.clear();
  if (kinds.size === 0) return;
  if (kinds.has("task")) void useTasksStore.getState().refresh();
  if (kinds.has("note")) void useNotesStore.getState().load({ silent: true });
  for (const projectId of projects) {
    refreshPlanningFromExternalChange(projectId);
  }
}

/** 只订阅增量提交，启动或重新挂载时不重放历史。 */
export function ensureAgentOperationBusinessRefresh(): void {
  if (unsubscribe) return;
  unsubscribe = useAgentOperationsStore.subscribe((state, prev) => {
    const op = state.lastCommit;
    if (!op || op === prev.lastCommit || op.interface === "mcp" || seen.has(op.id)) return;
    seen.add(op.id);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value!);
    schedule(op.resourceKind, op.projectId);
  });
}

/** 根组件卸载/窗口退出时释放本窗口的刷新桥；之后允许重新启动。 */
export function disposeAgentOperationBusinessRefresh(): void {
  unsubscribe?.();
  unsubscribe = null;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  pendingKinds.clear();
  pendingPlanningProjects.clear();
  seen.clear();
}
