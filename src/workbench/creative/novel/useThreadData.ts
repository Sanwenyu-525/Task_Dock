import { useEffect, useRef, useState } from "react";
import { novelChapterList, novelScenePlanningSnapshot, novelStoryPlanningSnapshot, novelStoryThreadSnapshot, novelTimelineSnapshot } from "./ipc";
import type { NovelChapterSummary } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";
import type { NovelStoryThread, NovelStoryThreadSnapshot } from "./arcsThreads";
import { errorText } from "./shared";
import { readNovelChapterPages } from "./readNovelDirectory";

type ThreadCore = {
  threads: NovelStoryThread[];
  links: NovelStoryThreadSnapshot["links"];
  statusHistory: NovelStoryThreadSnapshot["statusHistory"];
  warnings: NovelStoryThreadSnapshot["warnings"];
};

/** 辅助数据故障组：只影响选择器候选，不影响条目快照本身。 */
export type ThreadRefGroup = "chapters" | "scenes" | "timeline" | "storyPlanning";
export type ThreadRefErrors = Record<ThreadRefGroup, string | null>;

export const THREAD_REF_GROUP_LABELS: Record<ThreadRefGroup, string> = {
  chapters: "章节",
  scenes: "场景规划",
  timeline: "时间线事件",
  storyPlanning: "剧情线 / 大纲",
};

function buildRefErrors(): ThreadRefErrors {
  return { chapters: null, scenes: null, timeline: null, storyPlanning: null };
}

/**
 * 核心 / 辅助分层加载：
 * - 核心 = `novelStoryThreadSnapshot`（条目、关联、状态历史、提醒），独自决定页面级
 *   loading / error / ready；
 * - 辅助 = 章节 / 场景规划 / 时间线 / 故事规划四组，`Promise.allSettled` 逐组结算；
 *   失败只写入该组错误并保留旧数据，不拖垮条目快照与状态历史；
 * - 人物候选由编辑器内的服务端搜索自行加载（独立代次），不在此处重复请求；
 * - 切项目清空核心与辅助数据及错误态；过期请求不回写；卸载后不更新状态。
 */
export function useThreadData(projectId: string) {
  const [core, setCore] = useState<ThreadCore>({
    threads: [],
    links: [],
    statusHistory: [],
    warnings: [],
  });
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [events, setEvents] = useState<NovelTimelineEvent[]>([]);
  const [plotlines, setPlotlines] = useState<NovelPlotline[]>([]);
  const [outlineNodes, setOutlineNodes] = useState<NovelOutlineNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [snapshotVersion, setSnapshotVersion] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refsLoading, setRefsLoading] = useState(true);
  const [refErrors, setRefErrors] = useState<ThreadRefErrors>(buildRefErrors);
  const coreSeqRef = useRef(0);
  const refsSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const projectRef = useRef(projectId);
  const generationRef = useRef(0);
  const [dataProject, setDataProject] = useState(projectId);
  if (projectRef.current !== projectId) {
    projectRef.current = projectId;
    coreSeqRef.current += 1;
    refsSeqRef.current += 1;
    generationRef.current += 1;
  }
  const generation = generationRef.current;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      coreSeqRef.current += 1;
      refsSeqRef.current += 1;
    };
  }, []);

  async function loadCore(targetProject: string, showSpinner: boolean) {
    if (!mountedRef.current || projectRef.current !== targetProject || generationRef.current !== generation) return;
    const seq = ++coreSeqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const snapshot = await novelStoryThreadSnapshot(targetProject);
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 核心快照兑现 null/undefined：按主数据失败分流，落页面级错误与重试，不解引用空值。
      if (snapshot == null) {
        setLoadError("线索快照返回为空");
        return;
      }
      setCore({
        threads: snapshot.threads,
        links: snapshot.links,
        statusHistory: snapshot.statusHistory,
        warnings: snapshot.warnings,
      });
      setLoadError(null);
      setLoaded(true);
      setSnapshotVersion((version) => version + 1);
    } catch (error) {
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 刷新失败保留已有条目与状态历史，只记录错误（由页面过期提示表达）。
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === coreSeqRef.current) setLoading(false);
    }
  }

  async function loadRefs(targetProject: string) {
    if (!mountedRef.current || projectRef.current !== targetProject || generationRef.current !== generation) return;
    const seq = ++refsSeqRef.current;
    setRefsLoading(true);
    const results = await Promise.allSettled([
      readNovelChapterPages(targetProject, novelChapterList, () =>
        mountedRef.current && seq === refsSeqRef.current && projectRef.current === targetProject),
      novelScenePlanningSnapshot(targetProject),
      novelTimelineSnapshot(targetProject),
      novelStoryPlanningSnapshot(targetProject),
    ]);
    if (!mountedRef.current || seq !== refsSeqRef.current || projectRef.current !== targetProject) {
      return;
    }
    const [chapterResult, sceneResult, timelineResult, planningResult] = results;
    const next = buildRefErrors();
    // 辅助组兑现 null/缺数组：归入该组局部错误，保留上次成功数据，不用空数组冒充成功空态。
    if (chapterResult.status === "fulfilled" && Array.isArray(chapterResult.value?.chapters)) {
      setChapters(chapterResult.value.chapters);
    } else {
      next.chapters =
        chapterResult.status === "fulfilled" ? "章节数据返回为空" : errorText(chapterResult.reason);
    }
    if (sceneResult.status === "fulfilled" && Array.isArray(sceneResult.value?.scenes)) {
      setScenes(sceneResult.value.scenes);
    } else {
      next.scenes =
        sceneResult.status === "fulfilled" ? "场景数据返回为空" : errorText(sceneResult.reason);
    }
    if (timelineResult.status === "fulfilled" && Array.isArray(timelineResult.value?.events)) {
      setEvents(timelineResult.value.events);
    } else {
      next.timeline =
        timelineResult.status === "fulfilled" ? "时间线数据返回为空" : errorText(timelineResult.reason);
    }
    if (planningResult.status === "fulfilled" && Array.isArray(planningResult.value?.plotlines) && Array.isArray(planningResult.value?.nodes)) {
      setPlotlines(planningResult.value.plotlines);
      setOutlineNodes(planningResult.value.nodes);
    } else {
      next.storyPlanning =
        planningResult.status === "fulfilled" ? "剧情线 / 大纲数据返回为空" : errorText(planningResult.reason);
    }
    setRefErrors(next);
    setRefsLoading(false);
  }

  useEffect(() => {
    setDataProject(projectId);
    coreSeqRef.current += 1;
    refsSeqRef.current += 1;
    setCore({ threads: [], links: [], statusHistory: [], warnings: [] });
    setChapters([]);
    setScenes([]);
    setEvents([]);
    setPlotlines([]);
    setOutlineNodes([]);
    setLoadError(null);
    setLoaded(false);
    setRefErrors(buildRefErrors());
    setLoading(true);
    setRefsLoading(true);
    void loadCore(projectId, true);
    void loadRefs(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const scopeReady = dataProject === projectId;
  return {
    ...(!scopeReady ? { threads: [], links: [], statusHistory: [], warnings: [] } : core),
    chapters: scopeReady ? chapters : [],
    scenes: scopeReady ? scenes : [],
    events: scopeReady ? events : [],
    plotlines: scopeReady ? plotlines : [],
    outlineNodes: scopeReady ? outlineNodes : [],
    loading: scopeReady ? loading : true,
    loaded: scopeReady ? loaded : false,
    snapshotVersion: scopeReady ? snapshotVersion : 0,
    loadError: scopeReady ? loadError : null,
    refsLoading: scopeReady ? refsLoading : true,
    refErrors: scopeReady ? refErrors : buildRefErrors(),
    /** 保存 / 删除后的统一刷新：核心与辅助互不阻塞。 */
    reload: async () => {
      await Promise.allSettled([loadCore(projectId, false), loadRefs(projectId)]);
    },
    reloadCore: () => loadCore(projectId, !loaded),
    reloadRefs: () => loadRefs(projectId),
  };
}

export type ThreadDataState = ThreadCore & {
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  events: NovelTimelineEvent[];
  plotlines: NovelPlotline[];
  outlineNodes: NovelOutlineNode[];
  loading: boolean;
  loaded: boolean;
  snapshotVersion: number;
  loadError: string | null;
  refsLoading: boolean;
  refErrors: ThreadRefErrors;
  reload: () => Promise<void>;
  reloadCore: () => Promise<void>;
  reloadRefs: () => Promise<void>;
};
