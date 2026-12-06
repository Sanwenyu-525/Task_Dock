//! 任务实际上下文只读取后端同源装配；关闭、换任务或切换范围后不接收旧回包。
import { useEffect, useState } from "react";
import { capabilityContextPreview, type CapabilityAssemblyPreview } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { Translator } from "./shared";

export function useTaskContextPreview(t: Translator, open: boolean, taskId: string, projectId: string) {
  const [revision, setRevision] = useState(0);
  const identity = JSON.stringify([taskId, projectId, revision]);
  const [result, setResult] = useState({
    identity: "", data: null as CapabilityAssemblyPreview | null, loading: false, error: null as string | null,
  });

  useEffect(() => {
    if (!open || !taskId) return;
    let current = true;
    setResult({ identity, data: null, loading: true, error: null });
    void capabilityContextPreview({ taskId, projectId: projectId || null, maxChars: 8000 })
      .then((data) => {
        if (current) setResult({ identity, data, loading: false, error: null });
      })
      .catch((error) => {
        if (current) setResult({ identity, data: null, loading: false,
          error: t("cap.ctx.previewError", { error: errorMessage(error) }) });
      });
    return () => { current = false; };
  }, [open, taskId, projectId, identity, t]);

  return {
    preview: open && result.identity === identity ? result : { data: null, loading: open && Boolean(taskId), error: null },
    refresh: () => setRevision((value) => value + 1),
  };
}
