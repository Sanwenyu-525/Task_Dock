//! 小说 Phase 2「场景规划」模块：章节内场景列表 + 计划字段 + 关联。
//!
//! 场景是计划单位，不是正文存储单位：正文仍只写 `novel_chapters.content`，
//! 场景摘要不会复制正文，也不保存字符 offset。章节允许零场景直接写作。
//!
//! 视觉口径（2026-11-27 原型校准）：三栏骨架 = 左栏章节/场景树、中栏场景详情、
//! 右栏关联与状态栏。原型中场景类型标签、镜头数、时长、情绪曲线、重要程度星级、
//! 章节结构进度条、完成度百分比、主题/重点描写等本地无字段，统一标「暂未提供」，
//! 不编造数字、不放假色块与进度条。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  ChevronRight,
  FileText,
  Image as ImageIcon,
  Link2,
  PenLine,
  Plus,
  Search,
  Target,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  SearchField,
  Select,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelCharacterList,
  novelSceneDelete,
  novelSceneLinksSet,
  novelScenePlanningSnapshot,
  novelSceneReorder,
  novelSceneSave,
  novelStoryPlanningSnapshot,
  novelTimelineSnapshot,
  novelVolumeList,
  novelWorldviewList,
} from "./ipc";
import {
  WORLDVIEW_KIND_LABELS,
  type NovelChapterSummary,
  type NovelCharacter,
  type NovelWorldviewEntry,
  type WorldviewKind,
} from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type {
  NovelSceneLink,
  NovelScenePlan,
  NovelTimelineEvent,
  SceneLinkDraft,
  ScenePlanDraft,
  SceneStatus,
  TimelineFieldErrors,
} from "./timelineScene";
import {
  SCENE_LINK_ENTITY_LABELS,
  SCENE_STATUSES,
  SCENE_STATUS_LABELS,
  emptySceneDraft,
  sceneChapterScenes,
  sceneDraftFrom,
  validateSceneDraft,
} from "./timelineScene";
import { Field, FormSection, LoadError, errorText } from "./shared";
import { useModuleGuard } from "../../../lib/moduleGuard";
import "./sceneBoard.css";

const SCENE_STATUS_OPTIONS: SelectOption<SceneStatus>[] = SCENE_STATUSES.map((status) => ({
  value: status,
  label: SCENE_STATUS_LABELS[status],
}));

interface SceneVolume {
  id: string;
  projectId: string;
  title: string;
  sortOrder: number;
}

function ArchivedSceneBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，场景规划只读；恢复为进行中后才能新增、编辑、排序或删除。
    </div>
  );
}

type SceneData = {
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

const SCENE_AUX_GROUP_LABELS: Record<SceneAuxGroup, string> = {
  chapters: "章节",
  characters: "人物",
  worldviews: "世界观",
  storyPlanning: "剧情线 / 大纲",
  timeline: "时间线",
  volumes: "分卷",
};

const SCENE_AUX_GROUPS: readonly SceneAuxGroup[] = [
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
function useSceneData(projectId: string) {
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
  async function loadCore(targetProject: string, showSpinner: boolean) {
    const seq = ++coreSeqRef.current;
    if (showSpinner) setCoreLoading(true);
    setCoreError(null);
    try {
      const sceneResult = await novelScenePlanningSnapshot(targetProject);
      if (!mountedRef.current || seq !== coreSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setData((prev) => ({ ...prev, scenes: sceneResult.scenes, links: sceneResult.links }));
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
    return loadCore(projectId, !coreLoadedRef.current);
  }

  /** 辅助数据：六组 allSettled 逐组结算；成功组覆写，失败组保留旧数据并记录错误。 */
  async function loadAux(targetProject: string) {
    const seq = ++auxSeqRef.current;
    setAuxLoading(true);
    const results = await Promise.allSettled([
      novelChapterList(targetProject),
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

    if (chapterResult.status === "fulfilled") {
      setData((prev) => ({ ...prev, chapters: chapterResult.value.chapters }));
    } else {
      nextErrors.chapters = errorText(chapterResult.reason);
    }

    if (characterResult.status === "fulfilled") {
      setData((prev) => ({ ...prev, characters: characterResult.value.characters }));
      setCharacterTotal(
        typeof characterResult.value.total === "number" ? characterResult.value.total : null,
      );
      setCharacterTruncated(Boolean(characterResult.value.truncated));
    } else {
      nextErrors.characters = errorText(characterResult.reason);
    }

    if (worldviewResult.status === "fulfilled") {
      setData((prev) => ({ ...prev, worldviews: worldviewResult.value.entries }));
      setWorldviewTotal(
        typeof worldviewResult.value.total === "number" ? worldviewResult.value.total : null,
      );
      setWorldviewTruncated(Boolean(worldviewResult.value.truncated));
    } else {
      nextErrors.worldviews = errorText(worldviewResult.reason);
    }

    if (planning.status === "fulfilled") {
      setData((prev) => ({
        ...prev,
        plotlines: planning.value.plotlines,
        nodes: planning.value.nodes,
      }));
    } else {
      nextErrors.storyPlanning = errorText(planning.reason);
    }

    if (timeline.status === "fulfilled") {
      setData((prev) => ({ ...prev, events: timeline.value.events }));
    } else {
      nextErrors.timeline = errorText(timeline.reason);
    }

    if (volumeResult.status === "fulfilled") {
      setData((prev) => ({ ...prev, volumes: volumeResult.value.volumes }));
    } else {
      nextErrors.volumes = errorText(volumeResult.reason);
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
    void loadCore(projectId, true);
    void loadAux(projectId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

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

/** 场景状态徽章语气：已写/已修订=成功，已删除=错误，其余=中性。 */
function statusTone(status: SceneStatus): "success" | "error" | "neutral" {
  if (status === "cut") return "error";
  if (status === "written" || status === "revised") return "success";
  return "neutral";
}

/** 只读时间格式化；空值 / 非法日期一律「暂未提供」，不伪造时间。 */
function formatSceneTime(iso: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const PLACEHOLDER = "暂未提供";

function Placeholder() {
  return <span className="novel-scb-placeholder">{PLACEHOLDER}</span>;
}

/* ── 服务端候选搜索（人物 / 世界观）───────────────────────────────────
 * 首屏快照只作为「已选对象名回显」的解析缓存，不再被当作全量候选；候选本身
 * 走服务端关键词搜索，单页 50 条，禁止一次性拉全表。快速输入时按输入代次
 * 丢弃过期响应：晚到的旧结果不得覆盖新结果。
 */

const CANDIDATE_LIMIT = 50;
const SEARCH_DEBOUNCE_MS = 300;

type CandidateSource = "character" | "worldview";

interface CandidateRow {
  id: string;
  name: string;
  kind: WorldviewKind | null;
  hint: string;
}

interface CandidateSearchState {
  status: "idle" | "loading" | "ready" | "error";
  rows: CandidateRow[];
  total: number | null;
  truncated: boolean;
  error: string | null;
}

const IDLE_CANDIDATE: CandidateSearchState = {
  status: "idle",
  rows: [],
  total: null,
  truncated: false,
  error: null,
};

function useCandidateSearch(
  projectId: string,
  source: CandidateSource,
  kind: WorldviewKind | null,
  query: string,
  enabled: boolean,
  retryToken: number,
): CandidateSearchState {
  const [state, setState] = useState<CandidateSearchState>(IDLE_CANDIDATE);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    const keyword = query.trim();
    if (!enabled || !keyword) {
      seqRef.current += 1;
      setState(IDLE_CANDIDATE);
      return;
    }
    const token = ++seqRef.current;
    setState((prev) => ({ ...prev, status: "loading", error: null }));
    const timer = setTimeout(() => {
      void (async () => {
        try {
          let rows: CandidateRow[];
          let total: number | null;
          let truncated: boolean;
          if (source === "character") {
            const result = await novelCharacterList(projectId, keyword, { limit: CANDIDATE_LIMIT });
            const chars = result.characters ?? [];
            rows = chars.map((character) => ({
              id: character.id,
              name: character.name,
              kind: null,
              hint: character.tags.join(" · "),
            }));
            total = typeof result.total === "number" ? result.total : null;
            truncated = chars.length > CANDIDATE_LIMIT || result.truncated;
          } else {
            const result = await novelWorldviewList(projectId, kind, keyword, {
              limit: CANDIDATE_LIMIT,
              includeKindCounts: false,
            });
            const entries = result.entries ?? [];
            rows = entries.map((entry) => ({
              id: entry.id,
              name: entry.name,
              kind: entry.kind,
              hint: entry.tags.join(" · "),
            }));
            total =
              typeof result.filteredTotal === "number"
                ? result.filteredTotal
                : typeof result.total === "number"
                  ? result.total
                  : null;
            truncated = entries.length > CANDIDATE_LIMIT || result.truncated;
          }
          if (!mountedRef.current || token !== seqRef.current) return;
          setState({ status: "ready", rows, total, truncated, error: null });
        } catch (err) {
          if (!mountedRef.current || token !== seqRef.current) return;
          setState({ status: "error", rows: [], total: null, truncated: false, error: errorText(err) });
        }
      })();
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [projectId, source, kind, query, enabled, retryToken]);

  return state;
}

/** 截断 / 计数口径：total 缺失时不显示 0、也不假装全量。 */
function candidateCountHint(state: CandidateSearchState): string | null {
  if (state.status !== "ready") return null;
  if (state.total == null) {
    return state.truncated ? "结果较多，请继续输入关键词。" : null;
  }
  const base = `已加载 ${state.rows.length} / 共 ${state.total}`;
  return state.truncated ? `${base}；仅显示前 ${CANDIDATE_LIMIT} 条，请继续输入关键词。` : base;
}

function candidateRowLabel(row: CandidateRow): string {
  return row.kind ? `${row.name}（${WORLDVIEW_KIND_LABELS[row.kind]}）` : row.name;
}

/** 已选对象回显：即使不在当前搜索结果里，名称也保留，不因候选被过滤而静默清空。 */
function SelectedCandidateChips({
  selected,
  disabled,
  emptyHint,
  onRemove,
}: {
  selected: Array<{ id: string; name: string }>;
  disabled: boolean;
  emptyHint: string;
  onRemove: (id: string) => void;
}) {
  if (selected.length === 0) {
    return <p className="novel-muted">{emptyHint}</p>;
  }
  return (
    <div className="novel-cand-chips">
      {selected.map((item) => (
        <span key={item.id} className="novel-cand-chip">
          <span className="novel-cand-chip-name">{item.name}</span>
          <button
            type="button"
            className="novel-icon-btn"
            aria-label={`移除「${item.name}」`}
            data-tip="移除"
            disabled={disabled}
            onClick={() => onRemove(item.id)}
          >
            <Trash2 size={11} />
          </button>
        </span>
      ))}
    </div>
  );
}

/** 多选候选选择器：已选以标签回显，新增走服务端关键词搜索。 */
function CandidateMultiPicker({
  projectId,
  source,
  kind,
  disabled,
  selected,
  onToggle,
  searchPlaceholder,
  searchAriaLabel,
  emptyHint,
}: {
  projectId: string;
  source: CandidateSource;
  kind: WorldviewKind | null;
  disabled: boolean;
  selected: Array<{ id: string; name: string }>;
  onToggle: (row: CandidateRow) => void;
  searchPlaceholder: string;
  searchAriaLabel: string;
  emptyHint: string;
}) {
  const [query, setQuery] = useState("");
  const [retryToken, setRetryToken] = useState(0);
  const state = useCandidateSearch(projectId, source, kind, query, !disabled, retryToken);
  const selectedIds = useMemo(() => new Set(selected.map((item) => item.id)), [selected]);

  function removeById(id: string) {
    const known = selected.find((item) => item.id === id);
    onToggle({ id, name: known?.name ?? "", kind, hint: "" });
  }

  return (
    <div className="novel-cand-picker">
      <SelectedCandidateChips selected={selected} disabled={disabled} emptyHint={emptyHint} onRemove={removeById} />
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder={searchPlaceholder}
        ariaLabel={searchAriaLabel}
        disabled={disabled}
      />
      {state.status === "loading" && <p className="novel-muted">正在搜索…</p>}
      {state.status === "error" && (
        <LoadError message={`搜索失败：${state.error ?? "未知错误"}`} onRetry={() => setRetryToken((token) => token + 1)} />
      )}
      {state.status === "ready" && state.rows.length === 0 && (
        <p className="novel-muted">没有匹配条目；可继续输入关键词。</p>
      )}
      {state.status === "ready" && state.rows.length > 0 && (
        <div className="novel-check-grid">
          {state.rows.map((row) => (
            <label key={`${source}:${row.id}`} className="novel-check-row">
              <input
                type="checkbox"
                checked={selectedIds.has(row.id)}
                disabled={disabled}
                onChange={() => onToggle(row)}
              />
              <span>{candidateRowLabel(row)}</span>
            </label>
          ))}
        </div>
      )}
      {candidateCountHint(state) && <p className="novel-scb-field-hint">{candidateCountHint(state)}</p>}
    </div>
  );
}

/** 单选候选选择器：当前已选回显名称，其余走服务端关键词搜索。 */
function CandidateSinglePicker({
  projectId,
  source,
  kind,
  disabled,
  selectedId,
  selectedName,
  onPick,
  onClear,
  searchPlaceholder,
  searchAriaLabel,
}: {
  projectId: string;
  source: CandidateSource;
  kind: WorldviewKind | null;
  disabled: boolean;
  selectedId: string | null;
  selectedName: string | null;
  onPick: (row: CandidateRow) => void;
  onClear: () => void;
  searchPlaceholder: string;
  searchAriaLabel: string;
}) {
  const [query, setQuery] = useState("");
  const [retryToken, setRetryToken] = useState(0);
  const [pickedName, setPickedName] = useState<string | null>(null);
  const state = useCandidateSearch(projectId, source, kind, query, !disabled, retryToken);
  const selectedLabel = selectedId ? (selectedName ?? pickedName ?? "已选对象") : null;

  return (
    <div className="novel-cand-picker">
      {selectedId && selectedLabel && (
        <SelectedCandidateChips
          selected={[{ id: selectedId, name: selectedLabel }]}
          disabled={disabled}
          emptyHint=""
          onRemove={() => {
            setPickedName(null);
            onClear();
          }}
        />
      )}
      <SearchField
        value={query}
        onChange={setQuery}
        placeholder={searchPlaceholder}
        ariaLabel={searchAriaLabel}
        disabled={disabled}
      />
      {state.status === "loading" && <p className="novel-muted">正在搜索…</p>}
      {state.status === "error" && (
        <LoadError message={`搜索失败：${state.error ?? "未知错误"}`} onRetry={() => setRetryToken((token) => token + 1)} />
      )}
      {state.status === "ready" && state.rows.length === 0 && (
        <p className="novel-muted">没有匹配条目；可继续输入关键词。</p>
      )}
      {state.status === "ready" && state.rows.length > 0 && (
        <div className="novel-check-grid">
          {state.rows.map((row) => (
            <label key={`${source}:${row.id}`} className="novel-check-row">
              <input
                type="radio"
                name={`${source}-${kind ?? "all"}`}
                checked={row.id === selectedId}
                disabled={disabled}
                onChange={() => {
                  setPickedName(candidateRowLabel(row));
                  onPick(row);
                }}
              />
              <span>{candidateRowLabel(row)}</span>
            </label>
          ))}
        </div>
      )}
      {candidateCountHint(state) && <p className="novel-scb-field-hint">{candidateCountHint(state)}</p>}
    </div>
  );
}

/* ── 中栏：基础信息字段 ────────────────────────────────────────────── */

/** 辅助分组是否仍可用于当前选择器：有旧数据或本次请求成功都算可用。 */
interface SceneAuxAvailability {
  characters: boolean;
  locations: boolean;
  plotlines: boolean;
  nodes: boolean;
  events: boolean;
}

function SceneFields({
  projectId,
  draft,
  setDraft,
  errors,
  archived,
  saving,
  chapter,
  characters,
  locations,
  availability,
}: {
  projectId: string;
  draft: ScenePlanDraft;
  setDraft: (draft: ScenePlanDraft) => void;
  errors: TimelineFieldErrors;
  archived: boolean;
  saving: boolean;
  chapter: NovelChapterSummary | null;
  characters: NovelCharacter[];
  locations: NovelWorldviewEntry[];
  availability: Pick<SceneAuxAvailability, "characters" | "locations">;
}) {
  const selectedPovName = draft.povCharacterId
    ? characters.find((item) => item.id === draft.povCharacterId)?.name ?? null
    : null;
  const selectedLocationName = draft.locationId
    ? locations.find((entry) => entry.id === draft.locationId)?.name ?? null
    : null;
  const emotion = [draft.emotionalStart.trim(), draft.emotionalEnd.trim()]
    .filter(Boolean)
    .join(" → ");

  return (
    <div className="novel-scb-body-grid">
      <section className="novel-scb-card" aria-label="基础信息">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <PenLine size={14} /> 基础信息
          </h3>
        </header>
        <div className="novel-scb-fields">
          <div className="novel-scb-field">
            <span className="novel-scb-field-label is-required">场景名称</span>
            <div className="novel-scb-field-control">
              <input
                id="scene-title"
                aria-label="场景标题"
                className="novel-input"
                value={draft.title}
                disabled={archived || saving}
                aria-invalid={Boolean(errors.title)}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
              {errors.title && <span className="novel-scb-field-error">{errors.title}</span>}
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">所属章节</span>
            <p className="novel-scb-field-value">{chapter?.title ?? "未选择"}</p>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">场景类型</span>
            <div className="novel-scb-field-control">
              <Placeholder />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">视角角色</span>
            <div className="novel-scb-field-control">
              {availability.characters ? (
                <CandidateSinglePicker
                  projectId={projectId}
                  source="character"
                  kind={null}
                  disabled={archived || saving}
                  selectedId={draft.povCharacterId}
                  selectedName={selectedPovName}
                  onPick={(row) => setDraft({ ...draft, povCharacterId: row.id })}
                  onClear={() => setDraft({ ...draft, povCharacterId: null })}
                  searchPlaceholder="搜索 POV 人物…"
                  searchAriaLabel="搜索场景 POV 人物"
                />
              ) : (
                <WorkspaceState
                  kind="unavailable"
                  density="inline"
                  title="人物选择暂不可用"
                  hint="人物数据读取失败，其他字段仍可保存；重试后恢复。"
                />
              )}
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">场景地点</span>
            <div className="novel-scb-field-control">
              {availability.locations ? (
                <CandidateSinglePicker
                  projectId={projectId}
                  source="worldview"
                  kind="location"
                  disabled={archived || saving}
                  selectedId={draft.locationId}
                  selectedName={selectedLocationName}
                  onPick={(row) => setDraft({ ...draft, locationId: row.id })}
                  onClear={() => setDraft({ ...draft, locationId: null })}
                  searchPlaceholder="搜索地点…"
                  searchAriaLabel="搜索场景地点"
                />
              ) : (
                <WorkspaceState
                  kind="unavailable"
                  density="inline"
                  title="地点选择暂不可用"
                  hint="世界观数据读取失败，其他字段仍可保存；重试后恢复。"
                />
              )}
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">时间定位</span>
            <div className="novel-scb-field-control">
              <input
                id="scene-story-time"
                className="novel-input"
                value={draft.storyTimeRef}
                disabled={archived || saving}
                onChange={(event) => setDraft({ ...draft, storyTimeRef: event.target.value })}
              />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">预计字数</span>
            <div className="novel-scb-field-control">
              <input
                id="scene-target-words"
                type="number"
                min={0}
                max={100000}
                className="novel-input"
                value={draft.targetWordCount}
                disabled={archived || saving}
                onChange={(event) =>
                  setDraft({ ...draft, targetWordCount: Number(event.target.value) })
                }
              />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">情绪曲线</span>
            <p className="novel-scb-field-value">
              {emotion || <Placeholder />}
            </p>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">场景状态</span>
            <div className="novel-scb-field-control">
              <Select
                ariaLabel="场景状态"
                value={draft.status}
                options={SCENE_STATUS_OPTIONS}
                disabled={archived || saving}
                onChange={(status) => setDraft({ ...draft, status })}
              />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">重要程度</span>
            <div className="novel-scb-field-control">
              <Placeholder />
            </div>
          </div>
        </div>
      </section>

      <section className="novel-scb-card" aria-label="场景内容">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <FileText size={14} /> 场景内容
          </h3>
        </header>
        <Field label="场景目的" htmlFor="scene-goal">
          <textarea
            id="scene-goal"
            className="novel-textarea"
            rows={2}
            value={draft.sceneGoal}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, sceneGoal: event.target.value })}
          />
        </Field>
        <Field label="冲突" htmlFor="scene-conflict">
          <textarea
            id="scene-conflict"
            className="novel-textarea"
            rows={2}
            value={draft.conflict}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, conflict: event.target.value })}
          />
        </Field>
        <Field label="结果 / 局势变化" htmlFor="scene-outcome">
          <textarea
            id="scene-outcome"
            className="novel-textarea"
            rows={2}
            value={draft.outcome}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, outcome: event.target.value })}
          />
        </Field>
        <Field label="场景摘要" htmlFor="scene-summary" hint="计划摘要，不复制正文">
          <textarea
            id="scene-summary"
            className="novel-textarea"
            rows={3}
            value={draft.summary}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
          />
        </Field>
      </section>
    </div>
  );
}

/* ── 中栏：关联维护 ────────────────────────────────────────────────── */

function SceneLinks({
  projectId,
  selected,
  draftLinks,
  setDraftLinks,
  archived,
  saving,
  characters,
  plotlines,
  nodes,
  events,
  availability,
}: {
  projectId: string;
  selected: NovelScenePlan | null;
  draftLinks: SceneLinkDraft[];
  setDraftLinks: (links: SceneLinkDraft[]) => void;
  archived: boolean;
  saving: boolean;
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  events: NovelTimelineEvent[];
  availability: SceneAuxAvailability;
}) {
  const localGroups: Array<{
    type: "plotline" | "outline_node" | "timeline_event";
    label: string;
    items: Array<{ id: string; name: string }>;
    available: boolean;
  }> = [
    {
      type: "plotline",
      label: SCENE_LINK_ENTITY_LABELS.plotline,
      items: plotlines.map((item) => ({ id: item.id, name: item.name })),
      available: availability.plotlines,
    },
    {
      type: "outline_node",
      label: SCENE_LINK_ENTITY_LABELS.outline_node,
      items: nodes.map((item) => ({ id: item.id, name: item.title })),
      available: availability.nodes,
    },
    {
      type: "timeline_event",
      label: SCENE_LINK_ENTITY_LABELS.timeline_event,
      items: events.map((item) => ({ id: item.id, name: item.title })),
      available: availability.events,
    },
  ];

  const isSelected = (type: SceneLinkDraft["entityType"], id: string) =>
    draftLinks.some((link) => link.entityType === type && link.entityId === id);

  function toggle(type: SceneLinkDraft["entityType"], id: string) {
    setDraftLinks(
      isSelected(type, id)
        ? draftLinks.filter((link) => !(link.entityType === type && link.entityId === id))
        : [...draftLinks, { entityType: type, entityId: id, role: "", note: "" }],
    );
  }

  const selectedCharacters = draftLinks
    .filter((link) => link.entityType === "character")
    .map((link) => ({
      id: link.entityId,
      name: characters.find((item) => item.id === link.entityId)?.name ?? "已选人物",
    }));

  if (!selected) {
    return <p className="novel-muted">先保存场景，再关联人物、剧情线、大纲 Beat 与时间事件。</p>;
  }

  return (
    <div className="novel-scb-card">
      <p className="novel-muted">
        场景参与者、剧情线、大纲 Beat 与时间事件用独立关联行保存；地点在上面字段中直接选择。
      </p>
      <FormSection title={`${SCENE_LINK_ENTITY_LABELS.character}（${selectedCharacters.length}）`}>
        {availability.characters ? (
          <CandidateMultiPicker
            projectId={projectId}
            source="character"
            kind={null}
            disabled={archived || saving}
            selected={selectedCharacters}
            onToggle={(row) => toggle("character", row.id)}
            searchPlaceholder="搜索人物…"
            searchAriaLabel="搜索场景参与人物"
            emptyHint="还没有关联人物；输入关键词搜索后添加。"
          />
        ) : (
          <WorkspaceState
            kind="unavailable"
            density="inline"
            title="人物关联暂不可用"
            hint="人物数据读取失败；已保存的关联不会丢失，重试后恢复编辑。"
          />
        )}
      </FormSection>
      {localGroups.map((group) => (
        <FormSection key={group.type} title={`${group.label}（${group.items.length}）`}>
          {!group.available ? (
            <WorkspaceState
              kind="unavailable"
              density="inline"
              title={`${group.label}暂不可用`}
              hint="辅助数据读取失败；已保存关联不受影响，重试后恢复。"
            />
          ) : group.items.length === 0 ? (
            <p className="novel-muted">当前项目暂无可用{group.label}。</p>
          ) : (
            <div className="novel-check-grid">
              {group.items.map((item) => (
                <label key={`${group.type}:${item.id}`} className="novel-check-row">
                  <input
                    type="checkbox"
                    checked={isSelected(group.type, item.id)}
                    disabled={archived || saving}
                    onChange={() => toggle(group.type, item.id)}
                  />
                  <span>{item.name}</span>
                </label>
              ))}
            </div>
          )}
        </FormSection>
      ))}
    </div>
  );
}

/* ── 右栏：按内容分组的场景摘要 ────────────────────────────────────── */

function SceneAside({
  selected,
  draft,
  links,
  events,
  chapter,
  characters,
  plotlines,
  nodes,
  availability,
}: {
  selected: NovelScenePlan | null;
  draft: ScenePlanDraft;
  links: SceneLinkDraft[];
  events: NovelTimelineEvent[];
  chapter: NovelChapterSummary | null;
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  availability: SceneAuxAvailability;
}) {
  const eventLinks = links.filter((link) => link.entityType === "timeline_event");
  const eventChips = eventLinks
    .map((link) => events.find((event) => event.id === link.entityId)?.title ?? null)
    .filter((title): title is string => Boolean(title));

  const emotion = [draft.emotionalStart.trim(), draft.emotionalEnd.trim()]
    .filter(Boolean)
    .join(" → ");

  const updated = selected ? formatSceneTime(selected.updatedAt) : null;

  function linkEntityName(link: SceneLinkDraft): string {
    switch (link.entityType) {
      case "character":
        return characters.find((item) => item.id === link.entityId)?.name ?? "人物";
      case "plotline":
        return plotlines.find((item) => item.id === link.entityId)?.name ?? "剧情线";
      case "outline_node":
        return nodes.find((item) => item.id === link.entityId)?.title ?? "大纲节点";
      case "timeline_event":
        return events.find((event) => event.id === link.entityId)?.title ?? "时间事件";
    }
  }

  const otherLinks = links.filter((link) => link.entityType !== "timeline_event");
  const otherTypes = ["character", "plotline", "outline_node"] as const;

  return (
    <div className="novel-scb-aside-groups">
      <section className="novel-scb-card" aria-label="场景基础信息">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <BookOpen size={14} /> 基础信息
          </h3>
        </header>
        <div className="novel-scb-stats">
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">所属章节</span>
            <span className="novel-scb-stat-value">{chapter?.title ?? <Placeholder />}</span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">场景状态</span>
            <span className="novel-scb-status" data-tone={statusTone(draft.status)}>
              {SCENE_STATUS_LABELS[draft.status]}
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">章节结构位置</span>
            <span className="novel-scb-stat-value">
              <Placeholder />
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">本章字数</span>
            <span className="novel-scb-stat-value">
              {chapter ? `${chapter.wordCount.toLocaleString("zh-CN")} 字` : <Placeholder />}
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">更新时间</span>
            <span className="novel-scb-stat-value">{updated ?? <Placeholder />}</span>
          </div>
        </div>
      </section>

      <section className="novel-scb-card" aria-label="场景目标">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <Target size={14} /> 目标
          </h3>
        </header>
        <p className="novel-scb-aside-text">{draft.sceneGoal.trim() || <Placeholder />}</p>
        <div className="novel-scb-stats">
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">预计字数</span>
            <span className="novel-scb-stat-value">
              {draft.targetWordCount > 0
                ? `${draft.targetWordCount.toLocaleString("zh-CN")} 字`
                : <Placeholder />}
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">情绪曲线</span>
            <span className="novel-scb-stat-value">{emotion || <Placeholder />}</span>
          </div>
        </div>
      </section>

      <section className="novel-scb-card" aria-label="场景关联">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <Link2 size={14} /> 关联
          </h3>
        </header>
        <div className="novel-scb-stats">
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">时间线事件</span>
            <span className="novel-scb-stat-value">
              {!availability.events ? (
                <Placeholder />
              ) : eventChips.length > 0 ? (
                `${eventChips.length} 个`
              ) : (
                <Placeholder />
              )}
            </span>
          </div>
        </div>
        {!availability.events ? (
          <WorkspaceState
            kind="unavailable"
            density="inline"
            title="时间线关联暂不可用"
            hint="时间线数据读取失败；已保存关联不会丢失，重试后恢复。"
          />
        ) : eventChips.length > 0 ? (
          <div className="novel-scb-chips">
            {eventChips.map((title, index) => (
              <span key={`${title}-${index}`} className="novel-scb-chip">
                {title}
              </span>
            ))}
          </div>
        ) : null}
        {otherLinks.length > 0 ? (
          <div className="novel-scb-link-rows">
            {otherTypes.map((type) => {
              const typeLinks = otherLinks.filter((link) => link.entityType === type);
              if (typeLinks.length === 0) return null;
              return (
                <div key={type} className="novel-scb-link-row">
                  <span className="novel-scb-link-row-label">
                    {SCENE_LINK_ENTITY_LABELS[type]}
                  </span>
                  <div className="novel-scb-chips">
                    {typeLinks.map((link) => (
                      <span key={link.entityId} className="novel-scb-chip">
                        {linkEntityName(link)}
                      </span>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="novel-scb-aside-empty">还没有关联人物、剧情线或大纲节点。</p>
        )}
        {(!availability.characters ||
          !availability.plotlines ||
          !availability.nodes) && (
          <WorkspaceState
            kind="stale-error"
            density="inline"
            title="部分关联候选暂不可用"
            hint="人物 / 剧情线 / 大纲数据读取失败；已保存关联仍会显示，重试后恢复编辑。"
          />
        )}
      </section>

      <section className="novel-scb-card" aria-label="叙事呈现">
        <header className="novel-scb-card-head">
          <h3 className="novel-scb-card-title">
            <PenLine size={14} /> 叙事呈现
          </h3>
        </header>
        <div className="novel-scb-stats">
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">冲突</span>
            <span className="novel-scb-stat-value">
              {draft.conflict.trim() || <Placeholder />}
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">主题</span>
            <span className="novel-scb-stat-value">
              <Placeholder />
            </span>
          </div>
          <div className="novel-scb-stat">
            <span className="novel-scb-stat-label">重点描写</span>
            <span className="novel-scb-stat-value">
              <Placeholder />
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}

/* ── 左栏：章节 / 场景树 ───────────────────────────────────────────── */

interface VolumeGroup {
  key: string;
  title: string;
  chapters: NovelChapterSummary[];
}

function SceneTree({
  chapters,
  volumes,
  characters,
  scenesByChapter,
  chapterId,
  selectedId,
  query,
  archived,
  busy,
  onSelectChapter,
  onSelectScene,
  onClearQuery,
  onMove,
  onDelete,
}: {
  chapters: NovelChapterSummary[];
  volumes: SceneVolume[];
  characters: NovelCharacter[];
  scenesByChapter: Map<string, NovelScenePlan[]>;
  chapterId: string;
  selectedId: string | null;
  query: string;
  archived: boolean;
  busy: boolean;
  onSelectChapter: (chapterId: string) => void;
  onSelectScene: (scene: NovelScenePlan) => void;
  onClearQuery: () => void;
  onMove: (scene: NovelScenePlan, direction: -1 | 1) => void;
  onDelete: (scene: NovelScenePlan) => void;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const povNameById = useMemo(
    () => new Map(characters.map((item) => [item.id, item.name])),
    [characters],
  );

  const groups = useMemo<VolumeGroup[]>(() => {
    const q = query.trim();
    const matchChapter = (chapter: NovelChapterSummary) => {
      if (!q) return true;
      if (chapter.title.includes(q)) return true;
      return (scenesByChapter.get(chapter.id) ?? []).some((scene) => scene.title.includes(q));
    };
    const volumeIds = new Set(volumes.map((volume) => volume.id));
    const list: VolumeGroup[] = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => ({
        key: volume.id,
        title: volume.title,
        chapters: chapters.filter(
          (chapter) => chapter.volumeId === volume.id && matchChapter(chapter),
        ),
      }));
    const orphans = chapters.filter(
      (chapter) => !chapter.volumeId || !volumeIds.has(chapter.volumeId),
    );
    if (orphans.length > 0) {
      list.push({
        key: "__orphan__",
        title: "未分卷",
        chapters: orphans.filter(matchChapter),
      });
    }
    return list;
  }, [chapters, volumes, scenesByChapter, query]);

  function toggleGroup(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const visibleChapters = groups.reduce((sum, group) => sum + group.chapters.length, 0);
  if (query.trim() && visibleChapters === 0) {
    // 搜索/筛选无结果：回显关键词并给清除入口，不能显示「还没有章节」。
    return (
      <WorkspaceState
        kind="no-results"
        title={`没有匹配「${query.trim()}」的章节或场景`}
        hint="换一个关键词，或清除搜索查看全部章节。"
        action={
          <button type="button" className="novel-btn-ghost" onClick={onClearQuery}>
            清除搜索
          </button>
        }
      />
    );
  }

  return (
    <ul className="novel-scb-tree">
      {groups.map((group) => {
        const open = query.trim() ? true : !collapsed.has(group.key);
        return (
          <li key={group.key} className="novel-scb-tree-group">
            <button
              type="button"
              className="novel-scb-tree-row"
              aria-expanded={open}
              onClick={() => toggleGroup(group.key)}
            >
              <ChevronRight size={13} />
              <span className="novel-scb-row-name">{group.title}</span>
              <span className="novel-scb-badge">{group.chapters.length}</span>
            </button>
            {open && (
              <div className="novel-scb-tree-children">
                {group.chapters.map((chapter) => {
                  const chapterScenes = scenesByChapter.get(chapter.id) ?? [];
                  const isActive = chapterId === chapter.id;
                  return (
                    <div key={chapter.id}>
                      <button
                        type="button"
                        className={`novel-scb-tree-row${isActive ? " is-active" : ""}`}
                        aria-current={isActive ? "true" : undefined}
                        onClick={() => onSelectChapter(chapter.id)}
                      >
                        <BookOpen size={13} />
                        <span className="novel-scb-row-name">{chapter.title}</span>
                        <span className="novel-scb-badge">{chapterScenes.length}</span>
                      </button>
                      {isActive &&
                        chapterScenes.map((scene, index) => (
                          <div className="novel-scb-tree-children" key={scene.id}>
                            <div className="novel-scb-tree-row-wrap">
                              <button
                                type="button"
                                className={`novel-scb-tree-row${selectedId === scene.id ? " is-active" : ""}`}
                                aria-label={`场景 ${scene.title}`}
                                aria-current={selectedId === scene.id ? "true" : undefined}
                                onClick={() => onSelectScene(scene)}
                              >
                                <FileText size={13} />
                                <span className="novel-scb-row-text">
                                  <span className="novel-scb-row-name">{scene.title}</span>
                                  <span className="novel-scb-row-meta">
                                    {SCENE_STATUS_LABELS[scene.status]}
                                    {scene.povCharacterId
                                      ? ` · POV ${
                                          povNameById.get(scene.povCharacterId) ?? "已选对象"
                                        }`
                                      : ""}
                                    {scene.targetWordCount > 0
                                      ? ` · 计划 ${scene.targetWordCount} 字`
                                      : ""}
                                  </span>
                                </span>
                              </button>
                              <span className="novel-scb-row-actions">
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`上移场景 ${scene.title}`}
                                  data-tip="上移"
                                  disabled={archived || busy || index === 0}
                                  onClick={() => onMove(scene, -1)}
                                >
                                  <ArrowUp size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`下移场景 ${scene.title}`}
                                  data-tip="下移"
                                  disabled={archived || busy || index === chapterScenes.length - 1}
                                  onClick={() => onMove(scene, 1)}
                                >
                                  <ArrowDown size={12} />
                                </button>
                                <button
                                  type="button"
                                  className="novel-icon-btn"
                                  aria-label={`删除场景 ${scene.title}`}
                                  data-tip="删除场景"
                                  disabled={archived || busy}
                                  onClick={() => onDelete(scene)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </span>
                            </div>
                          </div>
                        ))}
                    </div>
                  );
                })}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ── 面板主体 ──────────────────────────────────────────────────────── */

export function ScenePlanningPanel({
  projectId,
  archived,
  onNotice,
  switchModule,
}: CreativeModuleProps) {
  const data = useSceneData(projectId);
  const [chapterId, setChapterId] = useState<string>("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<ScenePlanDraft>(() => emptySceneDraft("", 0));
  const [links, setLinks] = useState<SceneLinkDraft[]>([]);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [linksSaving, setLinksSaving] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelScenePlan | null>(null);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"fields" | "links">("fields");

  useEffect(() => {
    if (data.chapters.length === 0) {
      setChapterId("");
      return;
    }
    if (!data.chapters.some((chapter) => chapter.id === chapterId)) {
      setChapterId(data.chapters[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.chapters]);

  const chapterScenes = useMemo(
    // 依赖必须落在稳定的数据字段上：useSceneData 每次 render 都会返回新对象，
    // 直接依赖 `data` 会让 memo 失效、effect 每次都写 draft/links，形成更新死循环。
    () => sceneChapterScenes({ scenes: data.scenes, links: data.links }, chapterId),
    [data.scenes, data.links, chapterId],
  );
  const chapterOptions = useMemo(
    () => data.chapters.map((item) => ({ value: item.id, label: item.title })),
    [data.chapters],
  );
  const scenesByChapter = useMemo(() => {
    const map = new Map<string, NovelScenePlan[]>();
    for (const scene of data.scenes) {
      const arr = map.get(scene.chapterId) ?? [];
      arr.push(scene);
      map.set(scene.chapterId, arr);
    }
    for (const arr of map.values()) {
      arr.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
    }
    return map;
  }, [data.scenes]);

  const chapter = data.chapters.find((item) => item.id === chapterId) ?? null;
  const selected = data.scenes.find((scene) => scene.id === selectedId) ?? null;
  const locations = data.worldviews.filter((entry) => entry.kind === "location");

  useEffect(() => {
    if (creating) return;
    if (selected && selected.chapterId === chapterId) {
      setDraft(sceneDraftFrom(selected));
      setLinks(
        data.links
          .filter((link) => link.sceneId === selected.id)
          .map((link) => ({
            entityType: link.entityType,
            entityId: link.entityId,
            role: link.role,
            note: link.note,
          })),
      );
      return;
    }
    const first = chapterScenes[0] ?? null;
    setSelectedId(first?.id ?? null);
    setDraft(first ? sceneDraftFrom(first) : emptySceneDraft(chapterId, chapterScenes.length));
    setLinks(
      first
        ? data.links
            .filter((link) => link.sceneId === first.id)
            .map((link) => ({
              entityType: link.entityType,
              entityId: link.entityId,
              role: link.role,
              note: link.note,
            }))
        : [],
    );
  }, [chapterId, chapterScenes, creating, data.links, selected]);

  /**
   * 未保存离开守卫：场景表单是显式保存，切模块 / 切项目会卸载草稿。
   * 脏判定只比较「当前表单」与「已加载基线」，不引入额外状态；
   * 放弃时恢复为已加载值（新建则关闭编辑器），不伪造保存。
   */
  const guardBaseline = useMemo(() => {
    if (creating) {
      return {
        draft: emptySceneDraft(chapterId, chapterScenes.length),
        links: [] as SceneLinkDraft[],
      };
    }
    if (!selected) return null;
    return {
      draft: sceneDraftFrom(selected),
      links: data.links
        .filter((link) => link.sceneId === selected.id)
        .map((link) => ({
          entityType: link.entityType,
          entityId: link.entityId,
          role: link.role,
          note: link.note,
        })),
    };
  }, [creating, chapterId, chapterScenes.length, selected, data.links]);

  const formDirty = useMemo(() => {
    if (!guardBaseline) return false;
    return (
      JSON.stringify(draft) !== JSON.stringify(guardBaseline.draft) ||
      JSON.stringify(links) !== JSON.stringify(guardBaseline.links)
    );
  }, [draft, links, guardBaseline]);

  useModuleGuard({
    id: `novel-scene:${projectId}`,
    label: creating ? "新建场景" : "场景编辑",
    dirty: formDirty,
    discard: () => {
      if (creating) {
        setCreating(false);
        setSelectedId(null);
        setDraft(emptySceneDraft(chapterId, chapterScenes.length));
        setLinks([]);
        setSaveError(null);
        setLinksError(null);
        return;
      }
      if (!selected) return;
      setDraft(sceneDraftFrom(selected));
      setLinks(
        data.links
          .filter((link) => link.sceneId === selected.id)
          .map((link) => ({
            entityType: link.entityType,
            entityId: link.entityId,
            role: link.role,
            note: link.note,
          })),
      );
      setSaveError(null);
      setLinksError(null);
    },
  });

  function selectScene(scene: NovelScenePlan) {
    setCreating(false);
    setSelectedId(scene.id);
    setDraft(sceneDraftFrom(scene));
    setLinks(
      data.links
        .filter((link) => link.sceneId === scene.id)
        .map((link) => ({
          entityType: link.entityType,
          entityId: link.entityId,
          role: link.role,
          note: link.note,
        })),
    );
    setSaveError(null);
    setLinksError(null);
  }

  function selectChapter(nextChapterId: string) {
    setChapterId(nextChapterId);
    setCreating(false);
    setSelectedId(null);
  }

  function startCreate() {
    if (!chapterId) return;
    setCreating(true);
    setSelectedId(null);
    setDraft(emptySceneDraft(chapterId, chapterScenes.length));
    setLinks([]);
    setSaveError(null);
    setLinksError(null);
  }

  async function saveScene() {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelSceneSave(projectId, draft, creating ? null : selectedId);
      if (creating) {
        await novelSceneLinksSet(projectId, saved.id, links);
      }
      setCreating(false);
      setSelectedId(saved.id);
      setDraft(sceneDraftFrom(saved));
      onNotice("ok", creating ? "场景已创建" : "场景已保存");
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function saveSceneLinks() {
    if (!selected) return;
    setLinksSaving(true);
    setLinksError(null);
    try {
      await novelSceneLinksSet(projectId, selected.id, links);
      onNotice("ok", "场景关联已保存");
      await data.reload();
    } catch (error) {
      setLinksError(errorText(error));
    } finally {
      setLinksSaving(false);
    }
  }

  async function moveScene(scene: NovelScenePlan, direction: -1 | 1) {
    const index = chapterScenes.findIndex((item) => item.id === scene.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= chapterScenes.length) return;
    const ordered = chapterScenes.map((item) => item.id);
    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    setSaving(true);
    setSaveError(null);
    try {
      await novelSceneReorder(projectId, chapterId, ordered);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteScene() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelSceneDelete(projectId, target.id);
      onNotice("ok", `已删除场景「${target.title}」`);
      if (selectedId === target.id) {
        setSelectedId(null);
        setCreating(false);
      }
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  const selectedIndex = chapterScenes.findIndex((scene) => scene.id === selectedId);
  const prevScene = selectedIndex > 0 ? chapterScenes[selectedIndex - 1] : null;
  const nextScene =
    selectedIndex >= 0 && selectedIndex < chapterScenes.length - 1
      ? chapterScenes[selectedIndex + 1]
      : null;

  // 状态派生：核心决定页面级 loading / error；辅助失败只降级对应选择器与提示。
  const coreFirstLoading = data.coreLoading && !data.coreLoaded;
  const coreFirstError = !data.coreLoaded && !data.coreLoading && data.coreError !== null;
  const coreStale = data.coreLoaded && data.coreError !== null;
  const auxFailedGroups = SCENE_AUX_GROUPS.filter((group) => data.auxErrors[group] !== null);
  const auxHasCache =
    data.chapters.length +
      data.characters.length +
      data.worldviews.length +
      data.plotlines.length +
      data.nodes.length +
      data.events.length +
      data.volumes.length >
    0;
  const chaptersUnavailable = data.auxErrors.chapters !== null && data.chapters.length === 0;
  // 核心快照先到时，章节组可能仍在途：不能把「尚未加载」显示成「还没有章节」。
  const chaptersPending = data.auxLoading && !data.auxLoaded && data.chapters.length === 0;
  const availability: SceneAuxAvailability = {
    characters: !(data.auxErrors.characters && data.characters.length === 0),
    locations: !(data.auxErrors.worldviews && locations.length === 0),
    plotlines: !(data.auxErrors.storyPlanning && data.plotlines.length === 0),
    nodes: !(data.auxErrors.storyPlanning && data.nodes.length === 0),
    events: !(data.auxErrors.timeline && data.events.length === 0),
  };

  return (
    <div className="novel-scb-root">
      {archived && <ArchivedSceneBanner />}

      {/* 核心快照失败：首次失败不得渲染空态；刷新失败保留旧场景并提示。 */}
      {coreStale && (
        <WorkspaceState
          kind="stale-error"
          density="inline"
          title="场景数据刷新失败，正在显示上次读取的结果"
          hint={`${data.coreError ?? "刷新未返回可用数据"}。已有场景未被清空。`}
          action={
            <button type="button" className="novel-btn-ghost" onClick={() => void data.reloadCore()}>
              重新加载场景
            </button>
          }
        />
      )}
      {auxFailedGroups.length > 0 && (
        <WorkspaceState
          kind={auxHasCache ? "stale-error" : "unavailable"}
          density="inline"
          title={
            auxHasCache
              ? "部分辅助数据更新失败，正在显示上次读取的列表"
              : "部分辅助数据暂不可用"
          }
          hint={`${auxFailedGroups
            .map((group) => SCENE_AUX_GROUP_LABELS[group])
            .join("、")}读取失败（${auxFailedGroups
            .map((group) => data.auxErrors[group])
            .join("；")}）。场景与正文不受影响。`}
          action={
            <button type="button" className="novel-btn-ghost" onClick={() => void data.reloadAux()}>
              重试辅助数据
            </button>
          }
        />
      )}

      {coreFirstLoading && (
        <WorkspaceState
          kind="loading"
          title="正在读取场景规划"
          hint="场景、章节与关联加载完成后显示。"
        />
      )}
      {coreFirstError && (
        <WorkspaceState
          kind="error"
          title="场景规划读取失败"
          hint={`${data.coreError ?? "读取未返回可用数据"}。重试只重新读取，不会修改任何场景。`}
          action={
            <button type="button" className="novel-btn" onClick={() => void data.reloadCore()}>
              重试加载
            </button>
          }
        />
      )}

      {!coreFirstLoading && !coreFirstError && (
        chaptersUnavailable ? (
          <WorkspaceState
            kind={data.auxLoading ? "loading" : "error"}
            title={data.auxLoading ? "正在读取章节列表" : "章节列表暂不可用"}
            hint={
              data.auxLoading
                ? "场景快照已读取，章节列表加载完成后显示。"
                : "场景快照已读取，但章节目录失败；恢复后才能按章查看或新建场景。"
            }
            action={
              data.auxLoading ? undefined : (
                <button type="button" className="novel-btn" onClick={() => void data.reloadAux()}>
                  重试章节列表
                </button>
              )
            }
          />
        ) : chaptersPending ? (
          <WorkspaceState
            kind="loading"
            title="正在读取章节列表"
            hint="场景快照已读取，章节列表加载完成后显示。"
          />
        ) : data.chapters.length === 0 ? (
          <EmptyState
            size="lg"
            icon={<BookOpen size={22} />}
            title="还没有章节可规划"
            hint="场景挂在章节下，但不是写作前置条件。先到「正文」创建章节并直接写作，之后再来拆场景。"
            action={
              <button
                type="button"
                className="novel-btn"
                disabled={archived}
                onClick={() => void switchModule("manuscript")}
              >
                前往正文创建章节
              </button>
            }
            testId="scene-no-chapters"
          />
        ) : (
          <div className="novel-scb-layout">
            <aside className="novel-scb-rail" aria-label="章节与场景列表">
              <div className="novel-scb-rail-head">
                <span className="novel-scb-rail-title">
                  <BookOpen size={14} /> 章节列表
                </span>
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived || saving || !chapterId}
                  onClick={startCreate}
                >
                  <Plus size={13} /> 新建
                </button>
              </div>
              <div className="novel-scb-search">
                <Search size={14} />
                <input
                  className="novel-input"
                  aria-label="搜索章节或场景"
                  value={query}
                  placeholder="搜索章节或场景…"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              <div className="novel-scb-count">
                <span>
                  共 {data.chapters.length} 章 · {data.scenes.length} 个场景
                </span>
              </div>
              {data.auxErrors.volumes !== null && (
                <WorkspaceState
                  kind={data.volumes.length > 0 ? "stale-error" : "unavailable"}
                  density="inline"
                  title={
                    data.volumes.length > 0 ? "分卷更新失败，按上次分组展示" : "卷分组暂不可用"
                  }
                  hint="章节仍可正常切换；恢复后按真实分卷展示。"
                />
              )}
              <Field label="选择章节">
                <Select
                  ariaLabel="场景所属章节"
                  value={chapterId}
                  options={chapterOptions}
                  disabled={saving}
                  placeholder={data.auxErrors.chapters ? "章节列表暂不可用" : undefined}
                  onChange={(id) => selectChapter(id)}
                />
              </Field>
              <p className="novel-muted">
                切换章节不会改写正文；章节已写内容：{chapter?.wordCount ?? 0} 字。
              </p>
              <SceneTree
                chapters={data.chapters}
                volumes={data.volumes}
                characters={data.characters}
                scenesByChapter={scenesByChapter}
                chapterId={chapterId}
                selectedId={selectedId}
                query={query}
                archived={archived}
                busy={saving}
                onSelectChapter={selectChapter}
                onSelectScene={selectScene}
                onClearQuery={() => setQuery("")}
                onMove={(scene, direction) => void moveScene(scene, direction)}
                onDelete={setDeleteTarget}
              />
            </aside>

            <section className="novel-scb-main" aria-label="场景详情">
              {chapterScenes.length === 0 && !creating ? (
                <EmptyState
                  size="lg"
                  icon={<FileText size={22} />}
                  title={data.scenes.length === 0 ? "还没有任何场景" : "本章还没有场景规划"}
                  hint="可以直接写正文；场景是可选拆解，不会复制或覆盖正文。新建场景后，可在「关联」里挂人物、剧情线、大纲 Beat 与时间事件。"
                  action={
                    <button
                      type="button"
                      className="novel-btn"
                      disabled={archived || saving}
                      onClick={startCreate}
                    >
                      新建场景
                    </button>
                  }
                  testId="scene-empty"
                />
              ) : (
                <>
                  <div className="novel-scb-crumb">
                    <div className="novel-scb-crumb-path">
                      <span>{chapter?.title ?? "未选择章节"}</span>
                      <ChevronRight size={13} />
                      <strong>{draft.title.trim() || "未命名场景"}</strong>
                    </div>
                    <div className="novel-scb-crumb-nav">
                      <button
                        type="button"
                        className="novel-btn novel-btn-ghost"
                        disabled={!prevScene}
                        aria-label="上一个场景"
                        onClick={() => prevScene && selectScene(prevScene)}
                      >
                        ← 上一个场景
                      </button>
                      <button
                        type="button"
                        className="novel-btn novel-btn-ghost"
                        disabled={!nextScene}
                        aria-label="下一个场景"
                        onClick={() => nextScene && selectScene(nextScene)}
                      >
                        下一个场景 →
                      </button>
                    </div>
                  </div>

                  <section className="novel-scb-hero">
                    <div className="novel-scb-cover" aria-hidden="true">
                      <ImageIcon size={26} />
                    </div>
                    <div className="novel-scb-hero-main">
                      <p className="novel-muted">{creating ? "新建场景" : "场景详情"}</p>
                      <h2 className="novel-scb-hero-title">
                        {creating ? "未命名场景" : selected?.title ?? "场景"}
                      </h2>
                      <div className="novel-scb-tags">
                        <span className="novel-scb-tag is-accent">
                          {SCENE_STATUS_LABELS[draft.status]}
                        </span>
                      </div>
                      <p className="novel-scb-hero-summary">
                        {draft.summary.trim() || <Placeholder />}
                      </p>
                    </div>
                  </section>

                  <div className="novel-scb-tabs" role="tablist" aria-label="场景详情页签">
                    {[
                      { id: "fields" as const, label: "场景信息" },
                      { id: "links" as const, label: "关联" },
                    ].map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className={`novel-scb-tab${tab === item.id ? " is-active" : ""}`}
                        onClick={() => setTab(item.id)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  {saveError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {saveError}
                    </div>
                  )}
                  {linksError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {linksError}
                    </div>
                  )}

                  {tab === "fields" ? (
                    <>
                      <SceneFields
                        projectId={projectId}
                        draft={draft}
                        setDraft={setDraft}
                        errors={validateSceneDraft(draft)}
                        archived={archived}
                        saving={saving}
                        chapter={chapter}
                        characters={data.characters}
                        locations={locations}
                        availability={availability}
                      />
                      <div className="novel-scb-actions">
                        <button
                          type="button"
                          className="novel-btn"
                          disabled={archived || saving || !draft.chapterId}
                          onClick={() => void saveScene()}
                        >
                          {saving ? "保存中…" : creating ? "创建场景" : "保存场景"}
                        </button>
                        {selected && !creating && (
                          <button
                            type="button"
                            className="novel-btn novel-btn-ghost"
                            onClick={() => setTab("links")}
                          >
                            维护关联
                          </button>
                        )}
                      </div>
                    </>
                  ) : (
                    <>
                      <SceneLinks
                        projectId={projectId}
                        selected={selected}
                        draftLinks={links}
                        setDraftLinks={setLinks}
                        archived={archived}
                        saving={saving || linksSaving}
                        characters={data.characters}
                        plotlines={data.plotlines}
                        nodes={data.nodes}
                        events={data.events}
                        availability={availability}
                      />
                      {selected && (
                        <div className="novel-scb-actions">
                          <button
                            type="button"
                            className="novel-btn"
                            disabled={archived || saving || linksSaving}
                            onClick={() => void saveSceneLinks()}
                          >
                            {linksSaving ? "保存中…" : "保存关联"}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </section>

            <aside className="novel-scb-aside" aria-label="场景附属信息">
              <SceneAside
                selected={selected}
                draft={draft}
                links={links}
                events={data.events}
                chapter={chapter}
                characters={data.characters}
                plotlines={data.plotlines}
                nodes={data.nodes}
                availability={availability}
              />
              {selected && !creating && (
                <div className="novel-scb-actions">
                  <button
                    type="button"
                    className="novel-btn novel-btn-ghost is-danger"
                    disabled={archived || saving}
                    onClick={() => setDeleteTarget(selected)}
                  >
                    <Trash2 size={13} /> 删除场景
                  </button>
                </div>
              )}
            </aside>
          </div>
        )
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除场景？"
        danger
        confirmLabel="删除场景"
        detail={
          deleteTarget
            ? `“${deleteTarget.title}”的场景计划与关联会删除；正文、章节和故事时间线事件不受影响。删除章节时其场景会级联清理。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteScene()}
      />
    </div>
  );
}
