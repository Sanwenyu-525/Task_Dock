//! 故事时间线数据加载与视图状态机（2026-11-29 从 `TimelinePanel.tsx` 拆出）。
//!
//! ## 为什么单独成文件
//! 1. `TimelinePanel.tsx` 已超过项目 800 行高优先级治理线，新逻辑不得继续堆入；
//! 2. 首次加载失败被误判为「还没有时间线事件」是 P1 状态缺陷，抽成纯函数后可直接单测；
//! 3. 切项目时必须先清空上一项目快照，避免旧项目事件在新项目下短暂可见。
//!
//! ## 状态契约（与 ui-governance/05 §3.2 / §6.1 一致）
//! ```
//! 首次加载 → loading（仅加载态）
//!          → error（仅错误 + 重试，不得显示空态）
//!          → ready  → 空快照 = 创建引导；有事件 = 时间线
//! 刷新     → 成功替换；失败保留旧快照并标记 staleError（不得清空、不得降级为空态）
//! ```
//!
//! ## 核心 / 辅助故障隔离（2026-11-29，P1）
//! - 核心 = `novelTimelineSnapshot`：`loadTimelineCore / reloadTimelineCore` 独立代次，
//!   单独决定页面级 loading / error / ready；
//! - 辅助 = 章节 / 人物 / 世界观 / 故事规划（剧情线+大纲节点）/ 场景规划五组：
//!   `loadTimelineReferences / reloadTimelineReferences` 以 `Promise.allSettled` 逐组结算，
//!   任一组失败不拖垮核心、不拖垮其他组；失败写入该组独立错误状态（`refErrors`）；
//!   已有数据的组刷新失败保留最后一次成功数据；成功才覆写该组；
//! - 项目切换清空核心与辅助全部旧数据及错误态；过期请求不回写；卸载后不更新状态。

import { useEffect, useRef, useState } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";

import {
  novelChapterList,
  novelCharacterList,
  novelScenePlanningSnapshot,
  novelStoryPlanningSnapshot,
  novelTimelineSnapshot,
  novelWorldviewList,
} from "./ipc";
import type {
  NovelChapterSummary,
  NovelCharacter,
  NovelWorldviewEntry,
} from "./types";
import type {
  NovelEventLink,
  NovelEventPresentation,
  NovelScenePlan,
  NovelTimelineEvent,
  NovelTimelineRelation,
} from "./timelineScene";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import { errorText } from "./shared";
import { readNovelChapterPages } from "./readNovelDirectory";
import type { VolumeLabelSource } from "./chapterLabels";
const TIMELINE_OPERATION_KINDS = ["novel.timeline", "novel.chapter", "novel.volume", "novel.scene", "novel.character", "novel.worldview", "novel.outline", "novel.plotlines", "novel.character_arc", "novel.character_arc_node", "novel.relation_stage", "novel.character_relation", "novel.story_thread"] as const;

/** 看板与详情共用的事件快照（只读）。 */
export interface TimelineSnapshot {
  timelineRevision?: number;
  events: NovelTimelineEvent[];
  relations: NovelTimelineRelation[];
  presentations: NovelEventPresentation[];
  eventLinks: NovelEventLink[];
}

function buildEmptyTimelineSnapshot(): TimelineSnapshot {
  return {
    events: [],
    relations: [],
    presentations: [],
    eventLinks: [],
  };
}

/** 页面当前能渲染的阶段；`ready` 内部再区分空快照与有内容。 */
export type TimelinePhase = "loading" | "error" | "ready";

/**
 * 状态判定（纯函数，供面板与测试共用）：
 * - 首次加载中 → loading（即使 loadError 为空）；
 * - 首次加载失败（从未成功过）→ error，**不得**同时渲染空态；
 * - 只要成功过（loaded=true）→ ready，刷新失败由 staleError 横幅表达。
 *
 * `loaded` 是「是否成功拿到过一次数据」的标记，不能用 `events.length > 0` 代替：
 * 一次成功的空结果同样是已加载状态，之后刷新失败必须保留「空 + 过期提示」，
 * 而不是回到首次错误态。
 */
export function resolveTimelinePhase(input: {
  loading: boolean;
  loadError: string | null;
  loaded: boolean;
}): TimelinePhase {
  if (!input.loaded) {
    if (input.loading) return "loading";
    if (input.loadError) return "error";
  }
  return "ready";
}

/** 按事件索引原始联接，供看板筛选读取，不改变联接顺序或内容。 */
export function groupTimelineEventLinks(links: NovelEventLink[]): Map<string, NovelEventLink[]> {
  const map = new Map<string, NovelEventLink[]>();
  for (const link of links) {
    const list = map.get(link.eventId) ?? [];
    list.push(link);
    map.set(link.eventId, list);
  }
  return map;
}

/**
 * 事件参与方名字映射：只解析首屏已加载的真实实体（人物 / 世界观 / 剧情线）。
 * 大纲节点不在看板入参内，`outline_node` 一律跳过，不猜测名称、不编造条目。
 * 名字仅用于卡片辅助行，不改变关联数据本身。
 */
export function buildEventLinkNames(
  snapshot: TimelineSnapshot,
  characters: NovelCharacter[],
  worldviews: NovelWorldviewEntry[],
  plotlines: NovelPlotline[],
): Map<string, string[]> {
  const characterById = new Map(characters.map((item) => [item.id, item.name]));
  const worldviewById = new Map(worldviews.map((item) => [item.id, item.name]));
  const plotlineById = new Map(plotlines.map((item) => [item.id, item.name]));
  const namesByEvent = new Map<string, string[]>();
  for (const link of snapshot.eventLinks) {
    const name =
      link.entityType === "character"
        ? characterById.get(link.entityId)
        : link.entityType === "worldview"
          ? worldviewById.get(link.entityId)
          : link.entityType === "plotline"
            ? plotlineById.get(link.entityId)
            : undefined;
    if (!name) continue;
    const names = namesByEvent.get(link.eventId) ?? [];
    if (!names.includes(name)) names.push(name);
    namesByEvent.set(link.eventId, names);
  }
  return namesByEvent;
}

/**
 * 已选关联对象的名称回显兜底（05 §3.2「已选关联保留」）：
 * 辅助列表不可用 / 未加载 / 条目已删除时，保留原始 ID 并以「类型 + ID 短码」回显，
 * 不静默清空、不编造名称。恢复加载后调用方自然回显真实名称。
 */
export function fallbackEntityLabel(label: string, id: string): string {
  return `${label}（ID ${id.slice(0, 8)}）`;
}

/** 辅助数据故障组：与后端请求一一对应（剧情线与大纲节点来自同一请求）。 */
export type TimelineRefGroup =
  | "chapters"
  | "characters"
  | "worldviews"
  | "storyPlanning"
  | "scenePlanning";

export const TIMELINE_REF_GROUP_LABELS: Record<TimelineRefGroup, string> = {
  chapters: "章节",
  characters: "人物",
  worldviews: "世界观设定",
  storyPlanning: "剧情线 / 大纲",
  scenePlanning: "场景规划",
};

export type TimelineRefErrors = Record<TimelineRefGroup, string | null>;

function buildEmptyRefErrors(): TimelineRefErrors {
  return {
    chapters: null,
    characters: null,
    worldviews: null,
    storyPlanning: null,
    scenePlanning: null,
  };
}

/** 全部辅助组（`Promise.allSettled` 顺序与返回解构顺序一致）。 */
const TIMELINE_REF_GROUPS: readonly TimelineRefGroup[] = [
  "chapters",
  "characters",
  "worldviews",
  "storyPlanning",
  "scenePlanning",
];

export interface TimelineDataResult {
  snapshot: TimelineSnapshot;
  chapters: NovelChapterSummary[];
  chapterVolumes: VolumeLabelSource[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  characterTotal: number | null;
  characterTruncated: boolean;
  worldviewTotal: number | null;
  worldviewTruncated: boolean;
  scenes: NovelScenePlan[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  /** 核心（时间线快照）首次加载中：决定页面级加载态。 */
  loading: boolean;
  /** 核心错误：首次失败 = 页面错误态；已有数据时 = 刷新过期提示。 */
  loadError: string | null;
  /** 是否成功加载过一次核心数据（决定首次错误态 vs 刷新过期态）。 */
  loaded: boolean;
  /** 辅助数据请求在途（首次或刷新）。 */
  refsLoading: boolean;
  /** 是否完成过一轮辅助加载（成功或失败）。 */
  refsLoaded: boolean;
  /** 辅助分组错误状态：null = 该组正常；非 null = 该组失败（旧数据保留与否见 §6.1）。 */
  refErrors: TimelineRefErrors;
  /** 重新加载核心 + 全部辅助（保存 / 删除后的统一刷新入口）。 */
  reload: () => Promise<void>;
  /** 仅刷新核心：首次失败时带加载态，已有数据时静默刷新并保留旧快照。 */
  reloadCore: () => Promise<void>;
  /** 仅刷新辅助数据：allSettled 逐组结算，失败组保留旧数据并更新 refErrors。 */
  reloadRefs: () => Promise<void>;
}

/** 数据加载 hook：切项目重置；核心与辅助各自带序号，过期结果一律不写入。 */
export function useTimelineData(projectId: string): TimelineDataResult {
  const [snapshot, setSnapshot] = useState<TimelineSnapshot>(() =>
    buildEmptyTimelineSnapshot(),
  );
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [chapterVolumes, setChapterVolumes] = useState<VolumeLabelSource[]>([]);
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [worldviews, setWorldviews] = useState<NovelWorldviewEntry[]>([]);
  // 首屏只是部分缓存：total 用于「已加载 N / 共 M」口径，truncated 表示仍有未加载条目。
  const [characterTotal, setCharacterTotal] = useState<number | null>(null);
  const [characterTruncated, setCharacterTruncated] = useState(false);
  const [worldviewTotal, setWorldviewTotal] = useState<number | null>(null);
  const [worldviewTruncated, setWorldviewTruncated] = useState(false);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [plotlines, setPlotlines] = useState<NovelPlotline[]>([]);
  const [nodes, setNodes] = useState<NovelOutlineNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [refsLoading, setRefsLoading] = useState(true);
  const [refsLoaded, setRefsLoaded] = useState(false);
  const [refErrors, setRefErrors] = useState<TimelineRefErrors>(() =>
    buildEmptyRefErrors(),
  );
  // 核心与辅助各自独立代次：任一条在途请求只作废自己那一层。
  const coreSeqRef = useRef(0);
  const refsSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const loadedRef = useRef(false);
  const projectRef = useRef(projectId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      coreSeqRef.current += 1;
      refsSeqRef.current += 1;
    };
  }, []);

  /** 核心数据：novelTimelineSnapshot，独立决定页面级 loading / error / ready。 */
  async function loadTimelineCore(targetProject: string, showSpinner: boolean) {
    if (!mountedRef.current || projectRef.current !== targetProject) return;
    const seq = ++coreSeqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const timeline = await novelTimelineSnapshot(targetProject);
      // 项目已切换（projectRef 更新）或组件卸载：过期响应一律丢弃。
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 核心快照兑现 null/undefined：按主数据失败分流，落页面级错误与重试，不解引用空值。
      if (timeline == null) {
        setLoadError("时间线快照返回为空");
        return;
      }
      setSnapshot({
        timelineRevision: timeline.timelineRevision,
        events: timeline.events,
        relations: timeline.relations,
        presentations: timeline.presentations,
        eventLinks: timeline.eventLinks,
      });
      setLoadError(null);
      loadedRef.current = true;
      setLoaded(true);
    } catch (error) {
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 失败只记录错误：已有快照原样保留（刷新失败不得清空、不得伪装成空数据）。
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === coreSeqRef.current) setLoading(false);
    }
  }

  /** 刷新核心：已有数据时不显示加载态（后台刷新，保留旧快照）。 */
  function reloadTimelineCore() {
    return loadTimelineCore(projectId, !loadedRef.current);
  }

  /**
   * 辅助数据：五组请求 allSettled 逐组结算。
   * 成功组覆写该组数据并清除该组错误；失败组写入独立错误状态并保留最后一次成功数据。
   * 任一组失败不影响其他组，也不影响核心。
   */
  async function loadTimelineReferences(targetProject: string) {
    if (!mountedRef.current || projectRef.current !== targetProject) return;
    const seq = ++refsSeqRef.current;
    setRefsLoading(true);
    async function loadChapters() {
      const first = await novelChapterList(targetProject, { limit: 1000, offset: 0, directorySnapshot: true });
      if (!first?.truncated) return first;
      // 分页指纹由既有目录读取器校验；只读取摘要，不为时间线加载正文。
      return readNovelChapterPages(targetProject, (id, page) =>
        page.offset === 0 ? Promise.resolve(first) : novelChapterList(id, page), () =>
        mountedRef.current && seq === refsSeqRef.current && projectRef.current === targetProject);
    }
    const results = await Promise.allSettled([
      loadChapters(),
      novelCharacterList(targetProject),
      novelWorldviewList(targetProject, null, null, { includeKindCounts: false }),
      novelStoryPlanningSnapshot(targetProject),
      novelScenePlanningSnapshot(targetProject),
    ]);
    // 项目已切换或组件卸载：本轮全部丢弃（包括成功组），下一轮加载会重新请求。
    if (!mountedRef.current || seq !== refsSeqRef.current || projectRef.current !== targetProject) {
      return;
    }
    const [chapterResult, characterResult, worldviewResult, planning, sceneResult] = results;
    const nextErrors = buildEmptyRefErrors();

    // 辅助组兑现 null/缺数组：归入该组局部错误，保留上次成功数据，不用空数组冒充成功空态。
    if (chapterResult.status === "fulfilled" && Array.isArray(chapterResult.value?.chapters)) {
      setChapters(chapterResult.value.chapters);
      setChapterVolumes(chapterResult.value.volumes ?? []);
    } else {
      nextErrors.chapters =
        chapterResult.status === "fulfilled" ? "章节数据返回为空" : errorText(chapterResult.reason);
    }

    if (characterResult.status === "fulfilled" && Array.isArray(characterResult.value?.characters)) {
      setCharacters(characterResult.value.characters);
      setCharacterTotal(
        typeof characterResult.value.total === "number" ? characterResult.value.total : null,
      );
      setCharacterTruncated(Boolean(characterResult.value.truncated));
    } else {
      nextErrors.characters =
        characterResult.status === "fulfilled" ? "人物数据返回为空" : errorText(characterResult.reason);
    }

    if (worldviewResult.status === "fulfilled" && Array.isArray(worldviewResult.value?.entries)) {
      setWorldviews(worldviewResult.value.entries);
      setWorldviewTotal(
        typeof worldviewResult.value.total === "number" ? worldviewResult.value.total : null,
      );
      setWorldviewTruncated(Boolean(worldviewResult.value.truncated));
    } else {
      nextErrors.worldviews =
        worldviewResult.status === "fulfilled" ? "世界观数据返回为空" : errorText(worldviewResult.reason);
    }

    if (planning.status === "fulfilled" && Array.isArray(planning.value?.plotlines) && Array.isArray(planning.value?.nodes)) {
      setPlotlines(planning.value.plotlines);
      setNodes(planning.value.nodes);
    } else {
      nextErrors.storyPlanning =
        planning.status === "fulfilled" ? "剧情线 / 大纲数据返回为空" : errorText(planning.reason);
    }

    if (sceneResult.status === "fulfilled" && Array.isArray(sceneResult.value?.scenes)) {
      setScenes(sceneResult.value.scenes);
    } else {
      nextErrors.scenePlanning =
        sceneResult.status === "fulfilled" ? "场景数据返回为空" : errorText(sceneResult.reason);
    }

    setRefErrors(nextErrors);
    setRefsLoaded(true);
    setRefsLoading(false);
  }

  /** 刷新辅助数据（供 UI 重试与保存流程复用）。 */
  function reloadTimelineReferences() {
    return loadTimelineReferences(projectId);
  }

  useEffect(() => {
    projectRef.current = projectId;
    // 切项目：作废旧项目在途请求并立即清空旧项目核心 + 辅助数据与错误态，
    // 避免新项目下短暂显示上一项目事件或残留上一项目错误。
    coreSeqRef.current += 1;
    refsSeqRef.current += 1;
    loadedRef.current = false;
    setLoaded(false);
    setSnapshot(buildEmptyTimelineSnapshot());
    setChapters([]);
    setChapterVolumes([]);
    setCharacters([]);
    setCharacterTotal(null);
    setCharacterTruncated(false);
    setWorldviews([]);
    setWorldviewTotal(null);
    setWorldviewTruncated(false);
    setScenes([]);
    setPlotlines([]);
    setNodes([]);
    setLoadError(null);
    setRefErrors(buildEmptyRefErrors());
    setRefsLoaded(false);
    setLoading(true);
    setRefsLoading(true);
    void loadTimelineCore(projectId, true);
    void loadTimelineReferences(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useProjectOperationRefresh(projectId, TIMELINE_OPERATION_KINDS, () => { void Promise.allSettled([reloadTimelineCore(), reloadTimelineReferences()]); });
  return {
    snapshot,
    chapters,
    chapterVolumes,
    characters,
    worldviews,
    characterTotal,
    characterTruncated,
    worldviewTotal,
    worldviewTruncated,
    scenes,
    plotlines,
    nodes,
    loading,
    loadError,
    loaded,
    refsLoading,
    refsLoaded,
    refErrors,
    reload: async () => {
      // 保存 / 删除后的统一刷新：核心与辅助互不阻塞，任一失败由各自状态表达。
      await Promise.allSettled([reloadTimelineCore(), reloadTimelineReferences()]);
    },
    reloadCore: reloadTimelineCore,
    reloadRefs: reloadTimelineReferences,
  };
}

/** 汇总当前失败的辅助组（顺序稳定，供状态提示文案使用）。 */
export function failedTimelineRefGroups(errors: TimelineRefErrors): TimelineRefGroup[] {
  return TIMELINE_REF_GROUPS.filter((group) => errors[group] !== null);
}

/** 各辅助组判定「是否有可保留旧数据」所需的引用数据。 */
export interface TimelineRefDataShape {
  chapters: { length: number };
  characters: { length: number };
  worldviews: { length: number };
  scenes: { length: number };
  plotlines: { length: number };
  nodes: { length: number };
}

/**
 * 失败的辅助组中是否存在可保留的旧数据（纯函数）：
 * 决定「更新失败，正在显示上次列表」vs「暂不可用」文案；只看失败组自身，
 * 不因其他组有数据而误报「正在显示上次列表」。
 */
export function failedRefGroupsHaveData(
  errors: TimelineRefErrors,
  data: TimelineRefDataShape,
): boolean {
  return TIMELINE_REF_GROUPS.some((group) => {
    if (errors[group] === null) return false;
    switch (group) {
      case "chapters":
        return data.chapters.length > 0;
      case "characters":
        return data.characters.length > 0;
      case "worldviews":
        return data.worldviews.length > 0;
      case "storyPlanning":
        return data.plotlines.length > 0 || data.nodes.length > 0;
      case "scenePlanning":
        return data.scenes.length > 0;
    }
  });
}

/**
 * 辅助组「不可用」判定（纯函数）：该组有错误且没有任何已加载数据时，
 * 依赖它的选择器进入禁用「暂不可用」态；有旧数据时保持可用并显示过期提示。
 */
export function isTimelineRefUnavailable(errors: TimelineRefErrors, group: TimelineRefGroup, count: number): boolean {
  return errors[group] !== null && count === 0;
}
