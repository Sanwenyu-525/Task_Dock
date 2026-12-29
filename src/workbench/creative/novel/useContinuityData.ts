import { useCallback, useEffect, useRef, useState } from "react";
import { novelChapterList, novelContinuitySnapshot, novelScenePlanningSnapshot } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import type { NovelContinuitySnapshot } from "./continuity";
import { errorText } from "./shared";
import { readNovelChapterPages } from "./readNovelDirectory";

/** 核心/辅助读取独立降级；项目代次同步失效，刷新不卸载原因草稿。 */
export function useContinuityData(projectId: string) {
  const [snapshot, setSnapshot] = useState<NovelContinuitySnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [auxError, setAuxError] = useState<string | null>(null);
  const [scopeReady, setScopeReady] = useState({ chapter: false, scene: false });
  const [dataEpoch, setDataEpoch] = useState(0);
  const scope = useRef({ projectId, epoch: 0 });
  const seq = useRef(0), mounted = useRef(false);
  const readReady = useRef(false);
  if (scope.current.projectId !== projectId) {
    scope.current = { projectId, epoch: scope.current.epoch + 1 }; seq.current += 1; readReady.current = false;
  }
  const epoch = scope.current.epoch;
  const current = useCallback(() => mounted.current && scope.current.epoch === epoch, [epoch]);
  const canWriteData = useCallback(() => current() && readReady.current, [current]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; seq.current += 1; }; }, []);
  const loadAll = useCallback(async (showSpinner = true) => {
    if (!current()) return;
    const token = ++seq.current;
    readReady.current = false;
    setRefreshing(!showSpinner);
    if (showSpinner) setLoading(true);
    setLoadError(null); setAuxError(null);
    const [core, aux] = await Promise.all([
      novelContinuitySnapshot(projectId).then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error })),
      Promise.allSettled([
        readNovelChapterPages(projectId, novelChapterList, () => current() && token === seq.current),
        novelScenePlanningSnapshot(projectId),
      ]),
    ]);
    if (!current() || token !== seq.current) return;
    // 核心快照兑现 null/undefined：按主数据失败分流，落页面级错误与重试。
    if (core.ok) {
      if (core.value == null) setLoadError("连续性快照返回为空");
      else if (!Array.isArray(core.value.findings) || !Array.isArray(core.value.runs) ||
        !Array.isArray(core.value.rules) || !core.value.summary || core.value.findings.some(row => row.projectId !== projectId) ||
        core.value.runs.some(row => row.projectId !== projectId)) setLoadError("连续性快照结构或项目归属不一致");
      else { setSnapshot(core.value); readReady.current = true; }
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
    if (sceneResult.status === "fulfilled" && Array.isArray(sceneResult.value?.scenes) &&
      sceneResult.value.scenes.every(row => row.projectId === projectId)) {
      setScenes(sceneResult.value.scenes);
    } else {
      failed.push("场景");
      notes.push(sceneResult.status === "fulfilled" ? "场景数据为空或项目归属不一致" : errorText(sceneResult.reason));
    }
    setScopeReady({ chapter: !failed.includes("章节"), scene: !failed.includes("场景") });
    setAuxError(failed.length ? `${failed.join("、")}列表读取失败：${notes.join("；")}。范围选择已降级；Finding 与证据不受影响。` : null);
    setLoading(false); setRefreshing(false);
  }, [projectId, epoch, current]);
  useEffect(() => {
    setDataEpoch(epoch); setSnapshot(null); setChapters([]); setScenes([]); setLoading(true); setLoadError(null); setAuxError(null);
    void loadAll();
  }, [epoch, loadAll]);
  const ready = dataEpoch === epoch;
  return { snapshot: ready ? snapshot : null, chapters: ready ? chapters : [], scenes: ready ? scenes : [],
    loading: !ready || loading, refreshing: ready && refreshing, canWriteData,
    scopeReady: ready && !loading && !refreshing ? scopeReady : { chapter: false, scene: false }, loadError: ready ? loadError : null, auxError: ready ? auxError : null, loadAll, current, epoch };
}
