import { useCallback, useEffect, useRef, useState } from "react";
import { novelCharacterArcSnapshot, novelCharacterRelationList, novelChapterList, novelVolumeList, novelScenePlanningSnapshot, novelTimelineSnapshot, novelStoryPlanningSnapshot } from "./ipc";
import type { NovelCharacterArc, NovelCharacterArcNode, NovelCharacterArcSnapshot, NovelRelationStage } from "./arcsThreads";
import type { NovelChapterSummary, NovelCharacterRelation } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";
import { buildTimelineChapterOptions, type ChapterOption } from "./chapterLabels";
import { readNovelDirectory } from "./readNovelDirectory";
import { errorText } from "./shared";
/** 辅助数据组：只影响各自的选择器，不参与整页成败。 */
type ArcAuxErrors = {
  relations: string | null;
  chapters: string | null;
  scenes: string | null;
  events: string | null;
  planning: string | null;
};

const NO_AUX_ERRORS: ArcAuxErrors = {
  relations: null,
  chapters: null,
  scenes: null,
  events: null,
  planning: null,
};

type ArcData = {
  arcs: NovelCharacterArc[];
  nodes: NovelCharacterArcNode[];
  stages: NovelRelationStage[];
  /** 已挂弧光的人物 ID → 姓名（来自弧光快照，用于已选回显；不代表全量人物目录）。 */
  characterNames: Record<string, string>;
  relations: NovelCharacterRelation[];
  chapters: NovelChapterSummary[];
  chapterOptions: ChapterOption[];
  scenes: NovelScenePlan[];
  events: NovelTimelineEvent[];
  plotlines: NovelPlotline[];
  outlineNodes: NovelOutlineNode[];
};

export type ArcDataState = ArcData & {
  scopeReady: boolean;
  auxLoading: boolean;
  loading: boolean;
  loadError: string | null;
  refreshError: string | null;
  auxErrors: ArcAuxErrors;
  reload: () => Promise<void>;
  readCore: (reusePending?: boolean) => Promise<NovelCharacterArcSnapshot | null>;
};

/**
 * 读取顺序：核心弧光快照先结算并解除整页 loading；五路辅助数据用 allSettled
 * 逐组结算。失败组保留上一次成功数据并只记录该组错误，供对应选择器局部降级。
 */
const EMPTY_DATA: ArcData = {
    arcs: [],
    nodes: [],
    stages: [],
    characterNames: {},
    relations: [],
    chapters: [],
    chapterOptions: [],
    scenes: [],
    events: [],
    plotlines: [],
    outlineNodes: [],
  };

export function useArcData(projectId: string) {
  const [data, setData] = useState<ArcData>(EMPTY_DATA);
  const [auxErrors, setAuxErrors] = useState<ArcAuxErrors>(NO_AUX_ERRORS);
  const [loading, setLoading] = useState(true);
  const [auxLoading, setAuxLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [coreProject, setCoreProject] = useState<string | null>(null);
  const seqRef = useRef(0);
  const scope = useRef({ projectId, epoch: 0 });
  if (scope.current.projectId !== projectId) {
    scope.current = { projectId, epoch: scope.current.epoch + 1 };
    seqRef.current += 1;
  }
  const epoch = scope.current.epoch;
  const [dataEpoch, setDataEpoch] = useState(epoch);
  const mountedRef = useRef(true);
  const coreFlight = useRef<{ epoch: number; promise: Promise<NovelCharacterArcSnapshot | null> } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      coreFlight.current = null;
      seqRef.current += 1;
    };
  }, []);

  // 初次返回节点时复用挂载中的快照。点击正文时重新读；旧请求不能回写更新的快照。
  const readCore = useCallback((reusePending = false): Promise<NovelCharacterArcSnapshot | null> => {
    if (!mountedRef.current || scope.current.epoch !== epoch) return Promise.resolve(null);
    if (reusePending && coreFlight.current?.epoch === epoch) return coreFlight.current.promise;
    setLoadError(null);
    const current = () => mountedRef.current && scope.current.epoch === epoch && coreFlight.current?.promise === promise;
    const promise: Promise<NovelCharacterArcSnapshot | null> = novelCharacterArcSnapshot(projectId).then(snapshot => {
      if (!current()) return null;
      if (!snapshot) throw new Error("弧光快照返回为空");
      const characterNames: Record<string, string> = {};
      for (const arc of snapshot.arcs) {
        if (arc.characterId) characterNames[arc.characterId] = arc.characterName;
      }
      setCoreProject(projectId);
      setData(prev => ({ ...prev, arcs: snapshot.arcs, nodes: snapshot.nodes, stages: snapshot.relationStages, characterNames }));
      return snapshot;
    }).catch(error => {
      if (current()) setLoadError(errorText(error));
      return null;
    }).finally(() => {
      if (current()) {
        coreFlight.current = null;
        setLoading(false);
      }
    });
    coreFlight.current = { epoch, promise };
    return promise;
  }, [projectId, epoch]);

  const load = useCallback(async (showSpinner = false) => {
    if (!mountedRef.current || scope.current.epoch !== epoch) return;
    const seq = ++seqRef.current;
    setAuxLoading(true);
    if (showSpinner) setLoading(true);
    const corePromise = readCore();
    const auxPromise = Promise.allSettled([
      novelCharacterRelationList(projectId),
      readNovelDirectory(projectId, novelChapterList, id => novelVolumeList(id),
        () => mountedRef.current && seq === seqRef.current && scope.current.epoch === epoch),
      novelScenePlanningSnapshot(projectId),
      novelTimelineSnapshot(projectId),
      novelStoryPlanningSnapshot(projectId),
    ] as const);

    await corePromise;
    const [relations, chapters, scenes, timeline, planning] = await auxPromise;
    if (!mountedRef.current || seq !== seqRef.current || scope.current.epoch !== epoch) return;
    // 辅助组兑现 null/缺数组：归入该组局部错误并保留上次成功数据，不用空数组冒充成功空态。
    const relOk = relations.status === "fulfilled" && Array.isArray(relations.value?.relations);
    const chapOk = chapters.status === "fulfilled" && Array.isArray(chapters.value?.chapters);
    const sceneOk = scenes.status === "fulfilled" && Array.isArray(scenes.value?.scenes) && scenes.value.scenes.every(row => row.projectId === projectId);
    const eventOk = timeline.status === "fulfilled" && Array.isArray(timeline.value?.events);
    const planningOk = planning.status === "fulfilled" && Array.isArray(planning.value?.plotlines) && Array.isArray(planning.value?.nodes);
    const nextErrors: ArcAuxErrors = {
      relations: relOk ? null : relations.status === "fulfilled" ? "关联关系数据返回为空" : errorText(relations.reason),
      chapters: chapOk ? null : chapters.status === "fulfilled" ? "章节数据返回为空" : errorText(chapters.reason),
      scenes: sceneOk ? null : scenes.status === "fulfilled" ? "场景数据返回为空或项目归属不一致" : errorText(scenes.reason),
      events: eventOk ? null : timeline.status === "fulfilled" ? "时间线数据返回为空" : errorText(timeline.reason),
      planning: planningOk ? null : planning.status === "fulfilled" ? "剧情线 / 大纲数据返回为空" : errorText(planning.reason),
    };
    setData((prev) => ({
      ...prev,
      relations: relOk ? relations.value.relations : prev.relations,
      chapters: chapOk ? chapters.value.chapters : prev.chapters,
      chapterOptions: chapOk ? buildTimelineChapterOptions(chapters.value.chapters, chapters.value.volumes) : prev.chapterOptions,
      scenes: sceneOk ? scenes.value.scenes : prev.scenes,
      events: eventOk ? timeline.value.events : prev.events,
      plotlines: planningOk ? planning.value.plotlines : prev.plotlines,
      outlineNodes: planningOk ? planning.value.nodes : prev.outlineNodes,
    }));
    setAuxErrors(nextErrors); setAuxLoading(false);
  }, [projectId, epoch, readCore]);

  useEffect(() => {
    setData(EMPTY_DATA); setAuxErrors(NO_AUX_ERRORS); setDataEpoch(epoch); setCoreProject(null);
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epoch, projectId]);

  const scopeReady = dataEpoch === epoch;
  return { ...(scopeReady ? data : EMPTY_DATA), auxErrors: scopeReady ? auxErrors : NO_AUX_ERRORS,
    loading: !scopeReady || loading, auxLoading: !scopeReady || auxLoading, loadError: scopeReady && coreProject !== projectId ? loadError : null,
    refreshError: scopeReady && coreProject === projectId ? loadError : null, scopeReady, readCore, reload: () => load(false) };
}
