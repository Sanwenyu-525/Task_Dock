import { useEffect, useMemo, useRef, useState } from "react";
import type { NovelStoryThread, StoryThreadDraft, StoryThreadLinkDraft } from "./arcsThreads";
import { emptyThreadDraft, threadDraftFrom, validateThreadDraft } from "./arcsThreads";
import { novelStoryThreadSave, novelStoryThreadLinksSet, novelStoryThreadDelete, novelStoryThreadDeleteImpact } from "./ipc";
import type { NovelStoryThreadDeleteImpact } from "./threadIpc";
import { requireNovelRevision, useNovelWriteSession } from "./useNovelWriteSession";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { errorText } from "./shared";
import type { ThreadDataState } from "./useThreadData";
import type { CreativeModuleProps } from "../types";

function sameDraft(a: StoryThreadDraft, b: StoryThreadDraft) {
  return (Object.keys(a) as (keyof StoryThreadDraft)[]).every((key) => a[key] === b[key]);
}
function sameLinks(a: StoryThreadLinkDraft[], b: StoryThreadLinkDraft[]) {
  const key = (link: StoryThreadLinkDraft) => JSON.stringify([link.role, link.targetType, link.targetId, link.note]);
  const keys = new Set(a.map(key));
  return a.length === b.length && b.every((link) => keys.has(key(link)));
}
function linkDrafts(links: ThreadDataState["links"]): StoryThreadLinkDraft[] {
  return links.map(({ role, targetType, targetId, note }) => ({ role, targetType, targetId, note }));
}
type Baseline = {
  thread: NovelStoryThread | null;
  draft: StoryThreadDraft;
  links: StoryThreadLinkDraft[];
  revision?: number;
  snapshotVersion: number;
};
const emptyBaseline = (): Baseline => ({ thread: null, draft: emptyThreadDraft(), links: [], snapshotVersion: 0 });

/** 正文与关联各自保留草稿基线，但共用提交时的聚合版本。 */
export function useThreadEditor(
  { projectId, archived, onNotice }: Pick<CreativeModuleProps, "projectId" | "archived" | "onNotice">,
  data: ThreadDataState,
  filtered: NovelStoryThread[],
) {
  const session = useNovelWriteSession(projectId, archived);
  const [editorProject, setEditorProject] = useState(projectId);
  const scopeReady = editorProject === projectId;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<StoryThreadDraft>(emptyThreadDraft);
  const [links, setLinks] = useState<StoryThreadLinkDraft[]>([]);
  const [baseline, setBaseline] = useState<Baseline>(emptyBaseline);
  const [saving, setSaving] = useState(false);
  // 与真实写入票据同寿命；即使下次渲染尚未发生，导航也不能抢走提交中的对象。
  const writePending = useRef(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelStoryThreadDeleteImpact | null>(null);
  const actual = data.threads.find((row) => row.id === selectedId) ?? null;
  const actualLinks = useMemo(() => linkDrafts(data.links.filter((row) => row.threadId === selectedId)), [data.links, selectedId]);
  const dirty = !sameDraft(draft, baseline.draft) || !sameLinks(links, baseline.links);
  const missing = Boolean(!creating && selectedId && !actual && baseline.thread && data.loaded && data.snapshotVersion > baseline.snapshotVersion);
  const selected = actual ?? (selectedId === baseline.thread?.id ? baseline.thread : null);

  function adopt(thread: NovelStoryThread, nextLinks = linkDrafts(data.links.filter((row) => row.threadId === thread.id))) {
    const nextDraft = threadDraftFrom(thread);
    setSelectedId(thread.id); setCreating(false); setDraft(nextDraft); setLinks(nextLinks);
    setBaseline({ thread, draft: nextDraft, links: nextLinks, revision: thread.revision, snapshotVersion: data.snapshotVersion });
    setSaveError(null);
  }
  function reset() {
    setSelectedId(null); setCreating(false); setDraft(emptyThreadDraft()); setLinks([]);
    setBaseline(emptyBaseline()); setSaveError(null); setDeleteTarget(null);
  }
  useEffect(() => {
    reset(); writePending.current = false; setSaving(false); setEditorProject(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);
  useEffect(() => {
    if (!scopeReady || creating || saving || !data.loaded) return;
    if (!selectedId) {
      if (filtered[0]) adopt(filtered[0]);
      return;
    }
    if (!actual) {
      if (missing && !dirty) reset();
      return;
    }
    if (actual.revision !== undefined && baseline.revision !== undefined && actual.revision < baseline.revision) return;
    if (!dirty && (actual !== baseline.thread || !sameLinks(actualLinks, baseline.links))) adopt(actual, actualLinks);
    // 有草稿时不绑定外部新版本；由用户显式放弃，或提交时得到冲突。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeReady, creating, saving, data.loaded, data.snapshotVersion, selectedId, actual, actualLinks, filtered, dirty]);

  function discard() {
    if (actual && !creating) adopt(actual, actualLinks);
    else reset();
  }
  useModuleGuard({ id: `novel-story-threads:${projectId}`, label: "伏笔与线索编辑", dirty: scopeReady && dirty, discard });

  /** 筛选是列表视图行为，只有干净的详情才能交回自动选择机制。 */
  function clearSelection() {
    if (scopeReady && !dirty && !creating && !saving && !writePending.current) reset();
  }
  function navigationAllowed() {
    if (!scopeReady) return false;
    if (saving || writePending.current) {
      onNotice("info", "当前操作正在处理，请完成后再切换条目。");
      return false;
    }
    if (dirty || creating) {
      onNotice("info", "当前条目有未完成的草稿，请先保存或放弃草稿再切换。");
      return false;
    }
    return true;
  }
  function selectThread(thread: NovelStoryThread) {
    if (!scopeReady || thread.projectId !== projectId) return false;
    // 再次点击当前条目不属于切换，更不能用已保存快照替换当前草稿。
    if (!creating && selectedId === thread.id) return true;
    if (!navigationAllowed()) return false;
    adopt(thread);
    return true;
  }
  function startCreate() {
    if (archived || !navigationAllowed()) return;
    reset(); setCreating(true);
  }
  function beginWrite() {
    const ticket = session.begin();
    if (!ticket) return null;
    writePending.current = true;
    setSaving(true); setSaveError(null);
    return {
      current: ticket.current,
      finish() {
        if (ticket.finish()) {
          writePending.current = false;
          setSaving(false);
        }
      },
    };
  }

  async function saveThread() {
    if (!scopeReady || missing || (!creating && !selected) || Object.keys(validateThreadDraft(draft)).length) return;
    const ticket = beginWrite(); if (!ticket) return;
    try {
      const expected = creating ? undefined : requireNovelRevision(baseline.revision);
      const saved = await novelStoryThreadSave(projectId, draft, creating ? null : selectedId, expected);
      if (!ticket.current()) return;
      const savedDraft = threadDraftFrom(saved);
      setCreating(false); setSelectedId(saved.id); setDraft(savedDraft);
      setBaseline((prev) => ({ ...prev, thread: saved, draft: savedDraft, revision: saved.revision, snapshotVersion: data.snapshotVersion }));
      onNotice("ok", creating ? `已创建「${saved.title}」` : `已保存「${saved.title}」`);
      await data.reload();
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error);
      setSaveError(message);
      const objectName = creating ? draft.title.trim() || "新条目" : selected?.title ?? "条目";
      onNotice("error", `保存条目「${objectName}」失败：${message}`);
      await data.reloadCore();
    } finally { ticket.finish(); }
  }
  async function saveLinks() {
    if (!scopeReady || !selected || creating || missing) return;
    const ticket = beginWrite(); if (!ticket) return;
    try {
      const expected = requireNovelRevision(baseline.revision);
      const saved = await novelStoryThreadLinksSet(projectId, selected.id, links, expected);
      if (!ticket.current()) return;
      const next = linkDrafts(saved);
      setLinks(next);
      // 关联 IPC 保留数组响应；业务核心保证一次成功替换只推进一次聚合版本。
      setBaseline((prev) => ({ ...prev, links: next, revision: expected + 1, snapshotVersion: data.snapshotVersion }));
      onNotice("ok", `已保存「${selected.title}」位置与关联`);
      await data.reload();
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error);
      setSaveError(message);
      onNotice("error", `保存「${selected.title}」位置与关联失败：${message}`);
      await data.reloadCore();
    } finally { ticket.finish(); }
  }
  async function askDelete(thread: NovelStoryThread) {
    if (!scopeReady) return;
    const ticket = beginWrite(); if (!ticket) return;
    try {
      const expected = requireNovelRevision(thread.revision);
      const preview = await novelStoryThreadDeleteImpact(projectId, thread.id);
      if (!ticket.current()) return;
      if (preview?.projectId !== projectId || preview.target?.id !== thread.id || preview.target.revision !== expected ||
          !preview.previewHash || !Number.isSafeInteger(preview.impact?.links) || !Number.isSafeInteger(preview.impact.statusHistory)) {
        throw new Error("未取得当前线索的删除影响，请重新读取后预览");
      }
      setDeleteTarget(preview);
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error);
      setSaveError(message);
      onNotice("error", `预览删除「${thread.title}」失败：${message}`);
      await data.reloadCore();
    } finally { ticket.finish(); }
  }
  async function deleteThread() {
    if (!scopeReady || !deleteTarget) return;
    const { target, previewHash } = deleteTarget;
    const ticket = beginWrite(); if (!ticket) return;
    setDeleteTarget(null);
    try {
      await novelStoryThreadDelete(projectId, target.id, target.revision, previewHash);
      if (!ticket.current()) return;
      if (selectedId === target.id) reset();
      onNotice("ok", `已删除「${target.title}」`); await data.reload();
    } catch (error) {
      if (!ticket.current()) return;
      const message = errorText(error);
      setSaveError(message);
      onNotice("error", `删除「${target.title}」失败：${message}`);
      await data.reloadCore();
    } finally { ticket.finish(); }
  }
  return {
    selectedId: scopeReady ? selectedId : null, selected: scopeReady ? selected : null,
    creating: scopeReady && creating, draft: scopeReady ? draft : emptyThreadDraft(),
    links: scopeReady ? links : [], saving: scopeReady && saving, saveError: scopeReady ? saveError : null,
    deleteTarget: scopeReady ? deleteTarget : null, missing, dirty, setDraft, setLinks, askDelete, cancelDelete: () => setDeleteTarget(null),
    clearSelection, selectThread, discard, saveThread, saveLinks, deleteThread, startCreate,
  };
}
