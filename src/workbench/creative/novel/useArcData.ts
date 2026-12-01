import { useCallback, useEffect, useRef, useState } from "react";
import { novelCharacterArcSnapshot, novelCharacterRelationList, novelChapterList, novelScenePlanningSnapshot, novelTimelineSnapshot, novelStoryPlanningSnapshot } from "./ipc";
import type { NovelCharacterArc, NovelCharacterArcNode, NovelRelationStage } from "./arcsThreads";
import type { NovelChapterSummary, NovelCharacterRelation } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";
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
  scenes: NovelScenePlan[];
  events: NovelTimelineEvent[];
  plotlines: NovelPlotline[];
  outlineNodes: NovelOutlineNode[];
};

export type ArcDataState = ArcData & {
  scopeReady: boolean;
  loading: boolean;
  loadError: string | null;
  refreshError: string | null;
  auxErrors: ArcAuxErrors;
  reload: () => Promise<void>;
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
    scenes: [],
    events: [],
    plotlines: [],
    outlineNodes: [],
  };

export function useArcData(projectId: string) {
  const [data, setData] = useState<ArcData>(EMPTY_DATA);
  const [auxErrors, setAuxErrors] = useState<ArcAuxErrors>(NO_AUX_ERRORS);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [coreProject, setCoreProject] = useState<string | null>(null);
  const seqRef = useRef(0);
  const currentProject = useRef(projectId); currentProject.current = projectId;
  const [dataProject, setDataProject] = useState(projectId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const load = useCallback(async (showSpinner = false) => {
    if (!mountedRef.current || currentProject.current !== projectId) return;
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);

    const corePromise = novelCharacterArcSnapshot(projectId);
    const auxPromise = Promise.allSettled([
      novelCharacterRelationList(projectId),
      novelChapterList(projectId),
      novelScenePlanningSnapshot(projectId),
      novelTimelineSnapshot(projectId),
      novelStoryPlanningSnapshot(projectId),
    ] as const);

    try {
      const snapshot = await corePromise;
      if (!mountedRef.current || seq !== seqRef.current || currentProject.current !== projectId) return;
      setCoreProject(projectId);
      const characterNames: Record<string, string> = {};
      for (const arc of snapshot.arcs) {
        if (arc.characterId) characterNames[arc.characterId] = arc.characterName;
      }
      setData((prev) => ({
        ...prev,
        arcs: snapshot.arcs,
        nodes: snapshot.nodes,
        stages: snapshot.relationStages,
        characterNames,
      }));
      setLoading(false);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current || currentProject.current !== projectId) return;
      setLoadError(errorText(error));
      setLoading(false);
      return;
    }

    const [relations, chapters, scenes, timeline, planning] = await auxPromise;
    if (!mountedRef.current || seq !== seqRef.current || currentProject.current !== projectId) return;
    const nextErrors: ArcAuxErrors = {
      relations: relations.status === "rejected" ? errorText(relations.reason) : null,
      chapters: chapters.status === "rejected" ? errorText(chapters.reason) : null,
      scenes: scenes.status === "rejected" ? errorText(scenes.reason) : null,
      events: timeline.status === "rejected" ? errorText(timeline.reason) : null,
      planning: planning.status === "rejected" ? errorText(planning.reason) : null,
    };
    setData((prev) => ({
      ...prev,
      relations: relations.status === "fulfilled" ? relations.value.relations : prev.relations,
      chapters: chapters.status === "fulfilled" ? chapters.value.chapters : prev.chapters,
      scenes: scenes.status === "fulfilled" ? scenes.value.scenes : prev.scenes,
      events: timeline.status === "fulfilled" ? timeline.value.events : prev.events,
      plotlines: planning.status === "fulfilled" ? planning.value.plotlines : prev.plotlines,
      outlineNodes: planning.status === "fulfilled" ? planning.value.nodes : prev.outlineNodes,
    }));
    setAuxErrors(nextErrors);
  }, [projectId]);

  useEffect(() => {
    setData(EMPTY_DATA); setAuxErrors(NO_AUX_ERRORS); setDataProject(projectId); setCoreProject(null);
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  const scopeReady = dataProject === projectId;
  return { ...(scopeReady ? data : EMPTY_DATA), auxErrors: scopeReady ? auxErrors : NO_AUX_ERRORS,
    loading: !scopeReady || loading, loadError: scopeReady && coreProject !== projectId ? loadError : null,
    refreshError: scopeReady && coreProject === projectId ? loadError : null, scopeReady, reload: () => load(false) };
}
