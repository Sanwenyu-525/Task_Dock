import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { fsUndoDeleteJobStart, type FileJobSnapshot } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import { finishFileJob, registerFileJob } from "../../lib/filesWorkspace/fileJobs";
import { useUiStore } from "../../store/useUiStore";

interface Candidate {
  scope: string;
  job: FileJobSnapshot;
  directories: string[];
}

export function useUndoFileDelete(paneId: string, scope: string, enabled: boolean, refresh: (paths: string[]) => void) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const [candidate, setCandidate] = useState<Candidate>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const active = enabled && candidate?.scope === scope ? candidate : undefined;

  const remember = useCallback((job: FileJobSnapshot | null, directories: string[]) => {
    if (!job?.canUndoDelete || !directories.length || currentScope.current !== scope) return;
    setCandidate((previous) => previous?.scope === scope && previous.job.finishedMs > job.finishedMs
      ? previous : { scope, job, directories });
  }, [scope]);

  const undo = useCallback(async () => {
    if (!active || pending.current || active.scope !== currentScope.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const started = await fsUndoDeleteJobStart(active.job.id);
      setCandidate((current) => current === active ? undefined : current);
      registerFileJob(started);
      const { job } = await finishFileJob(started.id);
      if (!job) throw new Error(t("fw.queue.unfinished"));
      refresh(active.directories);
      if (job.ok === job.total) {
        showToast(t("fw.menu.undoDeleteDone", { count: job.ok }), { kind: "success" });
      } else {
        showToast(t("fw.menu.undoDeletePartial", { count: job.ok, total: job.total }), { kind: "warning" });
      }
    } catch (error) {
      showToast(t("fw.menu.undoDeleteFailed", { error: errorMessage(error) }), { kind: "error" });
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }, [active, refresh, showToast, t]);

  useEffect(() => {
    if (!active && !busy) return;
    const onUndo = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== paneId || !enabled) return;
      event.preventDefault();
      void undo();
    };
    window.addEventListener(FW_EVENT.undoDelete, onUndo);
    return () => window.removeEventListener(FW_EVENT.undoDelete, onUndo);
  }, [active, busy, enabled, paneId, undo]);

  return { remember, canUndo: Boolean(active && !busy), undo };
}
