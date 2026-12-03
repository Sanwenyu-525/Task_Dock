import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelVolumeList, novelReviewSnapshot, novelManuscriptRevisionList, novelManuscriptRevisionDiff, novelManuscriptRevisionGet } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelReviewSnapshot, NovelManuscriptRevisionList, NovelRevisionDiff } from "./revisionsReview";
import { errorText } from "./shared";

/** 修订读取按项目/章节代次失效；正文仅在选定版本后预览或计算 diff。 */
export function useRevisionData(projectId: string) {
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string }>>([]);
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
      const [chapterResult, volumeResult, reviewResult] = await Promise.all([
        novelChapterList(projectId), novelVolumeList(projectId), novelReviewSnapshot(projectId),
      ]);
      if (!projectCurrent() || token !== initialSeq.current) return;
      // 任一初始主数据源兑现 null/缺数组：按页面级失败分流（catch 落 loadError 与重试），
      // 不解引用空值，也不用空数组/空对象冒充成功空态。
      if (!Array.isArray(chapterResult?.chapters) || !Array.isArray(volumeResult?.volumes) || reviewResult == null) {
        throw new Error("修订初始数据返回为空");
      }
      setChapters(chapterResult.chapters);
      setVolumes(volumeResult.volumes.map(({ id, title }) => ({ id, title })));
      setSnapshot(reviewResult);
      setInitialLoaded(true);
      setChapterId((current) => chapterResult.chapters.some((chapter) => chapter.id === current) ? current : chapterResult.chapters[0]?.id ?? "");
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
      setList(result); setLoadError(null);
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
