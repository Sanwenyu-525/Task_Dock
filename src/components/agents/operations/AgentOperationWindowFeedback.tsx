//! 窗口级外部 Agent 反馈：只消费现有操作仓库，不接管焦点或新增同步器。
//! 每个窗口外壳挂载一次；胶囊与隐藏页面不绘制，不改变原生窗口外形。

import { useSyncExternalStore } from "react";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import "./windowFeedback.css";

function subscribeVisibility(notify: () => void): () => void {
  document.addEventListener("visibilitychange", notify);
  return () => document.removeEventListener("visibilitychange", notify);
}

function pageVisible(): boolean {
  return document.visibilityState !== "hidden";
}

export function AgentOperationWindowFeedback({ visible = true }: { visible?: boolean }) {
  const showFeedback = useAgentOperationsStore((state) =>
    state.cliReceiptId != null || state.active.some(
      (op) =>
        op.status === "running" &&
        op.actorKind === "agent" &&
        op.interface !== "ui" &&
        op.interface !== "system",
    ),
  );
  const documentVisible = useSyncExternalStore(subscribeVisibility, pageVisible);

  if (!visible || !documentVisible || !showFeedback) return null;

  return <div className="agent-op-window-feedback" aria-hidden="true" />;
}
