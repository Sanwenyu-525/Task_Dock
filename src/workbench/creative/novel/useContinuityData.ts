import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelContinuitySnapshot, novelScenePlanningSnapshot } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import type { NovelContinuitySnapshot } from "./continuity";
import { errorText } from "./shared";

/** 核心/辅助读取独立降级；项目代次同步失效，刷新不卸载原因草稿。 */
export function useContinuityData(projectId: string) {
  const [snapshot, setSnapshot] = useState<NovelContinuitySnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [auxError, setAuxError] = useState<string | null>(null);
  const [dataEpoch, setDataEpoch] = useState(0);
  const scope = useRef({ projectId, epoch: 0 });
  const seq = useRef(0), mounted = useRef(false);
  if (scope.current.projectId !== projectId) {
    scope.current = { projectId, epoch: scope.current.epoch + 1 }; seq.current += 1;
  }
  const epoch = scope.current.epoch;
  const current = useCallback(() => mounted.current && scope.current.epoch === epoch, [epoch]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; seq.current += 1; }; }, []);
  const loadAll = useCallback(async (showSpinner = true) => {
    if (!current()) return;
    const token = ++seq.current;
    if (showSpinner) setLoading(true);
    setLoadError(null); setAuxError(null);
    const [core, aux] = await Promise.all([
      novelContinuitySnapshot(projectId).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
      Promise.allSettled([novelChapterList(projectId), novelScenePlanningSnapshot(projectId)]),
    ]);
    if (!current() || token !== seq.current) return;
    // 核心快照兑现 null/undefined：按主数据失败分流，落页面级错误与重试。
    if (core.ok) {
      if (core.value == null) setLoadError("连续性快照返回为空");
      else setSnapshot(core.value);
    } else setLoadError(errorText(core.error));
    const [chapterResult, sceneResult] = aux;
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
    setAuxError(failed.length ? `${failed.join("、")}列表读取失败：${notes.join("；")}。范围选择已降级；Finding 与证据不受影响。` : null);
    setLoading(false);
  }, [projectId, epoch, current]);
  useEffect(() => {
    setDataEpoch(epoch); setSnapshot(null); setChapters([]); setScenes([]); setLoading(true); setLoadError(null); setAuxError(null);
    void loadAll();
  }, [epoch, loadAll]);
  const ready = dataEpoch === epoch;
  return { snapshot: ready ? snapshot : null, chapters: ready ? chapters : [], scenes: ready ? scenes : [],
    loading: !ready || loading, loadError: ready ? loadError : null, auxError: ready ? auxError : null, loadAll, current, epoch };
}
