//! 外部资料冲突列表与解决动作；从 useNovelSources 拆出的独立职责。
import { useCallback, useEffect, useRef, useState } from "react";
import { novelImportConflictList, novelImportConflictResolve, type NovelImportConflictDecision } from "../../../lib/novelSources";
import type { NovelImportConflict } from "../../../lib/contracts/models/novel-sources";
import { errorMessage } from "../../../lib/errors";
import { canAdoptSourceConflict, sameImportConflictSnapshot } from "./novelSourcesShared";

interface Params {
  open: boolean;
  projectId: string;
  archived: boolean;
  onNotice: (tone: "ok" | "info", message: string) => void;
  onImported?: () => void;
}

export type ConflictListStatus = "loading" | "ready" | "error";
type Scope = { key: string };
type ReadState = { scope: Scope; conflicts: NovelImportConflict[]; total: number; status: ConflictListStatus; error: string | null };
const EMPTY: NovelImportConflict[] = [];

export function useNovelSourceConflicts({ open, projectId, archived, onNotice, onImported }: Params) {
  const key = JSON.stringify([open, projectId, archived]);
  const scopeRef = useRef<Scope>({ key });
  if (scopeRef.current.key !== key) scopeRef.current = { key };
  const scope = scopeRef.current;
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const active = useRef({ open, projectId, archived });
  active.current = { open, projectId, archived };
  const [read, setRead] = useState<ReadState | null>(null);
  const readRef = useRef<ReadState | null>(null);
  const updateRead = useCallback((state: ReadState) => { readRef.current = state; setRead(state); }, []);
  const [resolveError, setResolveError] = useState<{ scope: Scope; message: string } | null>(null);
  const [resolveBusy, setResolveBusy] = useState<string | null>(null);
  const [stale, setStale] = useState<{ scope:Scope; records:NovelImportConflict[] } | null>(null);
  const staleRecords = stale?.scope === scope ? stale.records : EMPTY;
  function markStale(conflict: NovelImportConflict) {
    setStale(previous => ({
      scope, records: [...(previous?.scope === scope ? previous.records.filter(row => row.id !== conflict.id) : []), conflict],
    }));
  }
  function forgetStale(conflict: NovelImportConflict) {
    setStale(previous => previous?.scope === scope
      ? { scope, records:previous.records.filter(row => !sameImportConflictSnapshot(row, conflict)) } : previous);
  }
  const resolveLock = useRef(false);
  const conflictRead = useRef(0);

  const loadConflicts = useCallback(async (ownsRead?: () => boolean) => {
    if (!mounted.current || !open || scopeRef.current !== scope) return;
    const request = ++conflictRead.current;
    const isCurrent = () => mounted.current && scopeRef.current === scope && conflictRead.current === request &&
      ownsRead?.() !== false;
    const previous = readRef.current?.scope === scope ? readRef.current : null;
    updateRead({ scope, conflicts: previous?.conflicts ?? EMPTY, total: previous?.total ?? 0, status:"loading", error:null });
    try {
      const result = await novelImportConflictList(projectId, "open", 100);
      if (!isCurrent()) return;
      if (result.items.some(row => row.projectId !== projectId || row.status !== "open")) {
        throw new Error("返回的冲突不属于当前作品，请重新读取。");
      }
      updateRead({ scope, conflicts:result.items, total:result.total, status:"ready", error:null });
    } catch (err) {
      if (isCurrent()) updateRead({scope, conflicts:previous?.conflicts ?? EMPTY,total:previous?.total ?? 0,
        status:"error", error:`冲突列表读取失败：${errorMessage(err)}`});
    }
  }, [projectId, open, scope, updateRead]);
  const latestRead = useRef(loadConflicts);
  latestRead.current = loadConflicts;

  const resolveConflict = async (
    conflict: NovelImportConflict,
    resolution: NovelImportConflictDecision,
  ) => {
    if (!open || archived || !mounted.current || scopeRef.current !== scope || resolveLock.current) return;
    const isCurrent = () => mounted.current && scopeRef.current === scope;
    const list = readRef.current;
    const knownStale = staleRecords.some(row => sameImportConflictSnapshot(row, conflict));
    if (list?.scope !== scope || list.status !== "ready" ||
        !list.conflicts.some(row => sameImportConflictSnapshot(row, conflict)) ||
        (resolution === "use_source" && !canAdoptSourceConflict(conflict)) ||
        (resolution === "dismiss_stale" ? !knownStale : knownStale)) {
      setResolveError({scope,message:"冲突记录或来源状态已变化，请重新读取后再处理。"});
      return;
    }
    resolveLock.current = true;
    setResolveBusy(conflict.id);
    setResolveError(null);
    try {
      const result = await novelImportConflictResolve(projectId, conflict.id, resolution);
      if (!isCurrent()) {
        // A write may have committed while the window was closed. The newly
        // opened same project may already have read the old list; reconcile it
        // without notifying or mutating a different project.
        if (mounted.current && active.current.open && active.current.projectId === projectId) await latestRead.current();
        return;
      }
      const correctDisposition = resolution === "dismiss_stale"
        ? result.conflict.status === "dismissed" && result.conflict.resolution === null
        : result.conflict.status === "resolved" && result.conflict.resolution === resolution;
      if (result.conflict.id !== conflict.id || result.conflict.projectId !== projectId ||
          !correctDisposition || result.action !== resolution) {
        throw new Error("未取得完整冲突处理结果，请刷新后核对。");
      }
      await loadConflicts();
      if (!isCurrent()) return;
      const chapter = result.conflict.chapterTitle ? `「${result.conflict.chapterTitle}」` : "该章节";
      if (resolution === "dismiss_stale") {
        forgetStale(conflict);
        onNotice("info", "已关闭过期提醒；正文、同步基线和其他冲突均未更改");
      } else if (resolution === "use_source") {
        onNotice("ok", `${chapter}已用来源替换正文`);
        onImported?.();
      } else if (resolution === "unlink") {
        onNotice("info", `${chapter}已解除来源关联，正文已保留`);
      } else {
        onNotice("info", `${chapter}已保留本地正文`);
      }
    } catch (err) {
      if (isCurrent()) {
        const message = errorMessage(err);
        setResolveError({scope,message});
        if (resolution !== "dismiss_stale" && message.includes("import_conflict_stale")) markStale(conflict);
        else if (resolution === "dismiss_stale" && message.includes("import_conflict_current")) forgetStale(conflict);
        // A stale refusal or ambiguous result must not leave an apparently
        // current decision available. Read back the existing record; never
        // automatically issue another resolution.
        await loadConflicts();
      }
    } finally {
      resolveLock.current = false;
      if (mounted.current) setResolveBusy(null);
    }
  };

  const current = read?.scope === scope ? read : null;
  return { conflicts:current?.conflicts ?? EMPTY, conflictTotal:current?.total ?? 0, resolveBusy,
    conflictStatus:current?.status ?? "loading", conflictError:resolveError?.scope === scope ? resolveError.message : current?.error ?? null,
    staleRecords, loadConflicts, resolveConflict };
}
