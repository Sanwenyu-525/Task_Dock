import { useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { novelChapterList, novelCharacterList, novelScenePlanningSnapshot, novelStoryPlanningSnapshot, novelTimelineSnapshot, novelVolumeList, novelWorldviewList } from "./ipc";
import { readNovelChapterPages } from "./readNovelDirectory";
import type { NovelScenePlan, NovelSceneLink, NovelTimelineEvent } from "./timelineScene";
import type { NovelChapterSummary, NovelCharacter, NovelWorldviewEntry } from "./types";
import type { NovelPlotline, NovelOutlineNode } from "./storyPlanning";
import { errorText } from "./shared";
export interface SceneVolume { id: string; projectId: string; title: string; sortOrder: number; }
const SCENE_OPERATION_KINDS = ["novel.scene", "novel.chapter", "novel.volume", "novel.character", "novel.worldview", "novel.timeline", "novel.outline", "novel.plotlines", "novel.character_arc", "novel.character_arc_node", "novel.relation_stage", "novel.character_relation", "novel.story_thread", "novel.review_round", "novel.review_issue", "novel.continuity", "novel.continuity_finding"] as const;
export type SceneData = {
  sceneRevision?: number;
  scenes: NovelScenePlan[];
  links: NovelSceneLink[];
  chapters: NovelChapterSummary[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  events: NovelTimelineEvent[];
  volumes: SceneVolume[];
};

/**
 * 辅助数据故障组：与后端请求一一对应（剧情线与大纲节点来自同一请求）。
 * 核心快照 `novelScenePlanningSnapshot` 不在此列——它一旦失败，页面没有场景可渲染。
 */
type SceneAuxGroup =
  | "chapters"
  | "characters"
  | "worldviews"
  | "storyPlanning"
  | "timeline"
  | "volumes";

type SceneAuxErrors = Record<SceneAuxGroup, string | null>;

export const SCENE_AUX_GROUP_LABELS: Record<SceneAuxGroup, string> = {
  chapters: "章节",
  characters: "人物",
  worldviews: "世界观",
  storyPlanning: "剧情线 / 大纲",
  timeline: "时间线",
  volumes: "分卷",
};

export const SCENE_AUX_GROUPS: readonly SceneAuxGroup[] = [
  "chapters",
  "characters",
  "worldviews",
  "storyPlanning",
  "timeline",
  "volumes",
];

function buildEmptySceneData(): SceneData {
  return {
    scenes: [],
    links: [],
    chapters: [],
    characters: [],
    worldviews: [],
    plotlines: [],
    nodes: [],
    events: [],
    volumes: [],
  };
}

function buildEmptyAuxErrors(): SceneAuxErrors {
  return {
    chapters: null,
    characters: null,
    worldviews: null,
    storyPlanning: null,
    timeline: null,
    volumes: null,
  };
}

/**
 * 场景规划数据加载：核心快照与辅助数据彼此隔离（与 timelineData 同一模式）。
 *
 * - 核心 = `novelScenePlanningSnapshot`：独立代次，单独决定页面级 loading / error；
 *   刷新失败保留旧快照并标记 stale，不清空、不降级成空态。
 * - 辅助 = 章节 / 人物 / 世界观 / 故事规划 / 时间线 / 分卷六组：`Promise.allSettled`
 *   逐组结算；失败只写该组错误并保留最后一次成功数据，不让整页不可用。
 * - 切项目清空全部旧数据与错误态；过期响应不回写；卸载后不更新状态。
 */
export function useSceneData(projectId: string) {
  const [data, setData] = useState<SceneData>(buildEmptySceneData);
  const [coreLoading, setCoreLoading] = useState(true);
  const [coreError, setCoreError] = useState<string | null>(null);
  const [coreLoaded, setCoreLoaded] = useState(false);
  const [auxLoading, setAuxLoading] = useState(true);
  const [auxLoaded, setAuxLoaded] = useState(false);
  const [auxErrors, setAuxErrors] = useState<SceneAuxErrors>(buildEmptyAuxErrors);
  // 首屏只是部分缓存：total 用于「已加载 N / 共 M」口径，truncated 表示仍有未加载条目。
  const [characterTotal, setCharacterTotal] = useState<number | null>(null);
  const [characterTruncated, setCharacterTruncated] = useState(false);
  const [worldviewTotal, setWorldviewTotal] = useState<number | null>(null);
  const [worldviewTruncated, setWorldviewTruncated] = useState(false);
  const coreSeqRef = useRef(0);
  const auxSeqRef = useRef(0);
  const coreLoadedRef = useRef(false);
  const projectRef = useRef(projectId);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      coreSeqRef.current += 1;
      auxSeqRef.current += 1;
    };
  }, []);

  /** 核心快照：决定页面级加载/错误；已有数据时刷新失败保留旧快照。 */
  async function loadCore(targetProject: string) {
    const seq = ++coreSeqRef.current;
    setCoreLoading(true);
    setCoreError(null);
    try {
      const sceneResult = await novelScenePlanningSnapshot(targetProject);
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 命令兑现 null/undefined（或缺核心字段）：按主数据失败处理，交 catch 落页面级错误与重试，
      // 不用空数组/空对象冒充成功空态，也不解引用空值崩溃到模块边界。
      if (sceneResult == null || !Array.isArray(sceneResult.scenes) || !Array.isArray(sceneResult.links)) {
        throw new Error("场景规划快照返回为空");
      }
      setData((prev) => ({ ...prev, scenes: sceneResult.scenes, links: sceneResult.links, sceneRevision: sceneResult.sceneRevision }));
      coreLoadedRef.current = true;
      setCoreLoaded(true);
      setCoreError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setCoreError(errorText(error));
    } finally {
      if (mountedRef.current && seq === coreSeqRef.current) setCoreLoading(false);
    }
  }

  function reloadCore() {
    return loadCore(projectId);
  }

  /** 辅助数据：六组 allSettled 逐组结算；成功组覆写，失败组保留旧数据并记录错误。 */
  async function loadAux(targetProject: string) {
    const seq = ++auxSeqRef.current;
    setAuxLoading(true);
    const results = await Promise.allSettled([
      readNovelChapterPages(targetProject, novelChapterList, () =>
        mountedRef.current && seq === auxSeqRef.current && projectRef.current === targetProject),
      novelCharacterList(targetProject),
      novelWorldviewList(targetProject, null, null, { includeKindCounts: false }),
      novelStoryPlanningSnapshot(targetProject),
      novelTimelineSnapshot(targetProject),
      novelVolumeList(targetProject),
    ]);
    if (!mountedRef.current || seq !== auxSeqRef.current || projectRef.current !== targetProject) {
      return;
    }
    const [chapterResult, characterResult, worldviewResult, planning, timeline, volumeResult] =
      results;
    const nextErrors = buildEmptyAuxErrors();

    // 兑现值为 null/undefined（或缺数组字段）时归入该组局部失败：保留旧数据并记录原因，
    // 不解引用空值，也不用空数组冒充成功空态。
    if (chapterResult.status === "fulfilled" && Array.isArray(chapterResult.value?.chapters)) {
      setData((prev) => ({ ...prev, chapters: chapterResult.value.chapters }));
    } else {
      nextErrors.chapters =
        chapterResult.status === "fulfilled" ? "章节数据返回为空" : errorText(chapterResult.reason);
    }

    if (
      characterResult.status === "fulfilled" &&
      Array.isArray(characterResult.value?.characters)
    ) {
      setData((prev) => ({ ...prev, characters: characterResult.value.characters }));
      setCharacterTotal(
        typeof characterResult.value.total === "number" ? characterResult.value.total : null,
      );
      setCharacterTruncated(Boolean(characterResult.value.truncated));
    } else {
      nextErrors.characters =
        characterResult.status === "fulfilled"
          ? "人物数据返回为空"
          : errorText(characterResult.reason);
    }

    if (worldviewResult.status === "fulfilled" && Array.isArray(worldviewResult.value?.entries)) {
      setData((prev) => ({ ...prev, worldviews: worldviewResult.value.entries }));
      setWorldviewTotal(
        typeof worldviewResult.value.total === "number" ? worldviewResult.value.total : null,
      );
      setWorldviewTruncated(Boolean(worldviewResult.value.truncated));
    } else {
      nextErrors.worldviews =
        worldviewResult.status === "fulfilled"
          ? "世界观数据返回为空"
          : errorText(worldviewResult.reason);
    }

    if (
      planning.status === "fulfilled" &&
      Array.isArray(planning.value?.plotlines) &&
      Array.isArray(planning.value?.nodes)
    ) {
      setData((prev) => ({
        ...prev,
        plotlines: planning.value.plotlines,
        nodes: planning.value.nodes,
      }));
    } else {
      nextErrors.storyPlanning =
        planning.status === "fulfilled" ? "剧情线 / 大纲数据返回为空" : errorText(planning.reason);
    }

    if (timeline.status === "fulfilled" && Array.isArray(timeline.value?.events)) {
      setData((prev) => ({ ...prev, events: timeline.value.events }));
    } else {
      nextErrors.timeline =
        timeline.status === "fulfilled" ? "时间线数据返回为空" : errorText(timeline.reason);
    }

    const directoryVolumes = chapterResult.status === "fulfilled" ? chapterResult.value.volumes : undefined;
    if (directoryVolumes) {
      setData((prev) => ({ ...prev, volumes: directoryVolumes }));
    } else if (volumeResult.status === "fulfilled" && Array.isArray(volumeResult.value?.volumes) && !volumeResult.value.truncated) {
      setData((prev) => ({ ...prev, volumes: volumeResult.value.volumes }));
    } else {
      nextErrors.volumes =
        volumeResult.status === "fulfilled" ? "分卷数据返回为空" : errorText(volumeResult.reason);
    }

    setAuxErrors(nextErrors);
    setAuxLoaded(true);
    setAuxLoading(false);
  }

  function reloadAux() {
    return loadAux(projectId);
  }

  useEffect(() => {
    projectRef.current = projectId;
    // 切项目：作废旧项目在途请求，立即清空旧项目核心 + 辅助数据与错误态。
    coreSeqRef.current += 1;
    auxSeqRef.current += 1;
    coreLoadedRef.current = false;
    setCoreLoaded(false);
    setCoreError(null);
    setCoreLoading(true);
    setAuxLoaded(false);
    setAuxErrors(buildEmptyAuxErrors());
    setAuxLoading(true);
    setData(buildEmptySceneData());
    setCharacterTotal(null);
    setCharacterTruncated(false);
    setWorldviewTotal(null);
    setWorldviewTruncated(false);
    void loadCore(projectId);
    void loadAux(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useProjectOperationRefresh(projectId, SCENE_OPERATION_KINDS, () => { void Promise.allSettled([reloadCore(), reloadAux()]); });

  return {
    ...data,
    characterTotal,
    characterTruncated,
    worldviewTotal,
    worldviewTruncated,
    coreLoading,
    coreError,
    coreLoaded,
    auxLoading,
    auxLoaded,
    auxErrors,
    reload: async () => {
      // 保存 / 删除后的统一刷新：核心与辅助互不阻塞，任一失败由各自状态表达。
      await Promise.allSettled([reloadCore(), reloadAux()]);
    },
    reloadCore,
    reloadAux,
  };
}
