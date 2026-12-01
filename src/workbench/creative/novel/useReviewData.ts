import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelReviewSnapshot, novelScenePlanningSnapshot, novelVolumeList } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import type { NovelReviewSnapshot } from "./revisionsReview";
import { errorText } from "./shared";

/** 核心和辅助读取分别降级；项目代次同步失效，刷新失败保留当前草稿依赖的数据。 */
export function useReviewData(projectId: string) {
  const [snapshot, setSnapshot] = useState<NovelReviewSnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [auxError, setAuxError] = useState<string | null>(null);
  const [dataEpoch, setDataEpoch] = useState(0);
  const scope = useRef({ projectId, epoch: 0 });
  const seq = useRef(0), mounted = useRef(false);
  if (scope.current.projectId !== projectId) {
    scope.current = { projectId, epoch: scope.current.epoch + 1 };
    seq.current += 1;
  }
  const epoch = scope.current.epoch;
  const current = useCallback(() => mounted.current && scope.current.epoch === epoch, [epoch]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; seq.current += 1; };
  }, []);
  const load = useCallback(async (showSpinner = false) => {
    if (!current()) return;
    const token = ++seq.current;
    if (showSpinner) setLoading(true);
    setLoadError(null); setAuxError(null);
    const [core, aux] = await Promise.all([
      novelReviewSnapshot(projectId).then(
        value => ({ ok: true as const, value }), error => ({ ok: false as const, error }),
      ),
      Promise.allSettled([novelChapterList(projectId), novelScenePlanningSnapshot(projectId), novelVolumeList(projectId)]),
    ]);
    if (!current() || token !== seq.current) return;
    if (core.ok) setSnapshot(core.value);
    else setLoadError(errorText(core.error));
    const [chapterResult, sceneResult, volumeResult] = aux;
    const failed: string[] = [], notes: string[] = [];
    if (chapterResult.status === "fulfilled") setChapters(chapterResult.value.chapters);
    else { failed.push("章节"); notes.push(errorText(chapterResult.reason)); }
    if (sceneResult.status === "fulfilled") setScenes(sceneResult.value.scenes);
    else { failed.push("场景"); notes.push(errorText(sceneResult.reason)); }
    if (volumeResult.status === "fulfilled") setVolumes(volumeResult.value.volumes.map(({ id, title }) => ({ id, title })));
    else { failed.push("卷"); notes.push(errorText(volumeResult.reason)); }
    setAuxError(failed.length ? `辅助数据（${failed.join("、")}）读取失败：${notes.join("；")}。位置选择已降级；轮次与问题不受影响。` : null);
    setLoading(false);
  }, [projectId, epoch, current]);
  useEffect(() => {
    setDataEpoch(epoch); setSnapshot(null); setChapters([]); setScenes([]); setVolumes([]);
    setLoading(true); setLoadError(null); setAuxError(null);
    void load(true);
  }, [load, epoch]);
  const ready = dataEpoch === epoch;
  return { snapshot: ready ? snapshot : null, chapters: ready ? chapters : [], scenes: ready ? scenes : [],
    volumes: ready ? volumes : [], loading: !ready || loading, loadError: ready ? loadError : null,
    auxError: ready ? auxError : null, load, epoch, current };
}
