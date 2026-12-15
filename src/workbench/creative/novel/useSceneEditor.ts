import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { normalizeError } from "../../../lib/errors";
import type { CreativeModuleProps } from "../types";
import type { SceneData } from "./useSceneData";
import { novelSceneDelete, novelSceneDeleteImpact, novelSceneReorder, novelSceneSave } from "./ipc";
import type { SavedScene, SceneDeleteImpact } from "./sceneIpc";
import { emptySceneDraft, sceneDraftFrom, validateSceneDraft, type NovelScenePlan, type SceneLinkDraft, type ScenePlanDraft } from "./timelineScene";
import { errorText } from "./shared";

type Session = { id: string | null; row: NovelScenePlan | null; creating: boolean; draft: ScenePlanDraft; links: SceneLinkDraft[]; baseline: string; revision: number | undefined };
const signature = (draft: ScenePlanDraft, links: SceneLinkDraft[]) => JSON.stringify({ draft, links });
function sessionFor(row: NovelScenePlan | undefined, data: SceneData): Session | null {
  if (!row) return null;
  const draft = sceneDraftFrom(row);
  const links = data.links.filter((link) => link.sceneId === row.id).map(({ entityType, entityId, role, note }) => ({ entityType, entityId, role, note }));
  return { id: row.id, row, creating: false, draft, links, baseline: signature(draft, links), revision: data.sceneRevision };
}
export function useSceneEditor({ projectId, data, archived, refresh, onNotice }: {
  projectId: string; data: SceneData; archived: boolean; refresh: () => Promise<void>; onNotice: CreativeModuleProps["onNotice"];
}) {
  const [chapterId, setChapterId] = useState("");
  const [session, setSession] = useState<Session | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [movingSceneId, setMovingSceneId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<SceneDeleteImpact | null>(null);
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const pending = useRef(false);
  const writtenRevision = useRef(0);
  const scope = useRef({ projectId, active: true });
  useEffect(() => { const current = scope.current; current.active = true; return () => { current.active = false; }; }, []);
  const revision = data.sceneRevision;
  const previewContext = useRef({ projectId, archived, revision }); previewContext.current = { projectId, archived, revision };
  const dirty = Boolean(session && signature(session.draft, session.links) !== session.baseline);
  const latest = useRef({ session, dirty }); latest.current = { session, dirty };
  const behind = writtenRevision.current > (revision ?? 0);
  const committed = behind ? session?.row : null;
  const scenes = useMemo(() => {
    const rows = data.scenes.filter(row => !deletedIds.has(row.id));
    if (!committed) return rows;
    if (!rows.some(row => row.id === committed.id)) return [...rows, committed];
    return rows.map(row => row.id === committed.id ? committed : row);
  }, [data.scenes, deletedIds, committed]);
  const conflict = behind || Boolean(session && session.revision !== revision);
  const missingVersion = !Number.isSafeInteger(revision) || revision! < 0;
  const blocked = archived || saving || missingVersion || conflict;
  const selected = (behind ? session?.row : scenes.find((row) => row.id === session?.id)) ?? session?.row ?? null;
  const movingChapter = !archived && movingSceneId !== null && movingSceneId === session?.id;
  // 同版本回读会重建数组；仅业务版本或作用域变化使确认失效，引用影响仍由提交指纹复核。
  useEffect(() => { setDeleteTarget(null); }, [projectId, archived, revision]);
  useEffect(() => { setMovingSceneId(null); }, [session?.id, projectId, archived]);
  useEffect(() => {
    if (pending.current || latest.current.dirty || latest.current.session?.creating || writtenRevision.current > (revision ?? 0)) return;
    const current = latest.current.session;
    const live = data.scenes.find((row) => row.id === current?.id && !deletedIds.has(row.id));
    const chapter = live?.chapterId ?? (data.chapters.some((row) => row.id === chapterId) ? chapterId : data.chapters[0]?.id ?? "");
    setChapterId(chapter);
    setSession(sessionFor(live ?? data.scenes.find((row) => row.chapterId === chapter && !deletedIds.has(row.id)), data));
  }, [data.scenes, data.links, data.chapters, revision, chapterId, saving, deletedIds]);
  function navigationAllowed() {
    if (pending.current || latest.current.dirty || behind) { onNotice("info", "请先保存或放弃当前场景草稿，再切换或调整顺序"); return false; }
    return true;
  }
  function selectScene(row: NovelScenePlan) {
    if (!navigationAllowed()) return;
    setChapterId(row.chapterId); setSession(sessionFor(row, data)); setSaveError(null);
  }
  function selectChapter(chapter: string) {
    if (!navigationAllowed()) return;
    setChapterId(chapter); setSession(sessionFor(scenes.find((row) => row.chapterId === chapter), data)); setSaveError(null);
  }
  function startCreate() {
    if (blocked || !chapterId || !navigationAllowed()) return;
    const draft = emptySceneDraft(chapterId, scenes.filter((row) => row.chapterId === chapterId).length);
    setSession({ id: null, row: null, creating: true, draft, links: [], baseline: signature(draft, []), revision }); setSaveError(null);
  }
  function discard() {
    if (pending.current) return;
    if (behind) { void refresh(); return; }
    const current = scenes.find((row) => row.id === session?.id) ?? scenes.find((row) => row.chapterId === chapterId);
    setChapterId(current?.chapterId ?? chapterId); setSession(sessionFor(current, data)); setSaveError(null);
  }
  useModuleGuard({ id: `novel-scene:${projectId}`, label: "场景编辑", dirty: dirty || saving, discard });
  async function run(task: (valid: () => boolean) => Promise<void>) {
    if (pending.current || !scope.current.active) return;
    const current = scope.current; const valid = () => current.active && scope.current === current;
    pending.current = true; setSaving(true); setSaveError(null);
    try { await task(valid); } catch (error) { if (valid()) setSaveError(errorText(error)); }
    finally { if (valid()) { pending.current = false; setSaving(false); } }
  }
  function acceptSaved(saved: SavedScene, expected: number, chapter: string, sceneId: string | null) {
    writtenRevision.current = expected + 1;
    if (!saved || saved.projectId !== projectId || (sceneId && saved.id !== sceneId) || saved.chapterId !== chapter
      || !Number.isSafeInteger(saved.revision) || saved.revision < writtenRevision.current || !Array.isArray(saved.links)) {
      throw new Error("未取得保存后的完整场景版本，请重新读取");
    }
    writtenRevision.current = saved.revision;
    setChapterId(saved.chapterId);
    setSession(sessionFor(saved, { ...data, links: saved.links, sceneRevision: saved.revision }));
  }
  async function saveScene() {
    if (blocked || !session) return;
    const errors = validateSceneDraft(session.draft);
    if (Object.keys(errors).length) { setSaveError(Object.values(errors)[0] ?? "请检查场景字段"); return; }
    await run(async (valid) => {
      const saved = await novelSceneSave(projectId, session.draft, session.id, session.revision, session.links);
      if (!valid()) return;
      acceptSaved(saved, session.revision!, session.draft.chapterId, session.id);
      onNotice("ok", session.creating ? "场景与关联已创建" : "场景与关联已保存"); await refresh();
    });
  }
  function openChapterMove() {
    if (blocked || dirty || !session?.id || !session.row || deleteTarget) return;
    setSaveError(null);
    setMovingSceneId(session.id);
  }
  async function moveToChapter(destination: { value: string; label: string }, expected: number, onMoved: () => void) {
    if (!movingChapter || blocked || dirty || !session?.row || !session.id || session.revision !== expected
      || session.row.projectId !== projectId || session.row.chapterId === destination.value
      || !data.chapters.some(row => row.id === destination.value && row.projectId === projectId)) return;
    const draft = { ...session.draft, chapterId: destination.value };
    const sceneId = session.id;
    await run(async valid => {
      let saved: SavedScene;
      try {
        saved = await novelSceneSave(projectId, draft, sceneId, expected, undefined, true);
      } catch (cause) {
        const { code } = normalizeError(cause);
        if (valid() && (code === "CONFLICT" || code === "NOT_FOUND")) await refresh();
        throw cause;
      }
      if (!valid()) return;
      acceptSaved(saved, expected, destination.value, sceneId);
      setMovingSceneId(null);
      onMoved();
      onNotice("ok", `场景「${saved.title}」已移至「${destination.label}」末尾`);
      await refresh();
    });
  }
  async function moveScene(row: NovelScenePlan, direction: -1 | 1) {
    if (blocked || !navigationAllowed()) return;
    const siblings = scenes.filter((s) => s.chapterId === row.chapterId).sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    const index = siblings.findIndex((s) => s.id === row.id); const target = index + direction;
    if (index < 0 || target < 0 || target >= siblings.length) return;
    const ids = siblings.map((s) => s.id); [ids[index], ids[target]] = [ids[target], ids[index]];
    await run(async (valid) => {
      const rows = await novelSceneReorder(projectId, row.chapterId, ids, revision);
      if (!valid()) return; writtenRevision.current = revision! + 1;
      setSession(sessionFor(rows.find((s) => s.id === session?.id), { ...data, sceneRevision: writtenRevision.current }));
      await refresh();
    });
  }
  async function askDelete(row: NovelScenePlan) {
    if (blocked || !navigationAllowed()) return;
    await run(async (valid) => {
      const preview = await novelSceneDeleteImpact(projectId, row.id);
      if (!valid() || previewContext.current.projectId !== projectId || previewContext.current.archived) return;
      if (previewContext.current.revision !== revision) throw new Error("场景已更新，请重新预览");
      const counts = ["scenesDeleted", "sceneLinksRemoved", "chaptersDeleted", "presentationsDetached", "arcNodesDetached", "relationStagesDetached", "threadHistoryDetached", "reviewIssuesDetached", "reviewRoundsTouched", "findingsDetached", "weakThreadLinksPreserved", "weakFindingsPreserved", "weakEvidencePreserved", "weakRunsPreserved"] as const;
      const preserved = preview?.impact?.objectResearchPreserved ?? 0;
      if (preview?.projectId !== projectId || preview.target?.id !== row.id || preview.target?.revision !== revision || typeof preview.previewHash !== "string" || !preview.previewHash || !Array.isArray(preview.target.links) || !preview.impact || counts.some((field) => !Number.isSafeInteger(preview.impact[field]) || preview.impact[field] < 0) || !Number.isSafeInteger(preserved) || preserved < 0) throw new Error("未取得完整删除预览，请重新读取场景");
      setDeleteTarget(preview);
    });
  }
  async function deleteScene() {
    if (blocked || dirty || !deleteTarget) return;
    const preview = deleteTarget;
    if (preview.projectId !== projectId || preview.target.revision !== revision) { setDeleteTarget(null); setSaveError("场景已更新，请重新预览"); return; }
    await run(async (valid) => {
      try {
        await novelSceneDelete(projectId, preview.target.id, preview.target.revision, preview.previewHash);
        if (!valid()) return; writtenRevision.current = preview.target.revision + 1;
        setDeletedIds((ids) => new Set([...ids, preview.target.id])); setSession(null); setDeleteTarget(null);
        onNotice("ok", "场景已删除，正文与历史文字保留"); await refresh();
      } catch (error) { if (valid()) setDeleteTarget(null); throw error; }
    });
  }
  const setDraft: Dispatch<SetStateAction<ScenePlanDraft>> = (value) => setSession((s) => s ? { ...s, draft: typeof value === "function" ? value(s.draft) : value } : null);
  const setLinks: Dispatch<SetStateAction<SceneLinkDraft[]>> = (value) => setSession((s) => s ? { ...s, links: typeof value === "function" ? value(s.links) : value } : null);
  return { chapterId, selected, selectedId: session?.id ?? null, creating: session?.creating ?? false, draft: session?.draft ?? emptySceneDraft(chapterId, 0), links: session?.links ?? [], setDraft, setLinks,
    movingChapter, openChapterMove, closeChapterMove: () => { if (!pending.current) setMovingSceneId(null); }, moveToChapter,
    saving, saveError, deleteTarget, askDelete, cancelDelete: () => { if (!pending.current) setDeleteTarget(null); }, deleteScene,
    selectScene, selectChapter, startCreate, saveScene, saveSceneLinks: saveScene, moveScene, dirty, conflict, missingVersion, blocked, discard, scenes };
}
