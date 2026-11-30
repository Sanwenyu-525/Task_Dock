import { useEffect, useRef } from "react";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { useFullViewVisible } from "./useMainUiVisible";

/** 复用统一操作同步；隐藏/编辑期间停订阅，恢复时补读一次，不另建 IPC 轮询。 */
export function useProjectOperationRefresh(
  projectId: string,
  resourceKinds: readonly string[],
  refresh: () => void,
  blocked = false,
): void {
  const visible = useFullViewVisible();
  const refreshRef = useRef(refresh);
  const catchUpRef = useRef(false);
  useEffect(() => { refreshRef.current = refresh; });
  // 调用方传稳定的模块常量，避免表单重渲染反复订阅。
  useEffect(() => {
    if (!visible || blocked) {
      catchUpRef.current = true;
      return;
    }
    if (catchUpRef.current) {
      catchUpRef.current = false;
      refreshRef.current();
    }
    const seen = new Set(useAgentOperationsStore.getState().recent
      .filter((op) => op.status === "committed").map((op) => op.id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = useAgentOperationsStore.subscribe((state, prev) => {
      if (state.recent === prev.recent) return;
      let changed = false;
      for (const op of state.recent) {
        if (op.status !== "committed" || seen.has(op.id)) continue;
        seen.add(op.id);
        if (op.projectId === projectId && resourceKinds.includes(op.resourceKind)) changed = true;
      }
      // 有界 FIFO，不能清空导致同批历史记录反复刷新。
      while (seen.size > 500) seen.delete(seen.values().next().value!);
      if (changed && timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          refreshRef.current();
        }, 250);
      }
    });
    return () => {
      unsubscribe();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [projectId, resourceKinds, visible, blocked]);
}
