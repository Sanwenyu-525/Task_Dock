//! 故事时间线数据加载与视图状态机（2026-11-29 从 `TimelinePanel.tsx` 拆出）。
//!
//! ## 为什么单独成文件
//! 1. `TimelinePanel.tsx` 已超过项目 800 行高优先级治理线，新逻辑不得继续堆入；
//! 2. 首次加载失败被误判为「还没有时间线事件」是 P1 状态缺陷，抽成纯函数后可直接单测；
//! 3. 切项目时必须先清空上一项目快照，避免旧项目事件在新项目下短暂可见。
//!
//! ## 状态契约（与 ui-governance/05 §3.2 一致）
//! ```
//! 首次加载 → loading（仅加载态）
//!          → error（仅错误 + 重试，不得显示空态）
//!          → ready  → 空快照 = 创建引导；有事件 = 时间线
//! 刷新     → 成功替换；失败保留旧快照并标记 staleError（不得清空、不得降级为空态）
//! ```

import { useEffect, useRef, useState } from "react";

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

/** 看板与详情共用的事件快照（只读）。 */
export interface TimelineSnapshot {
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

export interface TimelineDataResult {
  snapshot: TimelineSnapshot;
  chapters: NovelChapterSummary[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  characterTotal: number | null;
  characterTruncated: boolean;
  worldviewTotal: number | null;
  worldviewTruncated: boolean;
  scenes: NovelScenePlan[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  loading: boolean;
  loadError: string | null;
  /** 是否成功加载过一次（决定首次错误态 vs 刷新过期态）。 */
  loaded: boolean;
  /** 重新加载：首次失败时带加载态，已有数据时静默刷新并保留旧数据。 */
  reload: () => Promise<void>;
}

/** 数据加载 hook：切项目重置；所有请求带序号，过期结果不写入。 */
export function useTimelineData(projectId: string): TimelineDataResult {
  const [snapshot, setSnapshot] = useState<TimelineSnapshot>(() =>
    buildEmptyTimelineSnapshot(),
  );
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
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
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const loadedRef = useRef(false);
  const projectRef = useRef(projectId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  async function load(targetProject: string, showSpinner: boolean) {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const [timeline, chapterResult, characterResult, worldviewResult, planning, sceneResult] =
        await Promise.all([
          novelTimelineSnapshot(targetProject),
          novelChapterList(targetProject),
          novelCharacterList(targetProject),
          novelWorldviewList(targetProject, null, null, { includeKindCounts: false }),
          novelStoryPlanningSnapshot(targetProject),
          novelScenePlanningSnapshot(targetProject),
        ]);
      // 项目已切换（projectRef 更新）或组件卸载：过期响应一律丢弃。
      if (!mountedRef.current || seq !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setSnapshot({
        events: timeline.events,
        relations: timeline.relations,
        presentations: timeline.presentations,
        eventLinks: timeline.eventLinks,
      });
      setChapters(chapterResult.chapters);
      setCharacters(characterResult.characters);
      setCharacterTotal(typeof characterResult.total === "number" ? characterResult.total : null);
      setCharacterTruncated(Boolean(characterResult.truncated));
      setWorldviews(worldviewResult.entries);
      setWorldviewTotal(typeof worldviewResult.total === "number" ? worldviewResult.total : null);
      setWorldviewTruncated(Boolean(worldviewResult.truncated));
      setPlotlines(planning.plotlines);
      setNodes(planning.nodes);
      setScenes(sceneResult.scenes);
      setLoadError(null);
      loadedRef.current = true;
      setLoaded(true);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 失败只记录错误：已有快照原样保留（刷新失败不得清空、不得伪装成空数据）。
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    projectRef.current = projectId;
    // 切项目：作废旧项目在途请求并立即清空旧项目快照，避免新项目下短暂显示上一项目事件。
    seqRef.current += 1;
    loadedRef.current = false;
    setLoaded(false);
    setSnapshot(buildEmptyTimelineSnapshot());
    setChapters([]);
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
    setLoading(true);
    void load(projectId, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return {
    snapshot,
    chapters,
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
    reload: () => load(projectId, !loadedRef.current),
  };
}
