import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelReviewSnapshot, novelScenePlanningSnapshot, novelVolumeList } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import type { NovelReviewSnapshot } from "./revisionsReview";
import { errorText } from "./shared";
import { readNovelChapterPages } from "./readNovelDirectory";

/** 核心和辅助读取分别降级；项目代次同步失效，刷新失败保留当前草稿依赖的数据。 */
export function useReviewData(projectId: string) {
  const [snapshot, setSnapshot] = useState<NovelReviewSnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string; sortOrder: number }>>([]);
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
      Promise.allSettled([
        readNovelChapterPages(projectId, novelChapterList, () => current() && token === seq.current),
        novelScenePlanningSnapshot(projectId), novelVolumeList(projectId),
      ]),
    ]);
    if (!current() || token !== seq.current) return;
    // 核心快照兑现 null/undefined：按主数据失败分流，落页面级错误与重试；不停在加载态、不渲染空正文。
    if (core.ok) {
      if (core.value == null) setLoadError("审校快照返回为空");
      else setSnapshot(core.value);
    } else setLoadError(errorText(core.error));
    const [chapterResult, sceneResult, volumeResult] = aux;
    const failed: string[] = [], notes: string[] = [];
    // 辅助组兑现 null/缺数组：归入该组局部失败，保留旧列表，不用空数组冒充成功空态。
    if (chapterResult.status === "fulfilled" && Array.isArray(chapterResult.value?.chapters)) {
      setChapters(chapterResult.value.chapters);
    } else {
      failed.push("章节");
      notes.push(chapterResult.status === "fulfilled" ? "章节数据返回为空" : errorText(chapterResult.reason));
    }
    if (sceneResult.status === "fulfilled" && Array.isArray(sceneResult.value?.scenes)) {
      setScenes(sceneResult.value.scenes);
    } else {
      failed.push("场景");
      notes.push(sceneResult.status === "fulfilled" ? "场景数据返回为空" : errorText(sceneResult.reason));
    }
    const snapshotVolumes = chapterResult.status === "fulfilled" ? chapterResult.value.volumes : undefined;
    if (snapshotVolumes) {
      setVolumes(snapshotVolumes);
    } else if (volumeResult.status === "fulfilled" && Array.isArray(volumeResult.value?.volumes) && !volumeResult.value.truncated) {
      setVolumes(volumeResult.value.volumes);
    } else {
      failed.push("卷");
      notes.push(volumeResult.status === "fulfilled" ? "卷数据返回为空" : errorText(volumeResult.reason));
    }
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
