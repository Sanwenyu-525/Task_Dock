import { useEffect, useRef, useState, type SetStateAction } from "react";
import type { CreativeModuleProps } from "../types";
import type { NovelManuscriptRevision, RevisionSource } from "./revisionsReview";
import { novelManuscriptRevisionCreate, novelManuscriptRevisionRestore, novelManuscriptRevisionDelete } from "./ipc";
import { useNovelWriteSession, requireNovelRevision } from "./useNovelWriteSession";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { errorText } from "./shared";
import type { RevisionData } from "./useRevisionData";

type RestoreTarget = NovelManuscriptRevision & { expectedContentSha256: string; expectedRevision?: number };
type DeleteTarget = NovelManuscriptRevision & { expectedHistoryRevision?: number };
/** 确认与快照备注绑定打开时的版本；后续回读不能替换确认基线。 */
export function useRevisionActions(
  { projectId, archived, onNotice }: Pick<CreativeModuleProps, "projectId" | "archived" | "onNotice">,
  data: RevisionData,
) {
  const session = useNovelWriteSession(JSON.stringify([projectId, data.chapterId]), archived);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [source, setSource] = useState<RevisionSource>("manual");
  const [note, setNote] = useState("");
  const [createOpen, setOpen] = useState(false);
  const creationRevision = useRef<number | undefined>(undefined);
  const [restoreTarget, setRestore] = useState<RestoreTarget | null>(null);
  const [deleteTarget, setDelete] = useState<DeleteTarget | null>(null);
  function discard() { setOpen(false); setNote(""); setSource("manual"); creationRevision.current = undefined; }
  useEffect(() => { discard(); setBusy(false); setActionError(null); setRestore(null); setDelete(null); }, [projectId, data.chapterId]);
  useModuleGuard({ id: `novel-revisions:${projectId}`, label: "快照备注", dirty: createOpen && (note.length > 0 || source !== "manual"), discard });

  function setCreateOpen(value: SetStateAction<boolean>) {
    const next = typeof value === "function" ? value(createOpen) : value;
    if (!next) { discard(); return; }
    if (!createOpen) creationRevision.current = data.list?.chapter.revision;
    setOpen(true); setActionError(null);
  }
  function setRestoreTarget(value: NovelManuscriptRevision | null) {
    setRestore(value ? { ...value, expectedContentSha256: data.list?.chapter.contentSha256 ?? "", expectedRevision: data.list?.chapter.revision } : null);
  }
  function setDeleteTarget(value: NovelManuscriptRevision | null) {
    setDelete(value ? { ...value, expectedHistoryRevision: data.list?.chapter.historyRevision } : null);
  }
  async function createSnapshot() {
    if (!data.scopeReady || !data.list || !createOpen) return;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try {
      const saved = await novelManuscriptRevisionCreate(projectId, data.chapterId, { source, note }, requireNovelRevision(creationRevision.current));
      if (!ticket.current()) return;
      discard(); await data.loadVersions(data.chapterId, saved.id);
      if (ticket.current()) onNotice("ok", `已创建第 ${saved.revisionNo} 版快照`);
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setActionError(message); onNotice("error", message);
      await data.loadVersions(data.chapterId, data.selectedId);
    } finally { if (ticket.finish()) setBusy(false); }
  }
  async function restore() {
    if (!data.scopeReady || !restoreTarget) return;
    const target = restoreTarget;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try {
      const saved = await novelManuscriptRevisionRestore(projectId, target.id, target.expectedContentSha256, requireNovelRevision(target.expectedRevision));
      if (!ticket.current()) return;
      setRestore(null); await data.loadVersions(data.chapterId, target.id);
      if (ticket.current()) onNotice("ok", `已恢复第 ${saved.restoredFromRevisionNo} 版；恢复前正文已保存为自动快照`);
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setRestore(null); setActionError(message); onNotice("error", message);
      await data.loadVersions(data.chapterId, data.selectedId);
    } finally { if (ticket.finish()) setBusy(false); }
  }
  async function deleteSnapshot() {
    if (!data.scopeReady || !deleteTarget) return;
    const target = deleteTarget;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try {
      await novelManuscriptRevisionDelete(projectId, target.id, requireNovelRevision(target.revision), requireNovelRevision(target.expectedHistoryRevision));
      if (!ticket.current()) return;
      setDelete(null); await data.loadVersions(data.chapterId, data.selectedId === target.id ? null : data.selectedId);
      if (ticket.current()) onNotice("ok", `已删除第 ${target.revisionNo} 版快照`);
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setDelete(null); setActionError(message); onNotice("error", message);
      await data.loadVersions(data.chapterId, data.selectedId);
    } finally { if (ticket.finish()) setBusy(false); }
  }
  return { busy, actionError, source, setSource, note, setNote, createOpen, setCreateOpen,
    restoreTarget, setRestoreTarget, deleteTarget, setDeleteTarget, createSnapshot, restore, deleteSnapshot };
}
