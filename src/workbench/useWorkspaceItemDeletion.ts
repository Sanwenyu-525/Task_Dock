import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "../lib/errors";
import type { WorkspaceItem } from "../lib/bridge";
import type { WorkspaceActionResult } from "../workspace/useWorkspaceProjectContext";
import { previewWorkspaceItemDeletion, type WorkspaceItemDeletePreview } from "../workspace/workspaceItemDeletion";

type ActiveDelete = { item: WorkspaceItem; preview: WorkspaceItemDeletePreview };

export function useWorkspaceItemDeletion(
  projectId: string | undefined,
  archived: boolean,
  remove: (item: WorkspaceItem, preview: WorkspaceItemDeletePreview) => Promise<WorkspaceActionResult>,
) {
  const [target, setTarget] = useState<ActiveDelete | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef<symbol | null>(null);
  const currentScope = useMemo(() => ({ projectId, archived }), [projectId, archived]);
  const scope = useRef(currentScope);
  scope.current = currentScope;

  useEffect(() => {
    setTarget(null);
    setBusyId(null);
    setError(null);
    return () => { operation.current = null; };
  }, [currentScope]);

  function matches(item: WorkspaceItem) {
    return currentScope === scope.current && item.projectId === projectId && !archived;
  }

  async function preview(item: WorkspaceItem) {
    if (!matches(item) || target || operation.current) return;
    const ticket = Symbol();
    operation.current = ticket;
    setBusyId(item.id);
    setError(null);
    try {
      const result = await previewWorkspaceItemDeletion(item);
      if (operation.current === ticket && matches(item)) setTarget({ item, preview: result });
    } catch (cause) {
      if (operation.current === ticket && matches(item)) setError(errorMessage(cause));
    } finally {
      finish(ticket);
    }
  }

  function finish(ticket: symbol) {
    if (operation.current !== ticket) return;
    operation.current = null;
    setBusyId(null);
  }

  async function confirm() {
    if (!target || !matches(target.item) || operation.current) return;
    const { item, preview } = target;
    const ticket = Symbol();
    operation.current = ticket;
    setBusyId(item.id);
    try {
      const result = await remove(item, preview);
      if (operation.current === ticket && matches(item) && result === "failed") {
        setError("请重新预览事项及其子项，再确认删除");
      }
    } catch (cause) {
      if (operation.current === ticket && matches(item)) setError(errorMessage(cause));
    } finally {
      if (operation.current === ticket && matches(item)) setTarget(null);
      finish(ticket);
    }
  }

  return {
    target: target && matches(target.item) ? target.preview : null,
    busyId, error, preview, confirm,
    cancel: () => { if (!operation.current) setTarget(null); },
  };
}
