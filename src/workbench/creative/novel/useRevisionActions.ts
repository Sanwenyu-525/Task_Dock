import { useEffect, useRef, useState, type SetStateAction } from "react";
import type { CreativeModuleProps } from "../types";
import type { NovelManuscriptRevision, RevisionSource } from "./revisionsReview";
import { novelManuscriptRevisionCreate, novelManuscriptRevisionRestore, novelManuscriptRevisionDelete, novelManuscriptRevisionPreview } from "./ipc";
import type { ManuscriptActionPreview, ManuscriptPreviewAction } from "./manuscriptIpc";
import { useNovelWriteSession, requireNovelRevision } from "./useNovelWriteSession";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { errorText } from "./shared";
import type { RevisionData } from "./useRevisionData";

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
  const [restoreTarget, setRestore] = useState<ManuscriptActionPreview | null>(null);
  const [deleteTarget, setDelete] = useState<ManuscriptActionPreview | null>(null);
  const [restoredRevisionNo, setRestoredRevisionNo] = useState<number | null>(null);
  function discard() { setOpen(false); setNote(""); setSource("manual"); creationRevision.current = undefined; }
  useEffect(() => { discard(); setBusy(false); setActionError(null); setRestore(null); setDelete(null); setRestoredRevisionNo(null); }, [projectId, data.chapterId]);
  useModuleGuard({ id: `novel-revisions:${projectId}`, label: "快照备注", dirty: createOpen && (note.length > 0 || source !== "manual"), discard });

  function setCreateOpen(value: SetStateAction<boolean>) {
    const next = typeof value === "function" ? value(createOpen) : value;
    if (!next) { discard(); return; }
    if (!createOpen) creationRevision.current = data.list?.chapter.revision;
    setOpen(true); setActionError(null);
  }
  function setRestoreTarget(value: NovelManuscriptRevision | null) {
    if (value) void preparePreview(value, "restore");
    else setRestore(null);
  }
  function setDeleteTarget(value: NovelManuscriptRevision | null) {
    if (value) void preparePreview(value, "delete");
    else setDelete(null);
  }
  async function preparePreview(value: NovelManuscriptRevision, action: ManuscriptPreviewAction) {
    if (!data.scopeReady || !data.list) return;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try {
      const preview = await novelManuscriptRevisionPreview(projectId, value.id, action);
      if (!ticket.current()) return;
      if (preview?.projectId !== projectId || preview.target?.id !== value.id || preview.target.revision !== requireNovelRevision(value.revision) ||
          preview.chapter?.id !== data.chapterId || !preview.previewHash || !preview.chapter.contentSha256) {
        throw new Error("未取得当前快照的影响预览，请重新读取版本列表");
      }
      // The project can become read-only in another window after the list was opened.
      if (preview.impact?.projectReadOnly) {
        setRestore(null); setDelete(null);
        const message = action === "restore" ? "项目当前为只读，不能恢复正文快照。" : "项目当前为只读，不能删除历史快照。";
        setActionError(message); onNotice("info", message);
        return;
      }
      if (action === "restore") {
        if (preview.impact?.retiredChapter) {
          setRestore(null);
          const message = "该章已并入其他章节。历史快照仅供查看，不能恢复为当前正文。";
          setActionError(message); onNotice("info", message);
          return;
        }
        if (!preview.impact?.canRestore || preview.chapter.revision !== requireNovelRevision(data.list.chapter.revision) ||
            !Number.isSafeInteger(preview.impact.reviewLocationsMayChange)) {
          throw new Error("当前正文已变化或无法恢复此快照，请重新读取版本列表");
        }
        setRestore(preview);
      } else {
        if (typeof preview.impact?.canDelete !== "boolean" || preview.chapter.historyRevision !== requireNovelRevision(data.list.chapter.historyRevision) ||
            !Number.isSafeInteger(preview.impact.reviewReferencesCleared)) {
          throw new Error("稿件历史已变化或无法删除此快照，请重新读取版本列表");
        }
        setDelete(preview);
      }
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setActionError(message); onNotice("error", message);
      await data.loadVersions(data.chapterId, data.selectedId);
    } finally { if (ticket.finish()) setBusy(false); }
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
    const { target, chapter, previewHash } = restoreTarget;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null); setRestoredRevisionNo(null);
    try {
      const saved = await novelManuscriptRevisionRestore(projectId, target.id, chapter.contentSha256, chapter.revision, previewHash);
      if (!ticket.current()) return;
      setRestore(null); data.setCompareId(null); await data.loadVersions(data.chapterId, target.id);
      if (ticket.current()) setRestoredRevisionNo(saved.restoredFromRevisionNo);
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error); setRestore(null); setActionError(message); onNotice("error", message);
      await data.loadVersions(data.chapterId, data.selectedId);
    } finally { if (ticket.finish()) setBusy(false); }
  }
  async function deleteSnapshot() {
    if (!data.scopeReady || !deleteTarget?.impact.canDelete) return;
    const { target, chapter, previewHash } = deleteTarget;
    const ticket = session.begin(); if (!ticket) return;
    setBusy(true); setActionError(null);
    try {
      await novelManuscriptRevisionDelete(projectId, target.id, requireNovelRevision(target.revision), chapter.historyRevision, previewHash);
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
    restoreTarget, setRestoreTarget, deleteTarget, setDeleteTarget, restoredRevisionNo, createSnapshot, restore, deleteSnapshot };
}
