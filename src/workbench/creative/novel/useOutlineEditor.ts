import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import { novelOutlineNodeSave, novelOutlineNodeMove, novelOutlineNodeDelete, novelOutlineNodeDeleteImpact, novelOutlineReorder } from "./ipc";
import { canMoveOutlineNode, validateOutlineNodeDraft, type NovelOutlineNode, type OutlineNodeDraft, type NovelStoryPlanningSnapshot, type FieldErrors } from "./storyPlanning";
import { novelOutlineChapterCreate, outlineBriefRemovalCounts, type OutlineDeleteImpact } from "./outlineIpc";
import { errorText } from "./shared";
import type { NovelChapterSummary } from "./types";

type Session = { id: string | null; creating: boolean; draft: OutlineNodeDraft; baseline: OutlineNodeDraft; ids: string[]; baselineIds: string[]; revision: number | undefined };
function nodeDraft(row: NovelOutlineNode): OutlineNodeDraft {
  return { parentId: row.parentId, nodeKind: row.nodeKind, title: row.title, summary: row.summary, status: row.status, targetChapterId: row.targetChapterId, sortOrder: row.sortOrder };
}
function sameDraft(a: OutlineNodeDraft, b: OutlineNodeDraft) {
  return a.parentId === b.parentId && a.nodeKind === b.nodeKind && a.title === b.title && a.summary === b.summary && a.status === b.status && a.targetChapterId === b.targetChapterId && a.sortOrder === b.sortOrder;
}
function sameIds(a: string[], b: string[]) {
  return a.length === b.length && a.every((id) => b.includes(id));
}
function sessionFor(row: NovelOutlineNode | undefined, snapshot: NovelStoryPlanningSnapshot): Session | null {
  if (!row) return null;
  const draft = nodeDraft(row);
  const ids = snapshot.nodePlotlines.filter((link) => link.nodeId === row.id).map((link) => link.plotlineId);
  return { id: row.id, creating: false, draft, baseline: draft, ids, baselineIds: ids, revision: snapshot.outlineRevision };
}
function newSession(nodes: NovelOutlineNode[], revision: number | undefined, parentId: string | null, chapter?: NovelChapterSummary): Session {
  const baseline: OutlineNodeDraft = { parentId, nodeKind: "beat", title: "", summary: "", status: "planned", targetChapterId: null, sortOrder: nodes.filter((node) => node.parentId === parentId).length };
  const draft: OutlineNodeDraft = chapter ? {
    ...baseline, nodeKind: "chapter_ref", title: chapter.title, targetChapterId: chapter.id,
    status: chapter.wordCount > 0 ? "drafting" : "planned",
  } : baseline;
  return { id: null, creating: true, draft, baseline, ids: [], baselineIds: [], revision };
}
export function useOutlineEditor({ projectId, snapshot, initialChapter, archived, refresh, onNotice, onDirtyChange }: {
  projectId: string; snapshot: NovelStoryPlanningSnapshot; initialChapter?: NovelChapterSummary | null; archived: boolean;
  refresh: () => Promise<void>; onNotice: CreativeModuleProps["onNotice"];
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const nodes = useMemo(() => snapshot.nodes.filter((node) => !deletedIds.has(node.id)), [snapshot.nodes, deletedIds]);
  const revision = snapshot.outlineRevision;
  const [session, setSession] = useState(() => initialChapter && !archived && initialChapter.projectId === projectId
    ? newSession(nodes, revision, null, initialChapter) : sessionFor(nodes[0], snapshot));
  const [errors, setErrors] = useState<FieldErrors<keyof OutlineNodeDraft>>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OutlineDeleteImpact | null>(null);
  const [chapterToOpen, setChapterToOpen] = useState<{ id: string; open: (id: string) => void } | null>(null);
  const scopeRef = useRef({ projectId, generation: 0, active: true });
  if (scopeRef.current.projectId !== projectId) scopeRef.current = { projectId, generation: 0, active: true };
  const pending = useRef(false);
  const writtenRevision = useRef(0);
  useEffect(() => { const scope = scopeRef.current; scope.active = true; return () => { scope.active = false; scope.generation += 1; }; }, [projectId]);
  const dirty = Boolean(session && (!sameDraft(session.draft, session.baseline) || !sameIds(session.ids, session.baselineIds)));
  const latest = useRef({ session, dirty }); latest.current = { session, dirty };
  const behind = writtenRevision.current > (revision ?? 0);
  useEffect(() => { setDeleteTarget(null); }, [snapshot]);
  useEffect(() => {
    const current = latest.current;
    if (pending.current || current.dirty || current.session?.creating || writtenRevision.current > (revision ?? 0)) return;
    setSession(sessionFor(nodes.find((row) => row.id === current.session?.id) ?? nodes[0], snapshot));
  }, [nodes, snapshot, revision, saving]);
  useEffect(() => { onDirtyChange?.(dirty || saving); }, [dirty, saving, onDirtyChange]);
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  const conflict = behind || Boolean(session && session.revision !== revision);
  const selected = nodes.find((node) => node.id === session?.id) ?? null;
  const blocked = archived || missingVersion || pending.current;
  function select(node: NovelOutlineNode) {
    if (pending.current || latest.current.dirty || conflict) return;
    setSession(sessionFor(node, snapshot)); setErrors({}); setSaveError(null);
  }
  function startNew(parentId: string | null) {
    if (blocked || latest.current.dirty || conflict) return;
    setSession(newSession(nodes, revision, parentId)); setErrors({}); setSaveError(null);
  }
  function discardOutlineEdits() {
    if (pending.current || behind) return;
    setSession(sessionFor(nodes.find((node) => node.id === session?.id) ?? nodes[0], snapshot)); setErrors({}); setSaveError(null);
  }
  useModuleGuard({ id: `novel-story-planning-outline:${projectId}`, label: "大纲节点编辑", dirty: dirty || saving, discard: discardOutlineEdits });
  useEffect(() => {
    if (!chapterToOpen || saving || dirty) return;
    setChapterToOpen(null);
    chapterToOpen.open(chapterToOpen.id);
  }, [chapterToOpen, saving, dirty]);
  async function run(task: (valid: () => boolean) => Promise<void>) {
    const scope = scopeRef.current; if (pending.current || !scope.active) return;
    const generation = scope.generation; const valid = () => scopeRef.current === scope && scope.active && scope.generation === generation;
    pending.current = true; setSaving(true); setSaveError(null);
    try { await task(valid); } catch (error) { if (valid()) setSaveError(errorText(error)); }
    finally { if (valid()) { pending.current = false; setSaving(false); } }
  }
  async function save() {
    if (blocked || conflict || !session) return;
    const result = validateOutlineNodeDraft(session.draft, session.id ?? undefined);
    if (!result.ok) { setErrors(result.errors); setSaveError("请先修正标红字段"); return; }
    setErrors({});
    await run(async (valid) => {
      const saved = await novelOutlineNodeSave(projectId, result.value, session.id, session.revision, session.ids);
      if (!valid()) return;
      writtenRevision.current = session.revision! + 1;
      if (!Number.isSafeInteger(saved.revision) || !Array.isArray(saved.plotlineIds)) throw new Error("未取得保存后的大纲版本，请重新读取");
      const draft = nodeDraft(saved);
      setSession({ id: saved.id, creating: false, draft, baseline: draft, ids: saved.plotlineIds, baselineIds: saved.plotlineIds, revision: saved.revision });
      onNotice("ok", session.creating ? "大纲节点与关联已创建" : "大纲节点与关联已保存"); await refresh();
    });
  }
  async function moveNode(id: string, parent: string | null, order: number) {
    if (blocked || dirty || conflict) return;
    const result = canMoveOutlineNode(nodes, id, parent);
    if (!result.ok) { setSaveError("目标父级无效，不能移动到自身或后代节点下"); return; }
    await run(async (valid) => {
      const rows = await novelOutlineNodeMove(projectId, id, parent, order, revision);
      if (!valid()) return; writtenRevision.current = revision! + 1;
      setSession(sessionFor(rows.find((node) => node.id === id), { ...snapshot, outlineRevision: writtenRevision.current }));
      onNotice("ok", "大纲顺序已更新"); await refresh();
    });
  }
  async function createChapter(openChapter: (chapterId: string) => void, volumeId: string | null = null) {
    if (blocked || dirty || conflict || !selected || selected.nodeKind !== "chapter_ref" || !session) return;
    await run(async (valid) => {
      const result = await novelOutlineChapterCreate(projectId, selected.id, session.revision!, volumeId);
      if (!valid()) return;
      if (result.chapter.projectId !== projectId || result.node.id !== selected.id || result.node.targetChapterId !== result.chapter.id ||
          !Number.isSafeInteger(result.node.revision)) throw new Error("未取得完整的建章结果，请重新读取大纲");
      writtenRevision.current = result.node.revision;
      setSession(sessionFor(result.node, { ...snapshot, outlineRevision: result.node.revision }));
      onNotice("ok", result.created ? `已创建空白章节「${result.chapter.title}」并关联大纲` : `已关联章节「${result.chapter.title}」`);
      await refresh();
      if (valid()) setChapterToOpen({ id: result.chapter.id, open: openChapter });
    });
  }
  async function reorder(parent: string | null, ids: string[]) {
    if (blocked || dirty || conflict) return;
    await run(async (valid) => {
      const rows = await novelOutlineReorder(projectId, parent, ids, revision);
      if (!valid()) return; writtenRevision.current = revision! + 1;
      setSession(sessionFor(rows.find((node) => node.id === session?.id), { ...snapshot, outlineRevision: writtenRevision.current }));
      onNotice("ok", "同级顺序已保存"); await refresh();
    });
  }
  async function askDelete(id: string) {
    if (blocked || dirty || conflict) return;
    await run(async (valid) => {
      const preview = await novelOutlineNodeDeleteImpact(projectId, id);
      if (!valid()) return;
      if (!preview?.impact || !preview.target || preview.target.id !== id || preview.projectId !== projectId || !Number.isSafeInteger(preview.target.revision) || !preview.previewHash || !Array.isArray(preview.nodes)) throw new Error("未取得完整大纲删除预览，请重新读取");
      setDeleteTarget(preview);
    });
  }
  async function confirmDelete() {
    if (blocked || dirty || !deleteTarget) return;
    const preview = deleteTarget;
    if (!outlineBriefRemovalCounts(preview.impact).complete) {
      setSaveError("无法核实企划引用删除影响，请重新取得完整预览或更新桌面端。");
      return;
    }
    await run(async (valid) => {
      try {
        await novelOutlineNodeDelete(projectId, preview.target.id, true, preview.target.revision, preview.previewHash);
        if (!valid()) return; writtenRevision.current = preview.target.revision + 1;
        setDeletedIds(new Set(preview.nodes.map((node) => node.id))); setDeleteTarget(null); setSession(null);
        onNotice("ok", "大纲子树已删除；章节与弧光文字保留"); await refresh();
      } catch (error) { if (valid()) setDeleteTarget(null); throw error; }
    });
  }
  const setPlotlineIds: Dispatch<SetStateAction<string[]>> = (value) => setSession((s) => s ? { ...s, ids: typeof value === "function" ? value(s.ids) : value } : null);
  return { nodes, selected, selectedId: session?.id ?? null, creating: session?.creating ?? false, draft: session?.draft ?? null,
    setDraft: (draft: OutlineNodeDraft) => setSession((s) => s ? { ...s, draft } : null), plotlineIds: session?.ids ?? [], setPlotlineIds,
    errors, saving, saveError, deleteTarget, cancelDelete: () => { if (!pending.current) setDeleteTarget(null); },
    select, startNew, save, moveNode, createChapter, reorder, askDelete, confirmDelete, discardOutlineEdits, dirty, conflict, missingVersion };
}
