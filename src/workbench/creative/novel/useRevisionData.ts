import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelVolumeList, novelReviewSnapshot, novelManuscriptRevisionList, novelManuscriptRevisionDiff, novelManuscriptRevisionGet } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelReviewSnapshot, NovelManuscriptRevisionList, NovelRevisionDiff } from "./revisionsReview";
import { errorText } from "./shared";
import { readNovelDirectory } from "./readNovelDirectory";

// Window-session navigation only. Keep bounded, project-scoped IDs/fingerprints;
// never retain private manuscript text, rendered diffs, or pending operations.
type SnapshotRef = { id: string; hash: string };
type RevisionView = { chapter: string; before: SnapshotRef | null; after: SnapshotRef | null };
const recentViews = new Map<string, RevisionView>();
function rememberView(project: string, view: RevisionView) {
  recentViews.delete(project);
  recentViews.set(project, view);
  if (recentViews.size > 12) recentViews.delete(recentViews.keys().next().value!);
}

/** 修订读取按项目/章节代次失效；正文仅在选定版本后预览或计算 diff。 */
export function useRevisionData(projectId: string, explicitNavigation = false) {
  const resume = useRef<{project: string; view: RevisionView | null} | null>(null);
  if (resume.current?.project !== projectId) {
    resume.current = { project: projectId, view: recentViews.get(projectId) ?? null };
  }
  // A deep link takes priority even when it arrives during the directory/list read.
  if (explicitNavigation) resume.current.view = null;
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Awaited<ReturnType<typeof novelVolumeList>>["volumes"]>([]);
  const [snapshot, setSnapshot] = useState<NovelReviewSnapshot | null>(null);
  const [chapterId, setChapterId] = useState("");
  const [loadedList, setList] = useState<NovelManuscriptRevisionList | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [dataProject, setDataProject] = useState(projectId);
  const [initialLoaded, setInitialLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diffState, setDiff] = useState<{ key: string; value: NovelRevisionDiff } | null>(null);
  const [preview, setPreview] = useState<{ id: string; content: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const mounted = useRef(false);
  const scope = useRef({ projectId, chapterId, projectEpoch: 0, chapterEpoch: 0 });
  const initialSeq = useRef(0), listSeq = useRef(0), diffSeq = useRef(0), previewSeq = useRef(0);
  if (scope.current.projectId !== projectId) {
    scope.current.projectId = projectId; scope.current.projectEpoch += 1;
    initialSeq.current += 1; listSeq.current += 1; diffSeq.current += 1; previewSeq.current += 1;
  }
  if (scope.current.chapterId !== chapterId) {
    scope.current.chapterId = chapterId; scope.current.chapterEpoch += 1;
    listSeq.current += 1; diffSeq.current += 1; previewSeq.current += 1;
  }
  const { projectEpoch, chapterEpoch } = scope.current;
  const projectCurrent = () => mounted.current && scope.current.projectId === projectId && scope.current.projectEpoch === projectEpoch;
  const chapterCurrent = () => projectCurrent() && scope.current.chapterEpoch === chapterEpoch;
  const scopeReady = dataProject === projectId;
  const list = scopeReady && loadedList?.chapter.id === chapterId ? loadedList : null;
  const selected = list?.revisions.find((row) => row.id === selectedId) ?? null;
  const diffKey = JSON.stringify([projectId, projectEpoch, chapterId, chapterEpoch, selectedId, compareId,
    list?.chapter.contentSha256, list?.chapter.revision, list?.chapter.historyRevision]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; initialSeq.current += 1; listSeq.current += 1; diffSeq.current += 1; previewSeq.current += 1; };
  }, []);

  const loadInitial = useCallback(async () => {
    if (!projectCurrent()) return;
    const token = ++initialSeq.current;
    try {
      const [directory, reviewResult] = await Promise.all([
        readNovelDirectory(projectId, novelChapterList, novelVolumeList, () => projectCurrent() && token === initialSeq.current),
        novelReviewSnapshot(projectId),
      ]);
      if (!projectCurrent() || token !== initialSeq.current) return;
      if (reviewResult == null) {
        throw new Error("修订初始数据返回为空");
      }
      setChapters(directory.chapters);
      setVolumes(directory.volumes);
      setSnapshot(reviewResult);
      setInitialLoaded(true);
      const lastChapter = resume.current?.view?.chapter;
      setChapterId((current) => directory.chapters.some((chapter) => chapter.id === current) ? current
        : directory.chapters.find(chapter => chapter.projectId === projectId && chapter.id === lastChapter)?.id
          ?? directory.chapters[0]?.id ?? "");
      setLoadError(null);
    } catch (error) {
      if (projectCurrent() && token === initialSeq.current) setLoadError(errorText(error));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectEpoch]);

  const loadVersions = useCallback(async (chapter: string, keepId: string | null = null) => {
    if (!chapterCurrent() || chapter !== scope.current.chapterId) return;
    const token = ++listSeq.current;
    if (!chapter) { setList(null); setSelectedId(null); return; }
    try {
      const result = await novelManuscriptRevisionList(projectId, chapter);
      if (!chapterCurrent() || token !== listSeq.current) return;
      if (result.chapter.id !== chapter || result.revisions.some(row => row.projectId !== projectId || row.chapterId !== chapter)) {
        throw new Error("版本列表与所选章节不一致，请刷新。");
      }
      const last = resume.current?.view;
      if (resume.current) resume.current.view = null;
      setList(result); setLoadError(null);
      const exists = (ref: SnapshotRef) => result.revisions.some(row => row.id === ref.id && row.contentSha256 === ref.hash);
      if (!keepId && last?.chapter === chapter && last.before && exists(last.before) && (!last.after || exists(last.after))) {
        setSelectedId(last.before.id); setCompareId(last.after?.id ?? null); return;
      }
      setCompareId(current => current && result.revisions.some(row => row.id === current) ? current : null);
      setSelectedId(keepId && result.revisions.some((revision) => revision.id === keepId) ? keepId : result.revisions[0]?.id ?? null);
    } catch (error) {
      if (!chapterCurrent() || token !== listSeq.current) return;
      setLoadError(errorText(error));
      setList((current) => current?.chapter.id === chapter ? current : null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, projectEpoch, chapterEpoch]);

  useEffect(() => {
    setDataProject(projectId); setInitialLoaded(false); setChapters([]); setVolumes([]); setSnapshot(null); setChapterId("");
    setList(null); setSelectedId(null); setCompareId(null); setDiff(null); setLoadError(null);
    setActionError(null); setPreview(null); setPreviewOpen(false); setPreviewError(null);
    void loadInitial();
  }, [projectId, loadInitial]);

  useEffect(() => {
    setCompareId(null); setDiff(null); setSelectedId(null); setActionError(null);
    if (!scopeReady) return;
    void loadVersions(chapterId);
  }, [chapterId, loadVersions, scopeReady]);

  // Record only a fully resolved current chapter/version pair; an unloaded list,
  // a pending deep link or an obsolete selection must not replace the last view.
  useEffect(() => {
    if (!scopeReady || !list || resume.current?.view || explicitNavigation) return;
    const other = compareId ? list.revisions.find(row => row.id === compareId) : undefined;
    if ((list.revisions.length && !selected) || (compareId && !other)) return;
    rememberView(projectId, { chapter: chapterId,
      before: selected ? {id: selected.id, hash: selected.contentSha256} : null,
      after: other ? {id: other.id, hash: other.contentSha256} : null });
  }, [projectId, scopeReady, list, chapterId, selected, compareId, explicitNavigation]);

  useEffect(() => {
    const token = ++diffSeq.current;
    if (!scopeReady || !selected || !chapterId) { setDiff(null); setBusy(false); return; }
    let cancelled = false;
    setBusy(true); setActionError(null);
    novelManuscriptRevisionDiff(projectId, chapterId, selected.id, compareId)
      .then((value) => { if (!cancelled && chapterCurrent() && token === diffSeq.current) setDiff({ key: diffKey, value }); })
      .catch((error) => {
        if (!cancelled && chapterCurrent() && token === diffSeq.current) { setActionError(errorText(error)); setDiff(null); }
      })
      .finally(() => { if (!cancelled && chapterCurrent() && token === diffSeq.current) setBusy(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [diffKey, scopeReady, selected?.id]);

  useEffect(() => { previewSeq.current += 1; setPreview(null); setPreviewOpen(false); setPreviewLoading(false); setPreviewError(null); },
    [projectId, chapterId, selectedId]);

  async function togglePreview() {
    if (!scopeReady || !chapterCurrent() || !selected) return;
    if (previewOpen) { setPreviewOpen(false); return; }
    if (preview?.id === selected.id) { setPreviewOpen(true); return; }
    const token = ++previewSeq.current;
    setPreviewLoading(true); setPreviewError(null);
    try {
      const detail = await novelManuscriptRevisionGet(projectId, selected.id);
      if (!chapterCurrent() || token !== previewSeq.current) return;
      setPreview({ id: detail.id, content: detail.content }); setPreviewOpen(true);
    } catch (error) {
      if (chapterCurrent() && token === previewSeq.current) setPreviewError(errorText(error));
    } finally { if (chapterCurrent() && token === previewSeq.current) setPreviewLoading(false); }
  }
  return {
    scopeReady, initialLoaded: scopeReady && initialLoaded, chapters: scopeReady ? chapters : [], volumes: scopeReady ? volumes : [], snapshot: scopeReady ? snapshot : null,
    chapterId: scopeReady ? chapterId : "", list, selectedId: scopeReady ? selectedId : null, selected,
    compareId: scopeReady ? compareId : null, diff: scopeReady && diffState?.key === diffKey ? diffState.value : null,
    busy: scopeReady && busy, loadError: scopeReady ? loadError : null, actionError: scopeReady ? actionError : null,
    preview: scopeReady ? preview : null, previewOpen: scopeReady && previewOpen,
    previewLoading: scopeReady && previewLoading, previewError: scopeReady ? previewError : null,
    setChapterId, setSelectedId, setCompareId, setPreviewError, setPreviewOpen, loadInitial, loadVersions, togglePreview,
    reload: async () => { await Promise.allSettled([loadInitial(), loadVersions(chapterId, selectedId)]); },
  };
}
export type RevisionData = ReturnType<typeof useRevisionData>;
