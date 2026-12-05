import { useEffect, useRef } from "react";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { useFullViewVisible } from "./useMainUiVisible";
type RecentOperations = ReturnType<typeof useAgentOperationsStore.getState>["recent"];

/** 复用统一操作同步。项目 ID 为 null 时监听匹配资源类型的所有项目，用于项目列表。 */
export function useProjectOperationRefresh(
  projectId: string | null,
  resourceKinds: readonly string[],
  refresh: () => void,
  blocked = false,
): void {
  const visible = useFullViewVisible();
  const refreshRef = useRef(refresh);
  const scopeRef = useRef<{ projectId: string | null; kinds: readonly string[]; seen: Set<string>; pending: boolean; recent: RecentOperations } | null>(null);
  useEffect(() => { refreshRef.current = refresh; });
  // 调用方传稳定的模块常量，避免表单重渲染反复订阅。
  useEffect(() => {
    if (!scopeRef.current || scopeRef.current.projectId !== projectId || scopeRef.current.kinds !== resourceKinds) {
      scopeRef.current = { projectId, kinds: resourceKinds, pending: false,
        recent: useAgentOperationsStore.getState().recent,
        seen: new Set(useAgentOperationsStore.getState().recent
          .filter((op) => op.status === "committed").map((op) => op.id)) };
    }
    const scope = scopeRef.current;
    if (!visible || blocked) return;
    const consider = (recent: RecentOperations) => {
      for (const op of recent) {
        if (op.status !== "committed" || scope.seen.has(op.id)) continue;
        scope.seen.add(op.id);
        if ((projectId === null || op.projectId === projectId) && resourceKinds.includes(op.resourceKind)) scope.pending = true;
      }
      // 有界 FIFO，不能清空导致同批历史记录反复刷新。
      while (scope.seen.size > 500) scope.seen.delete(scope.seen.values().next().value!);
      scope.recent = recent;
    };
    const flush = () => {
      scope.pending = false;
      refreshRef.current();
    };
    // 仅在暂停期间存在实际外部提交时补读，普通 UI 保存不能触发正文重载。
    const resumed = useAgentOperationsStore.getState().recent;
    // 暂停时未订阅，最近记录又有上限；记录变化后保守补读一次，不能只检查剩下的条目。
    if (resumed !== scope.recent) {
      scope.pending = true;
    }
    consider(resumed);
    if (scope.pending) flush();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useAgentOperationsStore.subscribe((state, prev) => {
      if (state.recent === prev.recent) return;
      consider(state.recent);
      if (scope.pending && timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          flush();
        }, 250);
      }
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [projectId, resourceKinds, visible, blocked]);
}
