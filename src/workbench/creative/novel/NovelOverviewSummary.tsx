//! 小说工作空间概览（第五轮，按 2026-11-27 概览效果图重构）。
//!
//! 这一轮把概览从「指标卡堆叠」改成**一屏能回答四个问题**的工作台首页：
//! 1. 这本书是什么（书名 / 题材 / 一句话方向）；
//! 2. 写到哪了（字数目标、卷章、创作进度、继续创作）；
//! 3. 下一步做什么（写作事项优先，没有事项时用真实数据给出可执行建议）；
//! 4. 最近改了什么（章节 / 人物 / 世界观 / 时间线的统一变更流）。
//!
//! 2026-11-29 UI 治理：五类统计统一走 DataCard；右栏收敛为「下一步重点 /
//! 项目简介 / 快速操作」三块，写作节奏并入创作进度；全新项目主区只保留一个完整引导。
//!
//! 数据口径（不得为了视觉效果编造）：
//! - 统计仍来自 `novel_overview_stats`（后端整表聚合）；章节/分卷明细来自既有
//!   `novel_chapter_list` / `novel_volume_list`，前端不遍历正文；
//! - 题材、叙事视角、预计完成来自轻量故事企划摘要（`novel_story_planning_summary`），
//!   只读 brief 与大纲/剧情线计数，不加载完整大纲树；
//! - 最近章节来自按 `updated_at` 倒序的轻量查询（`novel_chapter_recent_list`），
//!   不再依赖按 sortOrder 的前 5000 条章节列表；
//! - 最近编辑中的人物 / 世界观由后端按 `updated_at` 倒序取小批量候选
//!   （`order="updated"` + 小 limit），晚创建但刚改过的资料也能进入最近编辑；
//! - 时间线只读取按 `updated_at` 倒序的最近事件（`novel_timeline_recent_events`），
//!   不加载关系、展示数据与事件关联；
//! - 「近 7 天更新」是**近 7 天有保存的章节及其当前字数**，不是按日增量（本地没有该历史）；
//! - 分卷完成度按「有正文字数（wordCount > 0）的章节 / 卷内章节数」计算，界面上写明
//!   「章节完成度」；章节列表截断在 5000 条防御上限时，不用部分列表计算全量完成度；
//! - 未设置全书目标时不显示完成率，避免用 0 当分母算出假的 100%；
//! - 异步纪律：项目作用域 + 独立请求序号，切项目后旧响应不得写回。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  BookOpenText,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Circle,
  Clock3,
  Globe2,
  Info,
  Layers3,
  ListTree,
  Loader2,
  PenLine,
  Plus,
  RefreshCw,
  Target,
  Users,
  Zap,
} from "lucide-react";

import DataCard from "../../../components/ui/DataCard";
import EmptyState from "../../../components/ui/EmptyState";
import { errorText } from "./shared";
import {
  novelChapterList,
  novelChapterRecentList,
  novelCharacterList,
  novelOverviewStats,
  novelStoryPlanningSummary,
  novelTimelineRecentEvents,
  novelVolumeList,
  novelWorldviewList,
} from "./ipc";
import { WORLDVIEW_KIND_LABELS } from "./types";
import type {
  NovelChapterSummary,
  NovelCharacter,
  NovelOverviewStats,
  NovelWorldviewEntry,
} from "./types";
import type { NovelStoryBrief } from "./storyPlanning";
import type { NovelTimelineEvent } from "./timelineScene";
import { formatLocalizedDate } from "../../../i18n/format";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { useNovelGoalEditor, MAX_TARGET_WORDS } from "./useNovelGoalEditor";
import "./novelOverview.css";

const EXTERNAL_KINDS = ["novel.project_goal", "novel.chapter", "novel.volume", "novel.character", "novel.worldview"];
const CHAPTER_PREVIEW_LIMIT = 6;
const ACTIVITY_PREVIEW_LIMIT = 4;
const ACTIVITY_EXPANDED_LIMIT = 10;
/** 最近编辑候选：人物 / 世界观各取最近更新的前 20 条，再与章节快照合并倒序展示。 */
const RECENT_EDIT_CANDIDATE_LIMIT = 20;
const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

/** 概览可跳转的模块：全部是既有 `WorkspaceModuleId`，不造新入口。 */
export type NovelOverviewModuleId =
  | "manuscript"
  | "items"
  | "storyPlanning"
  | "timeline"
  | "characters"
  | "characterArcs"
  | "worldview"
  | "threads"
  | "revisions"
  | "review"
  | "scenePlanning"
  | "links"
  | "settings";

/**
 * 「下一步重点」可复用项目事项：只读标题/阶段/状态，是否可写由事项模块负责。
 * 结构上兼容 `WorkspaceItem`，避免概览再复制一套领域模型。
 */
export interface NovelOverviewFocusItem {
  id: string;
  title: string;
  stage?: string;
  status: string;
}

export interface NovelOverviewSummaryProps {
  projectId: string;
  projectName?: string;
  /** 项目备注：只在故事企划还没有一句话方向时兜底，不覆盖企划。 */
  projectNote?: string;
  archived: boolean;
  /** 写作事项：由外层项目上下文传入，概览只展示状态，不直接写库。 */
  items?: NovelOverviewFocusItem[];
  itemsStatus?: "idle" | "loading" | "ready" | "error";
  /** 只描述事项通道的失败，不把任务关联失败写成事项读取失败。 */
  itemsError?: string | null;
  /** 事项重试走外层项目上下文；概览不另建数据 Store。 */
  onReloadItems?: () => void;
  /** 「继续写这一章 / 开始写作」由外层切到正文模块。 */
  onOpenManuscript: (chapterId?: string) => void;
  /** 概览里的模块入口；由外层统一走模块切换。 */
  onOpenModule?: (moduleId: NovelOverviewModuleId) => void;
}

type LoadState = "loading" | "ready" | "error";

type VolumeRow = {
  id: string;
  title: string;
  sortOrder: number;
  chapters: NovelChapterSummary[];
  words: number;
  written: number;
  /** 没有章节时不可计算完成度，界面显示「—」而不是假的 0%。 */
  completion: number | null;
};

type ActivityKind = "chapter" | "character" | "worldview" | "timeline";

interface ActivityRow {
  key: string;
  kind: ActivityKind;
  title: string;
  at: number;
  iso: string;
  meta: string;
  right: string;
  chapterId?: string;
}

interface FocusSuggestion {
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
  tip?: string;
}

function formatCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("zh-CN");
}

function formatPercent(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  return Number.isInteger(value) ? `${value}%` : `${value.toFixed(1)}%`;
}

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 「今天 10:24 / 昨天 21:18 / 11月22日 21:30」：比相对时间更利于快速定位。 */
function formatActivityTime(value: string): string {
  const date = parseDate(value);
  if (!date) return "时间未知";
  const now = new Date();
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameDay(date, now)) return `今天 ${time}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (sameDay(date, yesterday)) return `昨天 ${time}`;
  const yearPrefix = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}年`;
  return `${yearPrefix}${date.getMonth() + 1}月${date.getDate()}日 ${time}`;
}

function ActivityIcon({ kind }: { kind: ActivityKind }) {
  switch (kind) {
    case "chapter":
      return <BookOpenText size={14} aria-hidden="true" />;
    case "character":
      return <Users size={14} aria-hidden="true" />;
    case "worldview":
      return <Globe2 size={14} aria-hidden="true" />;
    case "timeline":
      return <CalendarDays size={14} aria-hidden="true" />;
  }
}

export function NovelOverviewSummary({
  projectId,
  projectName,
  projectNote,
  archived,
  items = [],
  itemsStatus = "loading",
  itemsError = null,
  onReloadItems,
  onOpenManuscript,
  onOpenModule,
}: NovelOverviewSummaryProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string; sortOrder: number }>>([]);
  const [recentChapters, setRecentChapters] = useState<NovelChapterSummary[]>([]);
  const [brief, setBrief] = useState<NovelStoryBrief | null>(null);
  const [outlineNodeCount, setOutlineNodeCount] = useState(0);
  const [plotlineCount, setPlotlineCount] = useState(0);
  const [characters, setCharacters] = useState<NovelCharacter[]>([]);
  const [worldviews, setWorldviews] = useState<NovelWorldviewEntry[]>([]);
  const [events, setEvents] = useState<NovelTimelineEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [chaptersState, setChaptersState] = useState<LoadState>("loading");
  const [volumesState, setVolumesState] = useState<LoadState>("loading");
  const [recentChaptersState, setRecentChaptersState] = useState<LoadState>("loading");
  const [chaptersError, setChaptersError] = useState<string | null>(null);
  const [volumesError, setVolumesError] = useState<string | null>(null);
  const [recentChaptersError, setRecentChaptersError] = useState<string | null>(null);
  const [chaptersTruncated, setChaptersTruncated] = useState(false);
  const [storySummaryState, setStorySummaryState] = useState<LoadState>("loading");
  const [extrasLoading, setExtrasLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [extrasFailed, setExtrasFailed] = useState<string[]>([]);
  const [expandedVolumes, setExpandedVolumes] = useState<Set<string>>(new Set());
  const [expandedChapterLists, setExpandedChapterLists] = useState<Set<string>>(new Set());
  const [showAllActivity, setShowAllActivity] = useState(false);

  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const extrasSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const expansionInitializedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 卸载即作废在途请求，避免 setState 打到已卸载组件。
      seqRef.current += 1;
      detailSeqRef.current += 1;
      extrasSeqRef.current += 1;
    };
  }, []);

  const load = useCallback(async (targetProject: string) => {
    const token = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await novelOverviewStats(targetProject);
      if (!mountedRef.current || token !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setStats(result);
    } catch (cause) {
      if (!mountedRef.current || token !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 失败时保留上一次的统计（不把「读取失败」显示成「0 章 0 字」）。
      setError(errorText(cause));
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, []);

  /**
   * 章节 / 分卷 / 最近章节三路独立：任一路失败都不清掉其它通道已成功的数据。
   * 章节列表超过 5000 条时保留 `truncated`，全量完成度与近 7 天明细都不得用
   * 部分列表冒充完整。
   */
  const loadDetails = useCallback(async (targetProject: string) => {
    const token = ++detailSeqRef.current;
    setChaptersState("loading");
    setVolumesState("loading");
    setRecentChaptersState("loading");
    setChaptersError(null);
    setVolumesError(null);
    setRecentChaptersError(null);
    const [chapterResult, volumeResult, recentResult] = await Promise.allSettled([
      novelChapterList(targetProject),
      novelVolumeList(targetProject),
      novelChapterRecentList(targetProject, RECENT_EDIT_CANDIDATE_LIMIT),
    ]);
    if (!mountedRef.current || token !== detailSeqRef.current || projectRef.current !== targetProject) {
      return;
    }
    if (chapterResult.status === "fulfilled") {
      setChapters(chapterResult.value.chapters ?? []);
      setChaptersTruncated(Boolean(chapterResult.value.truncated));
      setChaptersState("ready");
    } else {
      setChaptersState("error");
      setChaptersError(errorText(chapterResult.reason));
    }
    if (volumeResult.status === "fulfilled") {
      setVolumes(
        (volumeResult.value.volumes ?? []).map((volume) => ({
          id: volume.id,
          title: volume.title,
          sortOrder: volume.sortOrder,
        })),
      );
      setVolumesState("ready");
    } else {
      setVolumesState("error");
      setVolumesError(errorText(volumeResult.reason));
    }
    if (recentResult.status === "fulfilled") {
      setRecentChapters(recentResult.value.chapters ?? []);
      setRecentChaptersState("ready");
    } else {
      setRecentChaptersState("error");
      setRecentChaptersError(errorText(recentResult.reason));
    }
  }, []);

  /**
   * 故事企划摘要 + 人物 + 世界观 + 最近时间线事件：四路独立降级。
   * 概览不加载完整大纲树/剧情线，也不加载时间线关系、展示与事件关联；
   * 只读取标题、更新时间与必要的空项目计数。
   */
  const loadExtras = useCallback(async (targetProject: string) => {
    const token = ++extrasSeqRef.current;
    setExtrasLoading(true);
    setStorySummaryState("loading");
    try {
      const [briefResult, characterResult, worldviewResult, timelineResult] = await Promise.allSettled([
        novelStoryPlanningSummary(targetProject),
        novelCharacterList(targetProject, null, {
          order: "updated",
          limit: RECENT_EDIT_CANDIDATE_LIMIT,
        }),
        novelWorldviewList(targetProject, null, null, {
          order: "updated",
          limit: RECENT_EDIT_CANDIDATE_LIMIT,
        }),
        novelTimelineRecentEvents(targetProject, RECENT_EDIT_CANDIDATE_LIMIT),
      ]);
      if (!mountedRef.current || token !== extrasSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      const failed: string[] = [];
      if (briefResult.status === "fulfilled") {
        setBrief(briefResult.value.brief);
        setOutlineNodeCount(briefResult.value.outlineNodes ?? 0);
        setPlotlineCount(briefResult.value.plotlines ?? 0);
        setStorySummaryState("ready");
      } else {
        setStorySummaryState("error");
        failed.push("故事企划");
      }
      if (characterResult.status === "fulfilled") {
        setCharacters(characterResult.value.characters ?? []);
      } else {
        failed.push("人物档案");
      }
      if (worldviewResult.status === "fulfilled") {
        setWorldviews(worldviewResult.value.entries ?? []);
      } else {
        failed.push("世界观设定");
      }
      if (timelineResult.status === "fulfilled") {
        setEvents(timelineResult.value ?? []);
      } else {
        failed.push("时间线事件");
      }
      setExtrasFailed(failed);
    } finally {
      if (mountedRef.current && token === extrasSeqRef.current) setExtrasLoading(false);
    }
  }, []);

  const { editing, targetInput, setTargetInput, goalError, savingGoal,
    beginEdit, cancelEdit, saveGoal, submitGoal } = useNovelGoalEditor(projectId, stats, archived, load);
  useProjectOperationRefresh(projectId, EXTERNAL_KINDS, refreshAll, savingGoal);

  useEffect(() => {
    // 切项目：立即丢掉旧项目的统计与明细，避免一帧旧数据。
    setStats(null);
    setChapters([]);
    setVolumes([]);
    setRecentChapters([]);
    setBrief(null);
    setOutlineNodeCount(0);
    setPlotlineCount(0);
    setCharacters([]);
    setWorldviews([]);
    setEvents([]);
    setExtrasFailed([]);
    setLoading(true);
    setChaptersState("loading");
    setVolumesState("loading");
    setRecentChaptersState("loading");
    setChaptersError(null);
    setVolumesError(null);
    setRecentChaptersError(null);
    setChaptersTruncated(false);
    setStorySummaryState("loading");
    setShowAllActivity(false);
    setExpandedVolumes(new Set());
    setExpandedChapterLists(new Set());
    expansionInitializedRef.current = false;
    void load(projectId);
    void loadDetails(projectId);
    void loadExtras(projectId);
  }, [load, loadDetails, loadExtras, projectId]);

  const statsReady = stats !== null;
  const statsFailed = !statsReady && error !== null;
  const detailLoading =
    chaptersState === "loading" ||
    volumesState === "loading" ||
    recentChaptersState === "loading";
  const detailError = [chaptersError, volumesError].filter(Boolean).join("；") || null;
  const targetWords = stats?.targetWords && stats.targetWords > 0 ? stats.targetWords : null;
  const rate = useMemo(() => {
    if (!stats || !targetWords || targetWords <= 0) return null;
    return (stats.words / targetWords) * 100;
  }, [stats, targetWords]);

  const lastChapter = stats?.lastChapter ?? null;

  const sortedChapters = useMemo(
    () => chapters.slice().sort((a, b) => a.sortOrder - b.sortOrder),
    [chapters],
  );

  const canComputeCompletion =
    statsReady &&
    chaptersState === "ready" &&
    volumesState === "ready" &&
    !chaptersTruncated &&
    sortedChapters.length === stats.chapters;

  const volumesMismatch =
    statsReady && volumesState === "ready" && volumes.length !== stats.volumes;
  const chaptersMismatch =
    statsReady && chaptersState === "ready" && chapters.length !== stats.chapters;

  const volumeRows = useMemo<VolumeRow[]>(() => {
    const rows = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => {
        const owned = sortedChapters.filter((chapter) => chapter.volumeId === volume.id);
        const words = owned.reduce((sum, chapter) => sum + chapter.wordCount, 0);
        const written = owned.filter((chapter) => chapter.wordCount > 0).length;
        return {
          ...volume,
          chapters: owned,
          words,
          written,
          completion:
            canComputeCompletion && owned.length > 0 ? (written / owned.length) * 100 : null,
        };
      });
    const assigned = new Set(rows.flatMap((row) => row.chapters.map((chapter) => chapter.id)));
    const loose = sortedChapters.filter((chapter) => !assigned.has(chapter.id));
    if (loose.length > 0) {
      const written = loose.filter((chapter) => chapter.wordCount > 0).length;
      rows.push({
        id: "unfiled",
        title: "未分卷 / 分卷未知",
        sortOrder: 9999,
        chapters: loose,
        words: loose.reduce((sum, chapter) => sum + chapter.wordCount, 0),
        written,
        completion: canComputeCompletion ? (written / loose.length) * 100 : null,
      });
    }
    return rows;
  }, [canComputeCompletion, sortedChapters, volumes]);

  const currentVolume = useMemo(() => {
    if (!lastChapter) return null;
    return (
      volumeRows.find((volume) => volume.chapters.some((chapter) => chapter.id === lastChapter.chapterId)) ??
      null
    );
  }, [lastChapter, volumeRows]);

  // 默认展开当前章节所在卷（或第一个真实分卷）；刷新不重置用户手动展开的卷。
  useEffect(() => {
    if (expansionInitializedRef.current) return;
    if (volumesState !== "ready" || volumeRows.length === 0) return;
    const target =
      currentVolume ??
      volumeRows.find((volume) => volume.id !== "unfiled") ??
      volumeRows[0];
    setExpandedVolumes((previous) =>
      previous.has(target.id) ? previous : new Set([target.id]),
    );
    expansionInitializedRef.current = true;
  }, [currentVolume, volumeRows, volumesState]);

  const totalWrittenChapters = useMemo(
    () => sortedChapters.filter((chapter) => chapter.wordCount > 0).length,
    [sortedChapters],
  );

  const chapterCompletion = useMemo(() => {
    // 07 口径：没有章节时完成度是「无法计算」，不是 0%。
    if (!statsReady || stats.chapters === 0) return null;
    // 列表被 5000 上限截断或与统计不一致时，不能用部分列表冒充全量完成度。
    if (!canComputeCompletion) return null;
    return (totalWrittenChapters / stats.chapters) * 100;
  }, [canComputeCompletion, stats, statsReady, totalWrittenChapters]);

  const overallPercent = rate ?? chapterCompletion;
  const overallLabel = rate !== null ? "整体进度" : "章节完成度";

  const weekly = useMemo(() => {
    if (!canComputeCompletion) return null;
    const now = new Date();
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(now);
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (6 - index));
      return {
        date,
        label: WEEKDAY_LABELS[date.getDay()],
        chapters: 0,
        words: 0,
      };
    });
    for (const chapter of chapters) {
      const date = parseDate(chapter.updatedAt);
      if (!date) continue;
      const bucket = days.find((day) => sameDay(day.date, date));
      if (!bucket) continue;
      bucket.chapters += 1;
      bucket.words += chapter.wordCount;
    }
    const max = Math.max(1, ...days.map((day) => day.chapters));
    return { days, max, totalChapters: days.reduce((sum, day) => sum + day.chapters, 0) };
  }, [canComputeCompletion, chapters]);

  const activityRows = useMemo<ActivityRow[]>(() => {
    const rows: ActivityRow[] = [];

    // 最近章节来自按 updated_at 倒序的轻量查询，不再依赖按 sortOrder 的前 5000 条。
    for (const chapter of recentChapters) {
      const date = parseDate(chapter.updatedAt);
      if (!date) continue;
      rows.push({
        key: `chapter-${chapter.id}`,
        kind: "chapter",
        title: chapter.title,
        at: date.getTime(),
        iso: chapter.updatedAt,
        meta: "保存章节",
        right: chapter.wordCount > 0 ? `${formatCount(chapter.wordCount)} 字` : "未写",
        chapterId: chapter.id,
      });
    }

    // 最近章节查询失败时，最多保留统计里的 lastChapter，不拿 sortOrder 列表伪装最近编辑。
    if (recentChapters.length === 0 && recentChaptersState === "error" && lastChapter) {
      const date = parseDate(lastChapter.updatedAt);
      if (date) {
        rows.push({
          key: `chapter-${lastChapter.chapterId}`,
          kind: "chapter",
          title: lastChapter.title,
          at: date.getTime(),
          iso: lastChapter.updatedAt,
          meta: "保存章节",
          right: `${formatCount(lastChapter.wordCount)} 字`,
          chapterId: lastChapter.chapterId,
        });
      }
    }

    for (const character of characters) {
      const date = parseDate(character.updatedAt);
      if (!date) continue;
      rows.push({
        key: `character-${character.id}`,
        kind: "character",
        title: `人物：${character.name}`,
        at: date.getTime(),
        iso: character.updatedAt,
        meta: "更新人物档案",
        right: "",
      });
    }

    for (const entry of worldviews) {
      const date = parseDate(entry.updatedAt);
      if (!date) continue;
      rows.push({
        key: `worldview-${entry.id}`,
        kind: "worldview",
        title: `世界观：${entry.name}`,
        at: date.getTime(),
        iso: entry.updatedAt,
        meta: `更新${WORLDVIEW_KIND_LABELS[entry.kind] ?? "设定"}`,
        right: "",
      });
    }

    for (const event of events) {
      const date = parseDate(event.updatedAt);
      if (!date) continue;
      rows.push({
        key: `timeline-${event.id}`,
        kind: "timeline",
        title: `时间线：${event.title}`,
        at: date.getTime(),
        iso: event.updatedAt,
        meta: "更新时间线事件",
        right: "",
      });
    }

    return rows.sort((a, b) => b.at - a.at).slice(0, ACTIVITY_EXPANDED_LIMIT);
  }, [characters, events, lastChapter, recentChapters, recentChaptersState, worldviews]);

  const briefGenres = brief?.genre?.filter((genre) => genre.trim().length > 0).slice(0, 4) ?? [];
  const briefTags = useMemo(() => {
    const genres = brief?.genre?.filter((genre) => genre.trim().length > 0) ?? [];
    const tone = brief?.tone?.trim() ?? "";
    return (tone ? [...genres, tone] : genres).slice(0, 5);
  }, [brief]);
  const briefFailed = extrasFailed.includes("故事企划");

  const tagline = useMemo(() => {
    const fromBrief = brief?.logline?.trim() || brief?.premise?.trim();
    if (fromBrief) return fromBrief;
    const fromNote = projectNote?.split(/\r?\n/).map((line) => line.trim()).find(Boolean);
    if (fromNote) return fromNote;
    if (extrasLoading && !brief) return "正在读取故事企划…";
    if (briefFailed) return "故事企划读取失败，可到「故事企划」重试或补全。";
    return "还没有故事企划。补一句话梗概，让概览先立住整本书的方向。";
  }, [brief, briefFailed, extrasLoading, projectNote]);

  const stageLabel = useMemo(() => {
    if (!stats) return error ? "统计读取失败" : "读取中";
    if (stats.chapters === 0) return "筹备与设定";
    return currentVolume ? `正文创作 · ${currentVolume.title}` : "正文创作";
  }, [currentVolume, error, stats]);

  const focusItems = useMemo(() => {
    const rank: Record<string, number> = { doing: 0, blocked: 1, todo: 2, done: 3 };
    return items
      .filter((item) => item.status !== "archived")
      .slice()
      .sort((a, b) => (rank[a.status] ?? 9) - (rank[b.status] ?? 9))
      .slice(0, 5);
  }, [items]);

  function buildFocusSuggestions(): FocusSuggestion[] {
    if (!statsReady) return [];
    const suggestions: FocusSuggestion[] = [];
    const push = (
      id: string,
      label: string,
      run: () => void,
      enabled = true,
      tip?: string,
    ) => {
      if (suggestions.length >= 5) return;
      suggestions.push({
        id,
        label,
        run,
        disabled: !enabled,
        tip: enabled ? tip : tip ?? "当前入口不可用",
      });
    };
    const pushModule = (id: string, label: string, moduleId: NovelOverviewModuleId) => {
      push(
        id,
        label,
        () => onOpenModule?.(moduleId),
        Boolean(onOpenModule),
        onOpenModule ? undefined : "当前入口不可用，请检查项目布局",
      );
    };

    // 归档项目只给查看型动作：不出现「写下第一章 / 设置目标 / 建立人物」等写入建议。
    if (archived) {
      if (stats.chapters > 0) {
        push(
          "view-chapter",
          lastChapter ? `查看最近章节「${lastChapter.title}」` : "查看正文",
          () => onOpenManuscript(lastChapter?.chapterId),
        );
      }
      if (brief || outlineNodeCount > 0 || plotlineCount > 0) {
        pushModule("view-brief", "查看故事企划", "storyPlanning");
      }
      if (stats.characters > 0) {
        pushModule("view-character", "查看人物档案", "characters");
      }
      if (stats.worldviews > 0) {
        pushModule("view-worldview", "查看世界观资料", "worldview");
      }
      if (events.length > 0) {
        pushModule("view-timeline", "查看时间线", "timeline");
      }
      return suggestions;
    }

    if (stats.chapters === 0) {
      push("first-chapter", "写下第一章正文", () => onOpenManuscript());
    } else if (chaptersState === "ready" && volumesState === "ready" && !chaptersTruncated) {
      const emptyVolumes = volumeRows.filter(
        (volume) => volume.id !== "unfiled" && volume.chapters.length === 0,
      );
      const emptyVolume = emptyVolumes[0];
      if (emptyVolume) {
        pushModule(
          `volume-${emptyVolume.id}`,
          `为「${emptyVolume.title}」建立章节`,
          "manuscript",
        );
      }
      const zeroChapters = sortedChapters.filter((chapter) => chapter.wordCount === 0).slice(0, 2);
      for (const chapter of zeroChapters) {
        push(
          `chapter-${chapter.id}`,
          `补全「${chapter.title}」正文`,
          () => onOpenManuscript(chapter.id),
        );
      }
    }

    if (!brief && storySummaryState === "ready") {
      pushModule("brief", "补全故事企划（题材 / 视角 / 截稿）", "storyPlanning");
    }
    if (!targetWords) {
      push("goal", "设置全书目标字数", () => beginEdit());
    }
    if (stats.characters === 0) {
      pushModule("first-character", "建立第一位人物档案", "characters");
    }
    if (stats.worldviews === 0) {
      pushModule("first-worldview", "补充世界观设定", "worldview");
    }
    return suggestions;
  }

  function refreshAll() {
    const targetProject = projectRef.current;
    void load(targetProject);
    void loadDetails(targetProject);
    void loadExtras(targetProject);
  }

  function toggleVolume(volumeId: string) {
    setExpandedVolumes((previous) => {
      const next = new Set(previous);
      if (next.has(volumeId)) next.delete(volumeId);
      else next.add(volumeId);
      return next;
    });
  }

  function expandChapterList(volumeId: string) {
    setExpandedChapterLists((previous) => {
      if (previous.has(volumeId)) return previous;
      const next = new Set(previous);
      next.add(volumeId);
      return next;
    });
  }

  function collapseChapterList(volumeId: string) {
    setExpandedChapterLists((previous) => {
      if (!previous.has(volumeId)) return previous;
      const next = new Set(previous);
      next.delete(volumeId);
      return next;
    });
  }

  const statsLoading = !statsReady && !error;
  /** 统计缺失时显示「—」，只有拿到真实统计后才把 0 当作事实展示。 */
  const statValue = (value: number | undefined, unit: string) =>
    statsReady ? (
      <>
        {formatCount(value ?? 0)}
        <small>{unit}</small>
      </>
    ) : (
      "—"
    );
  /**
   * 全新项目：所有必要来源都成功返回且确实为空时才显示完整引导。
   * 写作事项是外层数据，也必须是「已读取且为空」；事项读取中/失败时
   * 不能把「未读到」演成「没有事项」。
   */
  const blankProject =
    statsReady &&
    chaptersState === "ready" &&
    volumesState === "ready" &&
    !detailLoading &&
    !extrasLoading &&
    storySummaryState === "ready" &&
    extrasFailed.length === 0 &&
    itemsStatus === "ready" &&
    stats.volumes === 0 &&
    stats.chapters === 0 &&
    stats.characters === 0 &&
    stats.worldviews === 0 &&
    volumes.length === stats.volumes &&
    chapters.length === stats.chapters &&
    chapters.length === 0 &&
    volumes.length === 0 &&
    characters.length === 0 &&
    worldviews.length === 0 &&
    events.length === 0 &&
    items.length === 0 &&
    brief === null &&
    outlineNodeCount === 0 &&
    plotlineCount === 0;
  const isRefreshing = loading || detailLoading || extrasLoading;
  const focusSuggestions = buildFocusSuggestions();
  const activityLimit = showAllActivity ? ACTIVITY_EXPANDED_LIMIT : ACTIVITY_PREVIEW_LIMIT;
  const visibleActivity = activityRows.slice(0, activityLimit);
  const canExpandActivity = activityRows.length > ACTIVITY_PREVIEW_LIMIT;
  const activityFailureSources = extrasFailed.filter((source) =>
    ["人物档案", "世界观设定", "时间线事件"].includes(source),
  );
  const activitySourceLoading =
    extrasLoading || recentChaptersState === "loading" || statsLoading;
  const coverMark = (projectName?.trim()?.[0] ?? "书").toUpperCase();
  const rawTitle = projectName?.trim() || "未命名作品";

  return (
    <div className="novel-ov" aria-label="小说工作空间概览">
      <div className="novel-ov-main">
        {/* ── 书籍 Hero ────────────────────────────────────────────── */}
        <section className="novel-ov-hero" aria-label="书籍概览">
          {/* 装饰圆环放在独立裁切层里：圆环按设计出血到右边界外，但不能计入
              hero 的可滚动宽度（1280 下曾造成 46px 内部横向溢出）。 */}
          <span className="novel-ov-hero-decor" aria-hidden="true" />
          <div className="novel-ov-cover" aria-hidden="true">
            <span className="novel-ov-cover-spine" />
            <span className="novel-ov-cover-mark">{coverMark}</span>
          </div>
          <div className="novel-ov-hero-body">
            <div className="novel-ov-hero-head">
              <h2 className="novel-ov-title" title={rawTitle}>《{rawTitle}》</h2>
              <span className="novel-ov-status" data-archived={archived ? "true" : "false"}>
                <span className="novel-ov-status-dot" aria-hidden="true" />
                {archived ? "已归档" : "进行中"}
              </span>
            </div>
            <div className="novel-ov-tags">
              <span className="novel-ov-tag novel-ov-tag--kind">
                <BookOpen size={12} aria-hidden="true" /> 小说
              </span>
              {briefTags.map((tag) => (
                <span className="novel-ov-tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
            <p className="novel-ov-tagline">{tagline}</p>
          </div>
        </section>

        {error && (
          <div className="novel-ov-error" role="alert">
            <span>
              {statsReady ? "小说统计刷新失败，以下保留上次数据：" : "小说统计读取失败："}
              {error}
            </span>
            <button type="button" className="ws-btn ws-btn-quiet" onClick={refreshAll}>
              重试
            </button>
          </div>
        )}

        {blankProject && (
          <section className="novel-ov-onboarding" aria-label="开始创作">
            <EmptyState
              size="lg"
              framed
              icon={<BookOpenText size={30} />}
              title="从第一章开始，让这本书立起来"
              hint="目前没有章节、分卷、人物、世界观、时间线或写作事项。先去写第一章；保存后统计会自动累计。"
              action={
                <button type="button" className="ws-btn ws-btn-primary" onClick={() => onOpenManuscript()}>
                  <BookOpen size={13} aria-hidden="true" />
                  {archived ? "查看正文" : "去写第一章"}
                </button>
              }
              secondaryAction={
                <button
                  type="button"
                  className="ws-btn"
                  disabled={!onOpenModule}
                  onClick={() => onOpenModule?.("characters")}
                >
                  <Users size={13} aria-hidden="true" />
                  {archived ? "查看人物档案" : "建立第一位人物"}
                </button>
              }
              testId="novel-overview-onboarding"
            />
          </section>
        )}

        {/* ── 全书指标：统一 DataCard，字数卡承载目标入口 ────────────── */}
        <section className="novel-ov-stats" aria-label="全书数据摘要">
          <DataCard
            className="novel-ov-stat-card novel-ov-stat-card--words"
            label="全书字数"
            tone="accent"
            loading={statsLoading}
            value={statValue(stats?.words, "字")}
            description={
              targetWords
                ? `${archived ? "项目已归档 · " : ""}目标 ${formatCount(targetWords)} 字 · 完成率 ${formatPercent(rate)}`
                : !statsReady
                  ? error
                    ? "统计读取失败，未显示 0"
                    : "正在汇总…"
                  : archived
                    ? "项目已归档，统计数据只读。"
                    : "未设置目标，设置后才显示完成率"
            }
            action={
              !archived && statsReady ? (
                <button type="button" className="novel-ov-goal-link" onClick={beginEdit}>
                  {targetWords ? "修改目标" : "设置目标"}
                </button>
              ) : undefined
            }
            testId="novel-stat-words"
          />
          <DataCard
            className="novel-ov-stat-card"
            label="卷数"
            loading={statsLoading}
            value={statValue(stats?.volumes, "卷")}
            description="按分卷结构统计"
            testId="novel-stat-volumes"
          />
          <DataCard
            className="novel-ov-stat-card"
            label="总章节"
            loading={statsLoading}
            value={statValue(stats?.chapters, "章")}
            description="含未分卷章节"
            testId="novel-stat-chapters"
          />
          <DataCard
            className="novel-ov-stat-card"
            label="人物档案"
            loading={statsLoading}
            value={statValue(stats?.characters, "人")}
            description="来自人物档案"
            testId="novel-stat-characters"
          />
          <DataCard
            className="novel-ov-stat-card"
            label="世界观条目"
            loading={statsLoading}
            value={statValue(stats?.worldviews, "条")}
            description="来自世界观设定"
            testId="novel-stat-worldviews"
          />
        </section>

        {editing && (
          <section className="novel-ov-goal-editor" aria-label="设置全书目标字数">
            <label className="novel-ov-goal-label">
              全书目标字数（单位：字）
              <input
                type="number"
                className="novel-input"
                value={targetInput}
                min={1}
                max={MAX_TARGET_WORDS}
                step={1000}
                autoFocus
                disabled={savingGoal}
                aria-label="全书目标字数"
                onChange={(event) => setTargetInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submitGoal();
                  }
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelEdit();
                  }
                }}
              />
            </label>
            <div className="novel-ov-goal-actions">
              <button
                type="button"
                className="ws-btn ws-btn-primary"
                disabled={savingGoal}
                onClick={submitGoal}
              >
                {savingGoal ? "保存中…" : "保存"}
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                disabled={savingGoal}
                onClick={() => {
                  cancelEdit();
                }}
              >
                取消
              </button>
              {targetWords !== null && (
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  disabled={savingGoal}
                  onClick={() => void saveGoal(0)}
                >
                  清除目标
                </button>
              )}
            </div>
            {goalError && (
              <p className="novel-ov-goal-error" role="alert">
                {goalError}
              </p>
            )}
          </section>
        )}

        {!blankProject && (
          <>

        {/* ── 继续创作 + 创作进度 ──────────────────────────────────── */}
        <div className="novel-ov-row novel-ov-row--top">
          <section className="novel-ov-card novel-ov-continue" aria-label="继续创作">
            <header className="novel-ov-card-head">
              <h3>
                <PenLine size={14} aria-hidden="true" /> 继续创作
              </h3>
            </header>
            <div className="novel-ov-continue-body">
              <span className="novel-ov-continue-icon" aria-hidden="true">
                <BookOpenText size={20} />
              </span>
              <div className="novel-ov-continue-main">
                {lastChapter ? (
                  <>
                    <span className="novel-ov-chip">最近保存</span>
                    <strong className="novel-ov-continue-title" title={lastChapter.title}>
                      {lastChapter.title}
                    </strong>
                    <span className="novel-ov-continue-volume">
                      {lastChapter.volumeTitle || "未分卷"}
                    </span>
                    <span className="novel-ov-continue-meta">
                      上次编辑：{formatActivityTime(lastChapter.updatedAt)}
                      <span className="novel-ov-sep" aria-hidden="true">|</span>
                      {formatCount(lastChapter.wordCount)} 字
                    </span>
                  </>
                ) : statsFailed ? (
                  <>
                    <strong className="novel-ov-continue-title">最近章节读取失败</strong>
                    <span className="novel-ov-continue-meta">
                      统计未返回，稍后重试即可恢复最近章节。
                    </span>
                    <button
                      type="button"
                      className="novel-ov-inline-link"
                      onClick={() => void load(projectRef.current)}
                    >
                      重试统计
                    </button>
                  </>
                ) : statsReady ? (
                  <>
                    <strong className="novel-ov-continue-title">还没有章节</strong>
                    <span className="novel-ov-continue-meta">从第一章开始，让这本书真正开始。</span>
                  </>
                ) : (
                  <>
                    <strong className="novel-ov-continue-title">正在读取最近章节…</strong>
                    <span className="novel-ov-continue-meta">统计返回后会显示上次保存的章节。</span>
                  </>
                )}
              </div>
              <button
                type="button"
                className="ws-btn ws-btn-primary novel-ov-continue-btn"
                onClick={() => {
                  if (lastChapter) onOpenManuscript(lastChapter.chapterId);
                  else onOpenManuscript();
                }}
              >
                <BookOpen size={13} aria-hidden="true" />
                {lastChapter ? (archived ? "查看正文" : "打开正文") : archived ? "查看正文" : "开始写作"}
                <ChevronRight size={12} aria-hidden="true" />
              </button>
            </div>
            {error && statsReady && (
              <p className="novel-ov-note novel-ov-note--warn">最近章节来自上次读取，统计刷新失败。</p>
            )}
          </section>

          <section className="novel-ov-card novel-ov-progress" aria-label="创作进度">
            <header className="novel-ov-card-head">
              <h3>
                <Target size={14} aria-hidden="true" /> 创作进度
              </h3>
              <button
                type="button"
                className="novel-ov-link"
                disabled={!onOpenModule}
                onClick={() => onOpenModule?.("manuscript")}
              >
                查看详细进度 <ChevronRight size={12} aria-hidden="true" />
              </button>
            </header>

            {statsFailed ? (
              <div className="novel-ov-local-error" role="alert">
                <span>创作进度读取失败：{error}</span>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void load(projectRef.current)}>
                  重试
                </button>
              </div>
            ) : statsReady ? (
              <>
                <div className="novel-ov-overall">
                  <div className="novel-ov-overall-head">
                    <span>
                      <BookOpenText size={12} aria-hidden="true" /> {overallLabel}
                    </span>
                    <strong>{formatPercent(overallPercent)}</strong>
                  </div>
                  {overallPercent !== null ? (
                    <div
                      className="novel-ov-bar novel-ov-bar--overall"
                      role="progressbar"
                      aria-label={rate !== null ? "全书目标完成率" : "章节完成度"}
                      aria-valuemin={0}
                      aria-valuemax={Math.max(100, overallPercent)}
                      aria-valuenow={Math.max(0, overallPercent)}
                      aria-valuetext={formatPercent(overallPercent)}
                    >
                      <span style={{ width: `${Math.min(100, Math.max(0, overallPercent))}%` }} />
                    </div>
                  ) : (
                    <p className="novel-ov-note">
                      {stats.chapters === 0
                        ? "还没有章节，章节完成度暂不可计算。"
                        : "章节列表与统计不一致或超过防御上限，暂不计算全量完成度。"}
                    </p>
                  )}
                </div>

                {volumeRows.length > 0 ? (
                  <ul className="novel-ov-volume-progress">
                    {volumeRows.map((volume) => (
                      <li key={volume.id} className="novel-ov-vp-row">
                        <span className="novel-ov-vp-icon" aria-hidden="true">
                          <Layers3 size={12} />
                        </span>
                        <span className="novel-ov-vp-title" title={volume.title}>
                          {volume.title}
                        </span>
                        {volume.completion !== null ? (
                          <span
                            className="novel-ov-bar novel-ov-bar--volume"
                            role="progressbar"
                            aria-label={`${volume.title}章节完成度`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.min(100, Math.max(0, volume.completion))}
                            aria-valuetext={formatPercent(volume.completion)}
                          >
                            <span
                              style={{
                                width: `${Math.min(100, Math.max(0, volume.completion))}%`,
                              }}
                            />
                          </span>
                        ) : (
                          <span
                            className="novel-ov-bar novel-ov-bar--volume"
                            data-empty="true"
                            role="img"
                            aria-label={`${volume.title}尚无章节或数据未完整读取`}
                          />
                        )}
                        <span
                          className="novel-ov-vp-percent"
                          title={
                            volume.chapters.length > 0
                              ? `${volume.written} / ${volume.chapters.length} 章有正文`
                              : "尚无章节"
                          }
                        >
                          {formatPercent(volume.completion)}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="novel-ov-note">
                    还没有分卷。可先在正文里新建卷，或从未分卷章节开始。
                  </p>
                )}

                {stats.chapters === 0 ? (
                  <p className="novel-ov-note">
                    这本书还没有章节：分卷、章节与字数都会在正文保存后自动累计。
                  </p>
                ) : weekly ? (
                  <div className="novel-ov-rhythm-inline">
                    <div className="novel-ov-rhythm-inline-head">
                      <span className="novel-ov-chip">近 7 天保存</span>
                      <strong>{formatCount(stats.recentWords)} 字</strong>
                      <span className="novel-ov-note">{stats.recentChapters} 章有保存</span>
                    </div>
                    <div
                      className="novel-ov-rhythm-spark"
                      role="img"
                      aria-label="近 7 天每天有保存记录的章节数"
                    >
                      {weekly.days.map((day, index) => (
                        <span
                          className="novel-ov-rhythm-spark-col"
                          key={day.date.toISOString()}
                          title={`周${day.label}：${day.chapters} 章有保存`}
                        >
                          <span
                            style={{ height: `${(day.chapters / weekly.max) * 100}%` }}
                            data-today={index === weekly.days.length - 1 ? "true" : "false"}
                          />
                        </span>
                      ))}
                    </div>
                    <p className="novel-ov-note">按章节保存日期汇总，不代表新增字数。</p>
                  </div>
                ) : (
                  <p className="novel-ov-note novel-ov-note--warn">
                    {chaptersTruncated
                      ? `章节列表超过 5000 条防御上限（统计共 ${formatCount(stats.chapters)} 章），完成度与近 7 天明细不按部分列表计算。`
                      : "章节明细读取失败，章节完成度与近 7 天明细暂不可用。"}
                  </p>
                )}
              </>
            ) : (
              <p className="novel-ov-note">正在读取创作进度…</p>
            )}
          </section>
        </div>

        {/* ── 卷章结构 + 最近编辑 ──────────────────────────────────── */}
        <div className="novel-ov-row novel-ov-row--bottom">
          <section className="novel-ov-card novel-ov-structure" aria-label="卷章结构">
            <header className="novel-ov-card-head">
              <h3>
                <ListTree size={14} aria-hidden="true" /> 卷章结构
              </h3>
              <button type="button" className="novel-ov-link" disabled={!onOpenModule} onClick={() => onOpenModule?.("manuscript")}>
                {archived ? "查看卷章" : "管理卷章"} <ChevronRight size={12} aria-hidden="true" />
              </button>
            </header>

            {chaptersState === "error" && chapters.length === 0 ? (
              <div className="novel-ov-local-error" role="alert">
                <span>章节明细读取失败：{chaptersError}</span>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void loadDetails(projectRef.current)}>
                  重试
                </button>
              </div>
            ) : detailLoading && chaptersState !== "ready" && chapters.length === 0 ? (
              <p className="novel-ov-note">
                <Loader2 size={11} className="ws-spin" /> 正在读取章节与分卷…
              </p>
            ) : detailLoading && volumeRows.length === 0 ? (
              <p className="novel-ov-note">
                <Loader2 size={11} className="ws-spin" /> 正在读取章节与分卷…
              </p>
            ) : volumeRows.length > 0 ? (
              <ul className="novel-ov-tree">
                {volumeRows.map((volume) => {
                  const expanded = expandedVolumes.has(volume.id);
                  const showAll = expandedChapterLists.has(volume.id);
                  const visibleChapters = showAll
                    ? volume.chapters
                    : volume.chapters.slice(0, CHAPTER_PREVIEW_LIMIT);
                  const hiddenCount = volume.chapters.length - visibleChapters.length;
                  return (
                    <li key={volume.id} className="novel-ov-tree-volume">
                      <button
                        type="button"
                        className="novel-ov-volume"
                        aria-expanded={expanded}
                        aria-controls={`novel-ov-chapters-${volume.id}`}
                        onClick={() => toggleVolume(volume.id)}
                      >
                        <ChevronDown
                          size={14}
                          className="novel-ov-chevron"
                          data-open={expanded ? "true" : "false"}
                          aria-hidden="true"
                        />
                        <strong title={volume.title}>{volume.title}</strong>
                        <span className="novel-ov-volume-meta">
                          {volume.chapters.length} 章 · {formatCount(volume.words)} 字
                        </span>
                      </button>
                      {expanded && (
                        <div className="novel-ov-chapters" id={`novel-ov-chapters-${volume.id}`}>
                          {volume.chapters.length === 0 ? (
                            <p className="novel-ov-note">
                              {chaptersState === "ready"
                                ? "该卷还没有章节。"
                                : "章节明细尚未读取，不能判断该卷是否为空。"}
                              {chaptersState === "ready" ? (
                                <button
                                  type="button"
                                  className="novel-ov-inline-link"
                                  disabled={!onOpenModule}
                                  onClick={() => onOpenModule?.("manuscript")}
                                >
                                  去新建章节
                                </button>
                              ) : null}
                            </p>
                          ) : (
                            <ul className="novel-ov-chapter-list">
                              {visibleChapters.map((chapter) => {
                                const current = lastChapter?.chapterId === chapter.id;
                                return (
                                  <li key={chapter.id}>
                                    <button
                                      type="button"
                                      className="novel-ov-chapter"
                                      data-current={current ? "true" : "false"}
                                      onClick={() => onOpenManuscript(chapter.id)}
                                    >
                                      <span className="novel-ov-chapter-dot" aria-hidden="true" />
                                      <span className="novel-ov-chapter-title" title={chapter.title}>
                                        {chapter.title}
                                      </span>
                                      <span
                                        className="novel-ov-chapter-words"
                                        data-empty={chapter.wordCount > 0 ? "false" : "true"}
                                      >
                                        {chapter.wordCount > 0
                                          ? `${formatCount(chapter.wordCount)} 字`
                                          : "未写"}
                                      </span>
                                    </button>
                                  </li>
                                );
                              })}
                            </ul>
                          )}
                          {hiddenCount > 0 && (
                            <button
                              type="button"
                              className="novel-ov-more"
                              aria-label={`展开其余 ${hiddenCount} 章`}
                              onClick={() => expandChapterList(volume.id)}
                            >
                              <ChevronDown size={12} aria-hidden="true" /> 展开其余 {hiddenCount} 章
                            </button>
                          )}
                          {showAll && volume.chapters.length > CHAPTER_PREVIEW_LIMIT && (
                            <button
                              type="button"
                              className="novel-ov-more"
                              aria-label="收起章节列表"
                              onClick={() => collapseChapterList(volume.id)}
                            >
                              <ChevronUp size={12} aria-hidden="true" /> 收起章节
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            ) : chaptersState === "ready" && volumesState === "ready" && !volumesMismatch ? (
              <EmptyState
                size="sm"
                framed
                title="还没有卷章"
                hint="先建卷，或直接在正文里写第一章。"
                action={
                  <button type="button" className="ws-btn" disabled={!onOpenModule} onClick={() => onOpenModule?.("manuscript")}>
                    <Plus size={12} aria-hidden="true" /> {archived ? "查看正文" : "去正文新建"}
                  </button>
                }
              />
            ) : (
              <div className="novel-ov-local-error" role="alert">
                <span>
                  {volumesError
                    ? `分卷明细读取失败：${volumesError}`
                    : volumesMismatch
                      ? `统计有 ${formatCount(stats?.volumes ?? 0)} 卷，当前分卷列表为 ${formatCount(volumes.length)} 卷；数量不一致时不判断为空。`
                      : "章节与分卷明细尚未成功读取，不能判断是否为空。"}
                </span>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void loadDetails(projectRef.current)}>
                  重试
                </button>
              </div>
            )}

            {chaptersMismatch && !chaptersTruncated && (
              <p className="novel-ov-note novel-ov-note--warn" data-testid="novel-chapters-mismatch">
                统计共 {formatCount(stats?.chapters ?? 0)} 章，当前章节列表为{" "}
                {formatCount(chapters.length)} 章；列表可能为分页结果，完成度按不可计算处理。
              </p>
            )}

            {chaptersTruncated && (
              <p className="novel-ov-note novel-ov-note--warn" data-testid="novel-chapters-truncated">
                章节列表已截断在 5000 条防御上限；当前仅展示已返回范围，不用于全量完成度计算。
              </p>
            )}

            {detailError && (volumeRows.length > 0 || chapters.length > 0) && (
              <p className="novel-ov-note novel-ov-note--warn">
                {chaptersError && volumesError
                  ? "章节与分卷明细读取失败"
                  : chaptersError
                    ? "章节明细读取失败"
                    : "分卷明细读取失败"}
                {volumesError && !volumes.length
                  ? "，章节仍可查看，但分卷结构可能不完整。"
                  : "，以下保留上次成功读取的数据。"}
                <button
                  type="button"
                  className="novel-ov-inline-link"
                  onClick={() => void loadDetails(projectRef.current)}
                >
                  重试
                </button>
              </p>
            )}
          </section>

          <section className="novel-ov-card novel-ov-activity" aria-label="最近编辑">
            <header className="novel-ov-card-head">
              <h3>
                <Clock3 size={14} aria-hidden="true" /> 最近编辑
              </h3>
              <div className="novel-ov-head-actions">
                {canExpandActivity && (
                  <button
                    type="button"
                    className="novel-ov-link"
                    onClick={() => setShowAllActivity((value) => !value)}
                  >
                    {showAllActivity ? "收起" : "展开更多"}{" "}
                    {showAllActivity ? (
                      <ChevronUp size={12} aria-hidden="true" />
                    ) : (
                      <ChevronDown size={12} aria-hidden="true" />
                    )}
                  </button>
                )}
                <button
                  type="button"
                  className="novel-ov-icon-btn"
                  aria-label="刷新小说统计"
                  data-tip="刷新统计、卷章与最近编辑"
                  disabled={isRefreshing}
                  onClick={refreshAll}
                >
                  {isRefreshing ? <Loader2 size={12} className="ws-spin" /> : <RefreshCw size={12} />}
                </button>
              </div>
            </header>

            {visibleActivity.length > 0 ? (
              <ul className="novel-ov-activity-list">
                {visibleActivity.map((row) => {
                  const moduleLabel =
                    row.kind === "character"
                      ? "人物档案"
                      : row.kind === "worldview"
                        ? "世界观资料"
                        : "时间线";
                  return (
                    <li key={row.key}>
                      <button
                        type="button"
                        className="novel-ov-activity-row"
                        data-kind={row.kind}
                        data-current={
                          row.chapterId && row.chapterId === lastChapter?.chapterId ? "true" : "false"
                        }
                        disabled={row.kind !== "chapter" && !onOpenModule}
                        title={
                          row.kind === "chapter"
                            ? `打开章节「${row.title}」`
                            : `打开${moduleLabel}（仅切换模块，不定位具体条目）`
                        }
                        aria-label={
                          row.kind === "chapter"
                            ? `打开章节：${row.title}`
                            : `打开${moduleLabel}，不定位具体条目`
                        }
                        onClick={() => {
                          if (row.kind === "chapter" && row.chapterId) onOpenManuscript(row.chapterId);
                          else if (row.kind === "character") onOpenModule?.("characters");
                          else if (row.kind === "worldview") onOpenModule?.("worldview");
                          else onOpenModule?.("timeline");
                        }}
                      >
                        <span className="novel-ov-activity-icon" data-kind={row.kind} aria-hidden="true">
                          <ActivityIcon kind={row.kind} />
                        </span>
                        <span className="novel-ov-activity-main">
                          <strong title={row.title}>{row.title}</strong>
                          <span className="novel-ov-activity-meta">
                            <span>{formatActivityTime(row.iso)}</span>
                            <span className="novel-ov-sep" aria-hidden="true">·</span>
                            <span>{row.meta}</span>
                          </span>
                        </span>
                        <span className="novel-ov-activity-right">{row.right}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : activitySourceLoading ? (
              <p className="novel-ov-note">
                <Loader2 size={11} className="ws-spin" /> 正在读取最近编辑…
              </p>
            ) : activityFailureSources.length > 0 ||
              recentChaptersState === "error" ||
              statsFailed ? (
              <div className="novel-ov-local-error" role="alert">
                <span>
                  最近编辑读取失败：
                  {[
                    ...(statsFailed ? ["章节统计"] : []),
                    ...(recentChaptersState === "error" ? ["最近章节"] : []),
                    ...activityFailureSources,
                  ].join("、")}
                  {recentChaptersState === "error" && recentChaptersError
                    ? `（${recentChaptersError}）`
                    : ""}
                  。请重试。
                </span>
                <button type="button" className="ws-btn ws-btn-quiet" onClick={refreshAll}>
                  重试
                </button>
              </div>
            ) : (
              <p className="novel-ov-note">
                还没有资料变更。写完第一章后，章节、人物、设定与时间线更新都会出现在这里。
              </p>
            )}

            {visibleActivity.length > 0 &&
              (activityFailureSources.length > 0 ||
                recentChaptersState === "error" ||
                statsFailed) && (
                <p className="novel-ov-note novel-ov-note--warn">
                  部分来源未读取
                  {recentChaptersState === "error" ? "（最近章节）" : ""}
                  {activityFailureSources.length > 0
                    ? `（${activityFailureSources.join("、")}）`
                    : ""}
                  ，以上为已成功读取的数据。
                  <button type="button" className="novel-ov-inline-link" onClick={refreshAll}>
                    重试
                  </button>
                </p>
              )}
          </section>
        </div>
          </>
        )}
      </div>

      {/* ── 右栏：辅助定位；全新项目时只保留项目简介与快捷操作 ──────── */}
      <aside className="novel-ov-aside" aria-label="创作焦点与项目信息">
        {!blankProject && (
          <section className="novel-ov-card novel-ov-focus novel-ov-focus--primary" aria-label="下一步重点">
            <header className="novel-ov-card-head">
            <h3>
              <Target size={14} aria-hidden="true" /> 下一步重点
            </h3>
            <button type="button" className="novel-ov-link" disabled={!onOpenModule} onClick={() => onOpenModule?.("items")}>
              {archived ? "查看事项" : "管理事项"} <ChevronRight size={12} aria-hidden="true" />
            </button>
          </header>

          {focusItems.length > 0 ? (
            <>
              <ul className="novel-ov-focus-list">
                {focusItems.map((item) => {
                  const done = item.status === "done";
                  return (
                    <li key={item.id}>
                      <button
                        type="button"
                        className="novel-ov-focus-row"
                        data-state={done ? "done" : item.status}
                        aria-label={`${archived ? "查看" : "打开"}写作事项：${item.title}`}
                        data-tip={
                          !onOpenModule
                            ? "当前入口不可用"
                            : archived
                              ? "项目已归档，仅查看写作事项"
                              : undefined
                        }
                        disabled={!onOpenModule}
                        onClick={() => onOpenModule?.("items")}
                      >
                        <span className="novel-ov-focus-mark" data-state={done ? "done" : item.status} aria-hidden="true">
                          {done ? <Check size={11} /> : <Circle size={11} />}
                        </span>
                        <span className="novel-ov-focus-title" title={item.title}>
                          {item.title}
                        </span>
                        {item.stage ? <span className="novel-ov-focus-stage">{item.stage}</span> : null}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {statsFailed && (
                <div className="novel-ov-local-error" role="alert">
                  <span>全书统计读取失败，以下事项仍可查看：{error}</span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    onClick={() => void load(projectRef.current)}
                  >
                    重试统计
                  </button>
                </div>
              )}
              {itemsStatus !== "ready" && (
                <p className="novel-ov-note novel-ov-note--warn">
                  {itemsStatus === "error"
                    ? "写作事项读取失败，以下保留上次成功读取的事项。"
                    : "写作事项正在刷新，以下为上次成功读取的事项。"}
                  {onReloadItems && (
                    <button type="button" className="novel-ov-inline-link" onClick={onReloadItems}>
                      重试
                    </button>
                  )}
                </p>
              )}
              {itemsStatus === "ready" && focusSuggestions.length > 0 && (
                <p className="novel-ov-note">
                  事项之外，概览还发现 {focusSuggestions.length} 条可推进的创作动作。
                </p>
              )}
            </>
          ) : itemsStatus === "error" ? (
            <div className="novel-ov-local-error" role="alert">
              <span>
                写作事项读取失败：{itemsError ?? "未知错误"}。
                {focusSuggestions.length > 0
                  ? "以下先按已读取的书稿数据给出建议。"
                  : "重试后会恢复事项与建议。"}
              </span>
              {onReloadItems && (
                <button type="button" className="ws-btn ws-btn-quiet" onClick={onReloadItems}>
                  重试
                </button>
              )}
            </div>
          ) : itemsStatus !== "ready" ? (
            <p className="novel-ov-note">
              <Loader2 size={11} className="ws-spin" /> 正在读取写作事项…
            </p>
          ) : statsFailed ? (
            <div className="novel-ov-local-error" role="alert">
              <span>全书统计读取失败，暂时无法生成下一步建议：{error}</span>
              <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void load(projectRef.current)}>
                重试
              </button>
            </div>
          ) : !statsReady ? (
            <p className="novel-ov-note">
              <Loader2 size={11} className="ws-spin" /> 正在汇总全书数据…
            </p>
          ) : focusSuggestions.length > 0 ? (
            <ul className="novel-ov-focus-list">
              {focusSuggestions.map((suggestion) => (
                <li key={suggestion.id}>
                  <button
                    type="button"
                    className="novel-ov-focus-row"
                    data-state="suggested"
                    data-tip={suggestion.tip}
                    disabled={suggestion.disabled}
                    onClick={suggestion.run}
                  >
                    <span className="novel-ov-focus-mark" data-state="suggested" aria-hidden="true">
                      <Circle size={11} />
                    </span>
                    <span className="novel-ov-focus-title" title={suggestion.label}>
                      {suggestion.label}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="novel-ov-note">
              {archived
                ? "项目已归档，当前没有更多可查看的概览入口。"
                : "暂无待办：结构、目标与设定都已就绪，继续保持写作节奏。"}
            </p>
          )}
        </section>
        )}

        <section className="novel-ov-card novel-ov-about" aria-label="项目简介">
          <header className="novel-ov-card-head">
            <h3>
              <Info size={14} aria-hidden="true" /> 项目简介
            </h3>
            <button
              type="button"
              className="novel-ov-link"
              disabled={!onOpenModule}
              onClick={() => onOpenModule?.("storyPlanning")}
            >
              {archived ? "查看" : "编辑"} <ChevronRight size={12} aria-hidden="true" />
            </button>
          </header>
          <dl className="novel-ov-facts">
            <div>
              <dt>题材类型</dt>
              <dd title={briefGenres.join(" / ")}>
                {briefFailed ? "读取失败" : briefGenres.length > 0 ? briefGenres.join(" / ") : "未标注"}
              </dd>
            </div>
            <div>
              <dt>目标字数</dt>
              <dd>{targetWords ? `${formatCount(targetWords)} 字` : "未设置"}</dd>
            </div>
            <div>
              <dt>叙事视角</dt>
              <dd title={brief?.povStrategy || ""}>
                {briefFailed ? "读取失败" : brief?.povStrategy?.trim() || "未填写"}
              </dd>
            </div>
            <div>
              <dt>创作阶段</dt>
              <dd title={stageLabel}>{stageLabel}</dd>
            </div>
            <div>
              <dt>预计完成</dt>
              <dd>
                {briefFailed
                  ? "读取失败"
                  : brief?.plannedDeadline
                    ? formatLocalizedDate(brief.plannedDeadline)
                    : "未设置"}
              </dd>
            </div>
          </dl>
        </section>

        <section className="novel-ov-card novel-ov-quick" aria-label="快速操作">
          <header className="novel-ov-card-head">
            <h3>
              <Zap size={14} aria-hidden="true" /> 快速操作
            </h3>
          </header>
          <div className="novel-ov-quick-grid">
            {/* 目标页的创建入口由各页面自己持有：概览只负责「前往」，不假装已进入创建态。 */}
            <button
              type="button"
              className="novel-ov-quick-btn"
              disabled={!onOpenModule}
              data-tip={
                !onOpenModule
                  ? "当前入口不可用"
                  : archived
                    ? "项目已归档，仅查看正文"
                    : "前往正文创作，在左侧章节列表新建章节"
              }
              onClick={() => onOpenModule?.("manuscript")}
            >
             {archived ? <BookOpen size={13} aria-hidden="true" /> : <Plus size={13} aria-hidden="true" />}
              {archived ? "查看正文" : "前往正文创作"}
            </button>
            <button
              type="button"
              className="novel-ov-quick-btn"
              disabled={!onOpenModule}
              data-tip={
                !onOpenModule
                  ? "当前入口不可用"
                  : archived
                    ? "项目已归档，仅查看人物档案"
                    : "前往人物档案，在页面内新建人物"
              }
              onClick={() => onOpenModule?.("characters")}
            >
              <Users size={13} aria-hidden="true" /> {archived ? "查看人物档案" : "前往人物档案"}
            </button>
            <button
              type="button"
              className="novel-ov-quick-btn"
              disabled={!onOpenModule}
              data-tip={
                !onOpenModule
                  ? "当前入口不可用"
                  : archived
                    ? "项目已归档，仅查看世界观资料"
                    : "前往世界观设定，在页面内新建条目"
              }
              onClick={() => onOpenModule?.("worldview")}
            >
              <Globe2 size={13} aria-hidden="true" /> {archived ? "查看世界观资料" : "前往世界观设定"}
            </button>
            <button
              type="button"
              className="novel-ov-quick-btn"
              disabled={!onOpenModule}
              data-tip={
                !onOpenModule
                  ? "当前入口不可用"
                  : archived
                    ? "项目已归档，仅查看时间线"
                    : "前往时间线，在页面内新建事件"
              }
              onClick={() => onOpenModule?.("timeline")}
            >
              <CalendarDays size={13} aria-hidden="true" /> {archived ? "查看时间线" : "前往时间线"}
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
