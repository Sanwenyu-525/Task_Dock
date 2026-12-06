//! 小说 Phase 2「故事时间线」模块：事件分组时间轴 / 并行泳道 / 列表 + 详情。
//!
//! 边界：
//! - 故事时间与叙事顺序是两套字段：事件保存时间表达，呈现记录读者在章节/场景
//!   中的接触顺序；本面板不会用呈现顺序改写事件时间。
//! - 不精确/未知时间不放到精确日期刻度；这里用「时间语义分组」而不是伪造坐标。
//! - 关系环、锚点链、项目归属由 Rust v103 事务校验；前端只做空值与组合提示。
//! - 归档项目只读；不显示没有真实调用链的按钮。

import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import {
  CalendarClock,
  CalendarRange,
  BookOpenText,
  ChevronRight,
  CircleHelp,
  Hourglass,
  Info,
  List,
  MapPin,
  Plus,
  Route,
  Rows3,
  Trash2,
  Anchor,
  Users,
  UsersRound,
} from "lucide-react";
import {
  EmptyState,
  PageHeader,
  SearchField,
  SectionTabs,
  Select,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import { novelCharacterList, novelTimelineEventLinksSet, novelTimelineRelationDelete, novelTimelineRelationSave, novelEventPresentationDelete, novelEventPresentationSave, novelWorldviewList } from "./ipc";
import type { CreativeModuleProps } from "../types";
import type {
  EventLinkDraft,
  EventStatus,
  NovelEventLink,
  NovelEventPresentation,
  NovelScenePlan,
  NovelTimelineEvent,
  NovelTimelineRelation,
  PresentationMode,
  TimeKind,
  TimePrecision,
  TimelineEventDraft,
  TimelineFieldErrors,
  DisclosureLevel,
  RelationType,
} from "./timelineScene";
import {
  DISCLOSURE_LEVEL_LABELS,
  DISCLOSURE_LEVELS,
  EVENT_LINK_ENTITY_LABELS,
  EVENT_STATUSES,
  EVENT_STATUS_LABELS,
  PRESENTATION_MODE_LABELS,
  PRESENTATION_MODES,
  RELATION_TYPES,
  RELATION_TYPE_LABELS,
  TIME_KINDS,
  TIME_KIND_LABELS,
  TIME_PRECISIONS,
  TIME_PRECISION_LABELS,
  anchorChain,
  eventTimeLabel,
  validateTimelineEventDraft,
  validateTimelineRelationDraft,
  validatePresentationDraft,
} from "./timelineScene";
import {
  WORLDVIEW_KIND_LABELS,
  type NovelChapterSummary,
  type NovelCharacter,
  type NovelWorldviewEntry,
  type WorldviewKind,
} from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import { Field, FormSection, LoadError, errorText } from "./shared";
import { useTimelineEditor } from "./useTimelineEditor";
import { useTimelineDraft, type TimelineGuardState, type TimelineGuardChange } from "./useTimelineDraft";
import { TimelineFormNotice } from "./TimelineFormNotice";
import { TimelineDeleteConfirm } from "./TimelineDeleteConfirm";
import { requireTimelinePreview } from "./timelinePreview";
import type { TimelineDeleteImpact } from "./timelineIpc";
import { novelTimelineDeleteImpact } from "./ipc";
import {
  TIMELINE_REF_GROUP_LABELS,
  buildEventLinkNames,
  failedRefGroupsHaveData,
  failedTimelineRefGroups,
  fallbackEntityLabel,
  isTimelineRefUnavailable,
  resolveTimelinePhase,
  useTimelineData,
  type TimelineRefErrors,
  type TimelineSnapshot,
} from "./timelineData";
import "./timelineAxis.css";
import "./timelineCards.css";
import "./timeline.css";

type ViewMode = "timeline" | "lanes" | "list";
type DetailTab = "fields" | "relations" | "links" | "presentations";

const TIME_KIND_OPTIONS: SelectOption<TimeKind>[] = TIME_KINDS.map((kind) => ({
  value: kind,
  label: TIME_KIND_LABELS[kind],
}));
const TIME_PRECISION_OPTIONS: SelectOption<TimePrecision>[] = TIME_PRECISIONS.map((precision) => ({
  value: precision,
  label: TIME_PRECISION_LABELS[precision],
}));
const EVENT_STATUS_OPTIONS: SelectOption<EventStatus>[] = EVENT_STATUSES.map((status) => ({
  value: status,
  label: EVENT_STATUS_LABELS[status],
}));
const RELATION_TYPE_OPTIONS: SelectOption<RelationType>[] = RELATION_TYPES.map((kind) => ({
  value: kind,
  label: RELATION_TYPE_LABELS[kind],
}));
const PRESENTATION_MODE_OPTIONS: SelectOption<PresentationMode>[] = PRESENTATION_MODES.map((mode) => ({
  value: mode,
  label: PRESENTATION_MODE_LABELS[mode],
}));
const DISCLOSURE_OPTIONS: SelectOption<DisclosureLevel>[] = DISCLOSURE_LEVELS.map((level) => ({
  value: level,
  label: DISCLOSURE_LEVEL_LABELS[level],
}));

function ArchivedTimelineBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，时间线与场景规划只读；恢复为进行中后才能新增、编辑或删除。
    </div>
  );
}

function statusTone(status: EventStatus): string {
  switch (status) {
    case "confirmed":
      return "is-ok";
    case "disputed":
      return "is-warn";
    case "cancelled":
      return "is-muted";
    default:
      return "";
  }
}

type TlxIcon = ComponentType<{
  size?: number | string;
  "aria-hidden"?: boolean;
  className?: string;
}>;

/** SectionTabs 页签图标类型：与公共组件 icon 属性签名对齐。 */
type TabIcon = ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;

/** 时间类型 → 图标 / 图例示例文案；只映射真实 timeKind 字段，不伪造日期刻度。 */
const TIME_KIND_META: Record<TimeKind, { icon: TlxIcon; hint: string }> = {
  absolute: { icon: CalendarClock, hint: "如：第三年春季" },
  interval: { icon: CalendarRange, hint: "如：高三上学期·春季" },
  relative: { icon: Hourglass, hint: "如：相对锚点事件三天后" },
  unknown: { icon: CircleHelp, hint: "暂未明确时间" },
};

/** 看板三视图：时间轴 / 泳道 / 列表，各自改变内容结构，不只是按钮态变化。 */
const VIEW_TABS: Array<{ id: ViewMode; label: string; icon: TabIcon }> = [
  { id: "timeline", label: "时间轴", icon: CalendarClock },
  { id: "lanes", label: "泳道", icon: Rows3 },
  { id: "list", label: "列表", icon: List },
];

function laneMeta(key: string): { icon: TlxIcon; sub: string } {
  if (key.startsWith("plotline:")) return { icon: Route, sub: "剧情线" };
  if (key.startsWith("character:")) return { icon: Users, sub: "人物" };
  return { icon: UsersRound, sub: "未关联" };
}

function chapterLabel(chapters: NovelChapterSummary[], id: string): string {
  return chapters.find((chapter) => chapter.id === id)?.title ?? `章节 ${id.slice(0, 8)}`;
}

function sceneLabel(scenes: NovelScenePlan[], id: string | null): string {
  if (!id) return "章节级（无场景）";
  return scenes.find((scene) => scene.id === id)?.title ?? `场景 ${id.slice(0, 8)}`;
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
      {candidateCountHint(state) && <p className="novel-tlx-field-hint">{candidateCountHint(state)}</p>}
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
      {candidateCountHint(state) && <p className="novel-tlx-field-hint">{candidateCountHint(state)}</p>}
    </div>
  );
}

/** 事件看板：时间轴按关联分组铺卡片；泳道按剧情线/人物关联展开；列表是窄窗替代。 */
function TimelineBoard({
  snapshot,
  selectedId,
  onSelect,
  onCreate,
  chapters,
  characters,
  plotlines,
  worldviews,
  characterTruncated,
  worldviewTruncated,
  refErrors,
  archived,
}: {
  snapshot: TimelineSnapshot;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  chapters: NovelChapterSummary[];
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  worldviews: NovelWorldviewEntry[];
  characterTruncated: boolean;
  worldviewTruncated: boolean;
  refErrors: TimelineRefErrors;
  archived: boolean;
}) {
  const [view, setView] = useState<ViewMode>("timeline");
  const [query, setQuery] = useState("");
  const [filterPlotline, setFilterPlotline] = useState("");
  const [filterCharacter, setFilterCharacter] = useState("");
  const [filterFaction, setFilterFaction] = useState("");
  const [filterLocation, setFilterLocation] = useState("");
  const [filterPrecision, setFilterPrecision] = useState("");

  /** 筛选 / 搜索一键清除：只重置视图条件，不动任何事件数据。 */
  function clearFilters() {
    setQuery("");
    setFilterPlotline("");
    setFilterCharacter("");
    setFilterFaction("");
    setFilterLocation("");
    setFilterPrecision("");
  }

  const filtersActive = Boolean(
    query.trim() ||
      filterPlotline ||
      filterCharacter ||
      filterFaction ||
      filterLocation ||
      filterPrecision,
  );

  const events = snapshot.events;
  const eventLinks = snapshot.eventLinks;

  const linksByEvent = useMemo(() => {
    const map = new Map<string, NovelEventLink[]>();
    for (const link of eventLinks) {
      const list = map.get(link.eventId) ?? [];
      list.push(link);
      map.set(link.eventId, list);
    }
    return map;
  }, [eventLinks]);

  const anchorTitle = (event: NovelTimelineEvent) =>
    event.relativeAnchorEventId
      ? events.find((item) => item.id === event.relativeAnchorEventId)?.title ?? null
      : null;

  const visibleEvents = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return events.filter((event) => {
      if (keyword) {
        const haystack = `${event.title} ${event.summary} ${eventTimeLabel(
          event,
          anchorTitle(event),
        )}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      const links = linksByEvent.get(event.id) ?? [];
      if (
        filterPlotline &&
        !links.some((link) => link.entityType === "plotline" && link.entityId === filterPlotline)
      )
        return false;
      if (
        filterCharacter &&
        !links.some((link) => link.entityType === "character" && link.entityId === filterCharacter)
      )
        return false;
      if (
        filterFaction &&
        !links.some((link) => link.entityType === "worldview" && link.entityId === filterFaction)
      )
        return false;
      if (
        filterLocation &&
        !links.some((link) => link.entityType === "worldview" && link.entityId === filterLocation)
      )
        return false;
      if (filterPrecision && event.timePrecision !== filterPrecision) return false;
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, query, linksByEvent, filterPlotline, filterCharacter, filterFaction, filterLocation, filterPrecision]);

  const lanes = useMemo(() => {
    const plotlineTitles = new Map<string, string>();
    const characterTitles = new Map<string, string>();
    for (const link of eventLinks) {
      if (link.entityType === "plotline") {
        plotlineTitles.set(
          link.entityId,
          plotlines.find((item) => item.id === link.entityId)?.name ??
            `剧情线 ${link.entityId.slice(0, 8)}`,
        );
      }
      if (link.entityType === "character") {
        characterTitles.set(
          link.entityId,
          characters.find((item) => item.id === link.entityId)?.name ??
            `人物 ${link.entityId.slice(0, 8)}`,
        );
      }
    }
    const laneRows: Array<{ key: string; label: string; events: NovelTimelineEvent[] }> = [];
    for (const [id, label] of plotlineTitles) {
      laneRows.push({
        key: `plotline:${id}`,
        label,
        events: visibleEvents.filter((event) =>
          eventLinks.some(
            (link) =>
              link.eventId === event.id &&
              link.entityType === "plotline" &&
              link.entityId === id,
          ),
        ),
      });
    }
    for (const [id, label] of characterTitles) {
      laneRows.push({
        key: `character:${id}`,
        label,
        events: visibleEvents.filter((event) =>
          eventLinks.some(
            (link) =>
              link.eventId === event.id &&
              link.entityType === "character" &&
              link.entityId === id,
          ),
        ),
      });
    }
    const linked = new Set(
      eventLinks
        .filter((link) => link.entityType === "plotline" || link.entityType === "character")
        .map((link) => link.eventId),
    );
    const unassigned = visibleEvents.filter((event) => !linked.has(event.id));
    if (unassigned.length > 0) {
      laneRows.push({ key: "unassigned", label: "未关联剧情线 / 人物", events: unassigned });
    }
    return laneRows;
  }, [characters, eventLinks, visibleEvents, plotlines]);

  const plotlineOptions: SelectOption<string>[] = plotlines.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const characterOptions: SelectOption<string>[] = characters.map((item) => ({
    value: item.id,
    label: item.name,
  }));
  const factionOptions: SelectOption<string>[] = worldviews
    .filter((item) => item.kind === "faction")
    .map((item) => ({ value: item.id, label: item.name }));
  const locationOptions: SelectOption<string>[] = worldviews
    .filter((item) => item.kind === "location")
    .map((item) => ({ value: item.id, label: item.name }));
  // 辅助组不可用：选择器禁用并明确「暂不可用」，不伪装成「没有可选条目」（05 §3.2）。
  const plotlinesUnavailable = isTimelineRefUnavailable(refErrors, "storyPlanning", plotlines.length);
  const charactersUnavailable = isTimelineRefUnavailable(refErrors, "characters", characters.length);
  const worldviewsUnavailable = isTimelineRefUnavailable(refErrors, "worldviews", worldviews.length);
  const precisionOptions: SelectOption<string>[] = TIME_PRECISIONS.map((precision) => ({
    value: precision,
    label: TIME_PRECISION_LABELS[precision],
  }));

  /**
   * 事件参与方名字（只取已加载的真实实体）：派生逻辑见 `buildEventLinkNames`，
   * 面板只负责按当前快照缓存结果，不在这里重复实体解析口径。
   */
  const linkNamesByEvent = useMemo(
    () => buildEventLinkNames(snapshot, characters, worldviews, plotlines),
    [snapshot, characters, worldviews, plotlines],
  );

  return (
    <section className="novel-timeline-board novel-tlx-board" aria-label="时间线事件列表">
      <header className="novel-tlx-board-head">
        <SectionTabs
          items={VIEW_TABS.map((tab) => ({ id: tab.id, label: tab.label, icon: tab.icon }))}
          activeId={view}
          onChange={(id) => setView(id)}
          aria-label="时间线视图"
          idPrefix="tlx-view"
          size="sm"
        />
        <div className="novel-tlx-head-actions">
          <span className="novel-count" aria-label={`共 ${events.length} 个事件`}>
            共 {events.length} 个事件
          </span>
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived}
            onClick={onCreate}
          >
            <Plus size={14} /> 新建事件
          </button>
        </div>
      </header>

      {events.length === 0 ? (
        <EmptyState
          size="lg"
          framed
          title="还没有时间线事件"
          hint="先记录故事世界内发生的事。时间可以填精确时刻 / 区间，也可以只写相对锚点（“某事件之后三天”）或未知时间；不确定的时间不必编造日期。场景规划不是写正文的前置条件。"
          action={
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived}
              onClick={onCreate}
            >
              新建第一个事件
            </button>
          }
        />
      ) : visibleEvents.length === 0 ? (
        <WorkspaceState
          kind="no-results"
          title="没有匹配筛选条件的事件"
          hint={`当前条件：${filtersActive ? "搜索 / 剧情线 / 人物 / 势力 / 地点 / 时间精度" : "无"}。原始时间线仍有 ${events.length} 个事件，清除条件即可恢复。`}
          action={
            <button type="button" className="novel-btn-ghost" onClick={clearFilters}>
              清除筛选
            </button>
          }
        />
      ) : (
        <>
          <div className="novel-tlx-toolbar">
            <SearchField
              value={query}
              onChange={setQuery}
              placeholder="搜索事件、人物、地点…"
              ariaLabel="搜索时间线事件"
              className="novel-tlx-search"
            />
            <div className="novel-tlx-filters">
              <Select
                ariaLabel="按剧情线筛选"
                value={filterPlotline}
                options={plotlineOptions}
                placeholder={plotlinesUnavailable ? "剧情线暂不可用" : "全部剧情线"}
                disabled={plotlinesUnavailable}
                onChange={setFilterPlotline}
              />
              <Select
                ariaLabel="按人物筛选"
                value={filterCharacter}
                options={characterOptions}
                placeholder={charactersUnavailable ? "人物暂不可用" : "全部人物"}
                disabled={charactersUnavailable}
                onChange={setFilterCharacter}
              />
              <Select
                ariaLabel="按势力筛选"
                value={filterFaction}
                options={factionOptions}
                placeholder={worldviewsUnavailable ? "势力暂不可用" : "全部势力"}
                disabled={worldviewsUnavailable}
                onChange={setFilterFaction}
              />
              <Select
                ariaLabel="按地点筛选"
                value={filterLocation}
                options={locationOptions}
                placeholder={worldviewsUnavailable ? "地点暂不可用" : "全部地点"}
                disabled={worldviewsUnavailable}
                onChange={setFilterLocation}
              />
              <Select
                ariaLabel="按时间精度筛选"
                value={filterPrecision}
                options={precisionOptions}
                placeholder="全部故事时间"
                onChange={setFilterPrecision}
              />
            </div>
          </div>
          {(characterTruncated || worldviewTruncated) && (
            <p className="novel-tlx-field-hint">
              人物 / 地点候选仅为首屏前 200 条；关联更多条目请在事件「参与方」页签按关键词搜索。
            </p>
          )}

          {view === "timeline" && (
          <div id="tlx-view-panel-timeline" role="tabpanel" aria-labelledby="tlx-view-tab-timeline">
            <div className="novel-tlx-axis" aria-label="时间轴分组">
              <div className="novel-tlx-axis-head" aria-hidden="true">
                <div className="novel-tlx-row-label novel-tlx-axis-caption">
                  <div className="novel-tlx-row-label-text">
                    <strong>故事内时间轴</strong>
                    <span>
                      共 {visibleEvents.length} 个事件 · 按记录顺序排列 · 时间位置以标签为准
                    </span>
                  </div>
                </div>
                <div className="novel-tlx-axis-head-track" />
              </div>
              {lanes.map((lane) => {
                const meta = laneMeta(lane.key);
                const LaneIcon = meta.icon;
                return (
                  <section key={lane.key} className="novel-tlx-row" aria-label={lane.label}>
                    <header className="novel-tlx-row-label">
                      <LaneIcon size={15} aria-hidden />
                      <div className="novel-tlx-row-label-text">
                        <strong>{lane.label}</strong>
                        <span>{meta.sub}</span>
                      </div>
                    </header>
                    <div className="novel-tlx-track">
                      {lane.events.map((event) => {
                        const KindIcon = TIME_KIND_META[event.timeKind].icon;
                        const linkNames = linkNamesByEvent.get(event.id) ?? [];
                        return (
                          <button
                            key={event.id}
                            type="button"
                            className={`novel-tlx-card novel-tlx-is-${event.timeKind}${
                              selectedId === event.id ? " is-selected" : ""
                            }`}
                            aria-pressed={selectedId === event.id}
                            onClick={() => onSelect(event.id)}
                          >
                            <KindIcon size={16} aria-hidden />
                            <span className="novel-tlx-card-main">
                              <strong>{event.title}</strong>
                              {event.summary.trim() !== "" && (
                                <span className="novel-tlx-card-summary">{event.summary}</span>
                              )}
                              <span className="novel-tlx-card-meta">
                                <span className="novel-tlx-card-time">
                                  {eventTimeLabel(event, anchorTitle(event))}
                                </span>
                                <span className={`novel-tlx-card-status ${statusTone(event.status)}`}>
                                  {EVENT_STATUS_LABELS[event.status]}
                                </span>
                              </span>
                              {linkNames.length > 0 && (
                                <span className="novel-tlx-card-links">
                                  {linkNames.slice(0, 3).map((name) => (
                                    <span key={name} className="novel-tlx-card-link">
                                      {name}
                                    </span>
                                  ))}
                                  {linkNames.length > 3 && (
                                    <span className="novel-tlx-card-link">
                                      +{linkNames.length - 3}
                                    </span>
                                  )}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                      {lane.events.length === 0 && (
                        <p className="novel-tlx-track-empty">该分组暂无匹配事件</p>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>

            <footer className="novel-tlx-legend" role="note">
            <span className="novel-tlx-legend-title">时间类型图例：</span>
            {(Object.keys(TIME_KIND_META) as TimeKind[]).map((kind) => {
              const KindIcon = TIME_KIND_META[kind].icon;
              return (
                <span key={kind} className="novel-tlx-legend-item">
                  <KindIcon size={15} aria-hidden />
                  <span className="novel-tlx-legend-text">
                    <strong>{TIME_KIND_LABELS[kind]}</strong>
                    <span>{TIME_KIND_META[kind].hint}</span>
                  </span>
                </span>
              );
            })}
            <span className="novel-tlx-legend-note">
              <Info size={13} aria-hidden />
              故事时间与章节叙事顺序分开管理
            </span>
            </footer>
          </div>
          )}

          {view === "lanes" && (
          <div id="tlx-view-panel-lanes" role="tabpanel" aria-labelledby="tlx-view-tab-lanes">
            <div className="novel-timeline-lanes">
              {lanes.length === 0 ? (
                <WorkspaceState
                  kind="no-data"
                  density="inline"
                  title="事件尚未关联剧情线或人物"
                  hint="保存事件关联后可按剧情线 / 人物生成泳道；未关联事件仍出现在时间轴与列表视图。"
                />
              ) : (
                lanes.map((lane) => (
                  <section key={lane.key} className="novel-timeline-lane" aria-label={lane.label}>
                    <header>
                      <span className="novel-meta">泳道</span>
                      <h3>{lane.label}</h3>
                      <span className="novel-count">{lane.events.length}</span>
                    </header>
                    <div className="novel-timeline-lane-events">
                      {lane.events.map((event) => (
                        <button
                          key={event.id}
                          type="button"
                          className="novel-timeline-lane-chip"
                          onClick={() => onSelect(event.id)}
                        >
                          {event.title}
                          <span>{eventTimeLabel(event, anchorTitle(event))}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                ))
              )}
            </div>
          </div>
          )}

          {view === "list" && (
          <div id="tlx-view-panel-list" role="tabpanel" aria-labelledby="tlx-view-tab-list">
            <div className="novel-timeline-table-wrap">
              <table className="novel-timeline-table">
                <thead>
                  <tr>
                    <th>事件</th>
                    <th>时间</th>
                    <th>状态</th>
                    <th>呈现</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleEvents.map((event) => (
                    <tr
                      key={event.id}
                      className={selectedId === event.id ? "is-selected" : ""}
                      tabIndex={0}
                      aria-selected={selectedId === event.id}
                      onClick={() => onSelect(event.id)}
                      onKeyDown={(eventRow) => {
                        if (eventRow.key === "Enter" || eventRow.key === " ") {
                          eventRow.preventDefault();
                          onSelect(event.id);
                        }
                      }}
                    >
                      <td>{event.title}</td>
                      <td>{eventTimeLabel(event, anchorTitle(event))}</td>
                      <td>{EVENT_STATUS_LABELS[event.status]}</td>
                      <td>
                        {
                          snapshot.presentations.filter((item) => item.eventId === event.id).length
                        }
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </>
      )}
      {chapters.length === 0 && events.length > 0 && (
        <p className="novel-meta novel-timeline-hint">
          还没有章节也可先记录事件；叙事呈现与场景规划不阻塞正文写作。
        </p>
      )}
    </section>
  );
}

function TimelineFields({
  projectId,
  draft,
  setDraft,
  errors,
  archived,
  saving,
  events,
  locations,
  worldviewsUnavailable,
}: {
  projectId: string;
  draft: TimelineEventDraft;
  setDraft: (draft: TimelineEventDraft) => void;
  errors: TimelineFieldErrors;
  archived: boolean;
  saving: boolean;
  events: NovelTimelineEvent[];
  locations: NovelWorldviewEntry[];
  /** 世界观辅助组不可用：地点已选值以 ID 短码回显，不静默清空（05 §3.2）。 */
  worldviewsUnavailable: boolean;
}) {
  const anchorOptions: SelectOption<string>[] = events.map((event) => ({
    value: event.id,
    label: event.title,
  }));
  const selectedLocationName = draft.locationId
    ? locations.find((entry) => entry.id === draft.locationId)?.name ??
      fallbackEntityLabel("地点", draft.locationId)
    : null;
  return (
    <div className="novel-timeline-fields novel-tlx-fields">
      <FormSection title="基础信息">
        <Field label="事件名称" htmlFor="timeline-event-title">
          <input
            id="timeline-event-title"
            className="novel-input"
            value={draft.title}
            disabled={archived || saving}
            aria-invalid={Boolean(errors.title)}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          {errors.title && <span className="novel-field-error">{errors.title}</span>}
          <p className="novel-tlx-field-hint">必填；不是章节标题</p>
        </Field>
        <Field label="事件简介" htmlFor="timeline-event-summary">
          <textarea
            id="timeline-event-summary"
            className="novel-textarea"
            rows={3}
            value={draft.summary}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, summary: event.target.value })}
          />
          {errors.summary && <span className="novel-field-error">{errors.summary}</span>}
          <p className="novel-tlx-field-hint">计划/事实摘要，不复制正文</p>
        </Field>
      </FormSection>
      <FormSection title="时间信息">
        <div className="novel-field-grid">
          <Field label="时间类型">
            <Select
              ariaLabel="时间类型"
              value={draft.timeKind}
              options={TIME_KIND_OPTIONS}
              disabled={archived || saving}
              onChange={(timeKind) => setDraft({ ...draft, timeKind })}
            />
          </Field>
          <Field label="时间精度">
            <Select
              ariaLabel="时间精度"
              value={draft.timePrecision}
              options={TIME_PRECISION_OPTIONS}
              disabled={archived || saving}
              onChange={(timePrecision) => setDraft({ ...draft, timePrecision })}
            />
          </Field>
          {(draft.timeKind === "absolute" || draft.timeKind === "interval") && (
            <Field
              label={draft.timeKind === "interval" ? "开始时间" : "发生时间"}
              htmlFor="timeline-start"
            >
              <input
                id="timeline-start"
                className="novel-input"
                value={draft.startValue}
                disabled={archived || saving}
                aria-invalid={Boolean(errors.startValue)}
                onChange={(event) => setDraft({ ...draft, startValue: event.target.value })}
              />
              {errors.startValue && <span className="novel-field-error">{errors.startValue}</span>}
              <p className="novel-tlx-field-hint">自由文本；可写「第三纪元 302 年春」</p>
            </Field>
          )}
          {draft.timeKind === "interval" && (
            <Field label="结束时间" htmlFor="timeline-end">
              <input
                id="timeline-end"
                className="novel-input"
                value={draft.endValue}
                disabled={archived || saving}
                aria-invalid={Boolean(errors.endValue)}
                onChange={(event) => setDraft({ ...draft, endValue: event.target.value })}
              />
              {errors.endValue && <span className="novel-field-error">{errors.endValue}</span>}
            </Field>
          )}
          {draft.timeKind === "relative" && (
            <>
              <Field label="锚点事件">
                <Select
                  ariaLabel="相对时间锚点"
                  value={draft.relativeAnchorEventId}
                  options={anchorOptions}
                  placeholder="选择锚点事件"
                  disabled={archived || saving}
                  onChange={(relativeAnchorEventId) =>
                    setDraft({ ...draft, relativeAnchorEventId: relativeAnchorEventId || null })
                  }
                />
                {errors.relativeAnchor && (
                  <span className="novel-field-error">{errors.relativeAnchor}</span>
                )}
                <p className="novel-tlx-field-hint">必须同项目；不能形成锚点循环</p>
              </Field>
              <Field label="相对偏移" htmlFor="timeline-offset">
                <input
                  id="timeline-offset"
                  className="novel-input"
                  value={draft.relativeOffset}
                  disabled={archived || saving}
                  aria-invalid={Boolean(errors.relativeOffset)}
                  onChange={(event) => setDraft({ ...draft, relativeOffset: event.target.value })}
                />
                {errors.relativeOffset && (
                  <span className="novel-field-error">{errors.relativeOffset}</span>
                )}
                <p className="novel-tlx-field-hint">例如「三天后」「战争结束前」</p>
              </Field>
            </>
          )}
          {(draft.timeKind === "absolute" || draft.timeKind === "relative") && (
            <Field label="历法 / 时间系统" htmlFor="timeline-calendar">
              <input
                id="timeline-calendar"
                className="novel-input"
                value={draft.calendarRef}
                disabled={archived || saving}
                onChange={(event) => setDraft({ ...draft, calendarRef: event.target.value })}
              />
          {errors.calendarRef && <span className="novel-field-error">{errors.calendarRef}</span>}
            </Field>
          )}
          <Field label="发生地点">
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
              searchAriaLabel="搜索事件地点"
            />
            <p className="novel-tlx-field-hint">
              {worldviewsUnavailable
                ? "世界观设定列表读取失败，已选地点保留；重试辅助数据后恢复候选列表。"
                : "只接受当前项目 kind=location 的条目"}
            </p>
          </Field>
          <Field label="事件状态">
            <Select
              ariaLabel="事件状态"
              value={draft.status}
              options={EVENT_STATUS_OPTIONS}
              disabled={archived || saving}
              onChange={(status) => setDraft({ ...draft, status })}
            />
          </Field>
        </div>
        {draft.timeKind === "unknown" && (
          <p className="novel-meta">
            未知时间允许保存；不会伪造日期，也不要求先补时间。之后可改为绝对/区间/相对时间。
          </p>
        )}
      </FormSection>
    </div>
  );
}

function TimelineLinks({
  projectId,
  selected,
  draftLinks,
  setDraftLinks,
  archived,
  saving,
  characters,
  worldviews,
  plotlines,
  nodes,
  refErrors,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  draftLinks: EventLinkDraft[];
  setDraftLinks: (links: EventLinkDraft[]) => void;
  archived: boolean;
  saving: boolean;
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  refErrors: TimelineRefErrors;
}) {
  const storyPlanningUnavailable =
    refErrors.storyPlanning !== null && plotlines.length === 0 && nodes.length === 0;
  const localGroups: Array<{
    type: "plotline" | "outline_node";
    label: string;
    items: Array<{ id: string; name: string }>;
  }> = [
    {
      type: "plotline",
      label: EVENT_LINK_ENTITY_LABELS.plotline,
      items: plotlines.map((item) => ({ id: item.id, name: item.name })),
    },
    {
      type: "outline_node",
      label: EVENT_LINK_ENTITY_LABELS.outline_node,
      items: nodes.map((item) => ({ id: item.id, name: item.title })),
    },
  ];

  const isSelected = (type: EventLinkDraft["entityType"], id: string) =>
    draftLinks.some((link) => link.entityType === type && link.entityId === id);

  function toggle(type: EventLinkDraft["entityType"], id: string) {
    setDraftLinks(
      isSelected(type, id)
        ? draftLinks.filter((link) => !(link.entityType === type && link.entityId === id))
        : [...draftLinks, { entityType: type, entityId: id, role: "", note: "" }],
    );
  }

  // 已选关联保留原始 ID：名称映射不可用（辅助失败 / 未加载 / 条目已删）时以 ID 短码回显，
  // 不静默清空、不编造名称（05 §3.2「已选关联保留」）。
  const selectedCharacters = draftLinks
    .filter((link) => link.entityType === "character")
    .map((link) => ({
      id: link.entityId,
      name:
        characters.find((item) => item.id === link.entityId)?.name ??
        fallbackEntityLabel(EVENT_LINK_ENTITY_LABELS.character, link.entityId),
    }));
  const selectedWorldviews = draftLinks
    .filter((link) => link.entityType === "worldview")
    .map((link) => {
      const entry = worldviews.find((item) => item.id === link.entityId);
      return {
        id: link.entityId,
        name: entry
          ? `${entry.name}（${WORLDVIEW_KIND_LABELS[entry.kind]}）`
          : fallbackEntityLabel(EVENT_LINK_ENTITY_LABELS.worldview, link.entityId),
      };
    });

  if (!selected) {
    return (
      <p className="novel-muted">先保存事件，再维护人物、地点、势力、剧情线和大纲节点关联。</p>
    );
  }

  return (
    <div className="novel-timeline-links">
      <p className="novel-meta">
        关联以独立行存储并由后端校验项目归属；可选角色/身份与备注字段由后端保留，当前界面先提供对象选择。
      </p>
      <FormSection title={`${EVENT_LINK_ENTITY_LABELS.character}（${selectedCharacters.length}）`}>
        {refErrors.characters && (
          <p className="novel-muted">
            人物列表读取失败：{refErrors.characters}；已选关联保留，重试辅助数据后恢复名称。
          </p>
        )}
        <CandidateMultiPicker
          projectId={projectId}
          source="character"
          kind={null}
          disabled={archived || saving}
          selected={selectedCharacters}
          onToggle={(row) => toggle("character", row.id)}
          searchPlaceholder="搜索人物…"
          searchAriaLabel="搜索参与人物"
          emptyHint="还没有关联人物；输入关键词搜索后添加。"
        />
      </FormSection>
      <FormSection title={`${EVENT_LINK_ENTITY_LABELS.worldview}（${selectedWorldviews.length}）`}>
        {refErrors.worldviews && (
          <p className="novel-muted">
            世界观设定读取失败：{refErrors.worldviews}；已选关联保留，重试辅助数据后恢复名称。
          </p>
        )}
        <CandidateMultiPicker
          projectId={projectId}
          source="worldview"
          kind={null}
          disabled={archived || saving}
          selected={selectedWorldviews}
          onToggle={(row) => toggle("worldview", row.id)}
          searchPlaceholder="搜索地点 / 组织 / 物品 / 能力 / 事件…"
          searchAriaLabel="搜索关联设定"
          emptyHint="还没有关联设定；输入关键词搜索后添加。"
        />
      </FormSection>
      {localGroups.map((group) => (
        <FormSection key={group.type} title={`${group.label}（${group.items.length}）`}>
          {group.items.length === 0 ? (
            storyPlanningUnavailable ? (
              <p className="novel-muted">
                剧情 / 大纲数据读取失败，暂不可用；时间线关联不受影响，重试辅助数据后恢复。
              </p>
            ) : (
              <p className="novel-muted">当前项目暂无可用{group.label}。</p>
            )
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

function TimelineRelations({
  projectId,
  selected,
  relations: incomingRows,
  events,
  archived,
  saving,
  refresh,
  onNotice,
  revision,
  readToken,
  onGuardChange,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  relations: NovelTimelineRelation[];
  events: NovelTimelineEvent[];
  archived: boolean;
  saving: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  revision: number | undefined;
  readToken: TimelineSnapshot;
  onGuardChange: (guard: TimelineGuardState | null) => void;
}) {
  const initialDraft = { target: "", relationType: "before" as RelationType, hard: false, note: "" };
  const form = useTimelineDraft({ scopeKey: `${projectId}:${selected?.id ?? "new"}:relation`, initialDraft, revision, archived, onGuardChange, onError: (message) => onNotice("error", message), refresh });
  const { target, relationType, hard, note } = form.draft;
  const setTarget = (target: string) => form.setDraft((s) => ({ ...s, target }));
  const setRelationType = (relationType: RelationType) => form.setDraft((s) => ({ ...s, relationType }));
  const setHard = (hard: boolean) => form.setDraft((s) => ({ ...s, hard }));
  const setNote = (note: string) => form.setDraft((s) => ({ ...s, note }));
  const [errors, setErrors] = useState<TimelineFieldErrors>({});
  const localSaving = form.saving;
  const error = form.error;
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const relations = incomingRows.filter((row) => !deletedIds.has(row.id));
  const [deleteTarget, setDeleteTarget] = useState<TimelineDeleteImpact | null>(null);
  const tokenRef = useRef(readToken); tokenRef.current = readToken;
  useEffect(() => { setDeleteTarget(null); }, [readToken]);
  const relationEventOptions: SelectOption<string>[] = events
    .filter((event) => event.id !== selected?.id)
    .map((event) => ({ value: event.id, label: event.title }));

  async function addRelation() {
    if (!selected || saving) return;
    const draft = { fromEventId: selected.id, toEventId: target, relationType, hardConstraint: hard, note };
    const validation = validateTimelineRelationDraft(draft);
    if (Object.keys(validation).length) { setErrors(validation); return; }
    setErrors({});
    await form.run((expected) => novelTimelineRelationSave(projectId, draft, null, expected), async (saved, accepted) => {
      if (saved.revision !== accepted) throw new Error("未取得保存后的时间线版本，请重新读取");
      form.acceptDraft(initialDraft, accepted); onNotice("ok", "事件关系已保存"); await refresh();
    });
  }
  async function removeRelation(id: string) {
    if (form.dirty || saving) return;
    const token = readToken;
    await form.run(() => novelTimelineDeleteImpact(projectId, "timeline-relation", id), (preview) => {
      if (tokenRef.current !== token) throw new Error("时间线已更新，请重新预览");
      requireTimelinePreview(preview, projectId, "timeline-relation", id, revision!); setDeleteTarget(preview);
    }, false);
  }
  async function confirmDelete() {
    if (!deleteTarget || form.dirty || saving) return;
    const preview = deleteTarget; setDeleteTarget(null);
    await form.run(() => novelTimelineRelationDelete(projectId, preview.target.id, preview.target.revision, preview.previewHash), async (_result, accepted) => {
      setDeletedIds((before) => new Set([...before, preview.target.id])); form.acceptDraft(initialDraft, accepted);
      onNotice("ok", "事件关系已删除"); await refresh();
    });
  }

  if (!selected) {
    return <p className="novel-muted">先保存事件，再建立早于/晚于/因果/依赖等关系。</p>;
  }

  return (
    <div className="novel-timeline-relations">
      <TimelineFormNotice {...form} onDiscard={form.discard} onReload={refresh} />
      <p className="novel-meta">
        关系有方向：本事件「早于」目标事件，或「晚于」目标事件。硬约束会参与循环校验；不确定时应使用软约束。
      </p>
      {error && <div className="novel-banner novel-banner-error" role="alert">{error}</div>}
      <FormSection title="已有关系">
        {relations.length === 0 ? (
          <p className="novel-muted">尚无关系。</p>
        ) : (
          <ul className="novel-timeline-relation-list">
            {relations.map((relation) => {
              const fromTitle =
                events.find((event) => event.id === relation.fromEventId)?.title ?? "未知事件";
              const toTitle =
                events.find((event) => event.id === relation.toEventId)?.title ?? "未知事件";
              const isCurrentFrom = relation.fromEventId === selected.id;
              return (
                <li key={relation.id}>
                  <span className="novel-timeline-relation-main">
                    <strong>{fromTitle}</strong>
                    <span>{RELATION_TYPE_LABELS[relation.relationType]}</span>
                    <strong>{toTitle}</strong>
                    {relation.hardConstraint && <span className="novel-status is-warn">硬约束</span>}
                    {!isCurrentFrom && <span className="novel-count">反向关系</span>}
                  </span>
                  {relation.note && <span className="novel-meta">{relation.note}</span>}
                  <button
                    type="button"
                    className="novel-icon-btn"
                    aria-label="删除事件关系"
                    data-tip="删除事件关系"
                    disabled={archived || saving || localSaving || form.conflict || form.missingVersion}
                    onClick={() => void removeRelation(relation.id)}
                  >
                    <Trash2 size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </FormSection>
      <FormSection title="新增关系">
        <div className="novel-field-grid">
          <Field label="目标事件">
            <Select
              ariaLabel="关系目标事件"
              value={target}
              options={relationEventOptions}
              placeholder="选择事件"
              disabled={archived || saving || localSaving}
              onChange={setTarget}
            />
            {errors.toEvent && <span className="novel-field-error">{errors.toEvent}</span>}
          </Field>
          <Field label="关系">
            <Select
              ariaLabel="关系类型"
              value={relationType}
              options={RELATION_TYPE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setRelationType}
            />
          </Field>
          <Field label="约束">
            <label className="novel-check-row">
              <input
                type="checkbox"
                checked={hard}
                disabled={archived || saving || localSaving}
                onChange={(event) => setHard(event.target.checked)}
              />
              <span>硬约束（参与循环校验）</span>
            </label>
          </Field>
          <Field label="备注" htmlFor="timeline-relation-note">
            <input
              id="timeline-relation-note"
              className="novel-input"
              value={note}
              disabled={archived || saving || localSaving}
              onChange={(event) => setNote(event.target.value)}
            />
            {errors.note && <span className="novel-field-error">{errors.note}</span>}
          </Field>
        </div>
        <div className="novel-form-actions">
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || saving || localSaving || form.conflict || form.missingVersion || !target}
            onClick={() => void addRelation()}
          >
            {localSaving ? "保存中…" : "添加关系"}
          </button>
        </div>
      </FormSection>
      <TimelineDeleteConfirm preview={deleteTarget} group="timeline-relation" onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />
    </div>
  );
}

function TimelinePresentations({
  projectId,
  selected,
  presentations: incomingRows,
  chapters,
  scenes,
  archived,
  saving,
  refresh,
  onNotice,
  revision,
  readToken,
  onGuardChange,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  presentations: NovelEventPresentation[];
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  archived: boolean;
  saving: boolean;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  revision: number | undefined;
  readToken: TimelineSnapshot;
  onGuardChange: (guard: TimelineGuardState | null) => void;
}) {
  const initialDraft = { chapterId: chapters[0]?.id ?? "", sceneId: "", order: 0, mode: "present" as PresentationMode, disclosure: "full" as DisclosureLevel, note: "" };
  const form = useTimelineDraft({ scopeKey: `${projectId}:${selected?.id ?? "new"}:presentation`, initialDraft, revision, archived, onGuardChange, onError: (message) => onNotice("error", message), refresh });
  const { chapterId, sceneId, order, mode, disclosure, note } = form.draft;
  const setChapterId = (chapterId: string) => form.setDraft((s) => ({ ...s, chapterId }));
  const setSceneId = (sceneId: string) => form.setDraft((s) => ({ ...s, sceneId }));
  const setOrder = (order: number) => form.setDraft((s) => ({ ...s, order }));
  const setMode = (mode: PresentationMode) => form.setDraft((s) => ({ ...s, mode }));
  const setDisclosure = (disclosure: DisclosureLevel) => form.setDraft((s) => ({ ...s, disclosure }));
  const setNote = (note: string) => form.setDraft((s) => ({ ...s, note }));
  const [errors, setErrors] = useState<TimelineFieldErrors>({});
  const localSaving = form.saving;
  const error = form.error;
  const [deletedIds, setDeletedIds] = useState<ReadonlySet<string>>(new Set());
  const presentations = incomingRows.filter((row) => !deletedIds.has(row.id));
  const [deleteTarget, setDeleteTarget] = useState<TimelineDeleteImpact | null>(null);
  const tokenRef = useRef(readToken); tokenRef.current = readToken;
  useEffect(() => { setDeleteTarget(null); }, [readToken]);
  const chapterOptions: SelectOption<string>[] = chapters.map((chapter) => ({
    value: chapter.id,
    label: chapter.title,
  }));
  const sceneOptions: SelectOption<string>[] = scenes
    .filter((scene) => scene.chapterId === chapterId)
    .map((scene) => ({ value: scene.id, label: scene.title }));

  async function addPresentation() {
    if (!selected || saving) return;
    const draft = { eventId: selected.id, chapterId, sceneId: sceneId || null, presentationOrder: Number(order), presentationMode: mode, disclosureLevel: disclosure, note };
    const validation = validatePresentationDraft(draft);
    if (Object.keys(validation).length) { setErrors(validation); return; }
    setErrors({});
    await form.run((expected) => novelEventPresentationSave(projectId, draft, null, expected), async (saved, accepted) => {
      if (saved.revision !== accepted) throw new Error("未取得保存后的时间线版本，请重新读取");
      form.acceptDraft(initialDraft, accepted); onNotice("ok", "叙事呈现已保存"); await refresh();
    });
  }
  async function removePresentation(id: string) {
    if (form.dirty || saving) return;
    const token = readToken;
    await form.run(() => novelTimelineDeleteImpact(projectId, "event-presentation", id), (preview) => {
      if (tokenRef.current !== token) throw new Error("时间线已更新，请重新预览");
      requireTimelinePreview(preview, projectId, "event-presentation", id, revision!); setDeleteTarget(preview);
    }, false);
  }
  async function confirmDelete() {
    if (!deleteTarget || form.dirty || saving) return;
    const preview = deleteTarget; setDeleteTarget(null);
    await form.run(() => novelEventPresentationDelete(projectId, preview.target.id, preview.target.revision, preview.previewHash), async (_result, accepted) => {
      setDeletedIds((before) => new Set([...before, preview.target.id])); form.acceptDraft(initialDraft, accepted);
      onNotice("ok", "叙事呈现已删除"); await refresh();
    });
  }

  if (!selected) {
    return <p className="novel-muted">先保存事件，再记录读者在哪个章节/场景获知它。</p>;
  }

  return (
    <div className="novel-timeline-presentations">
      <TimelineFormNotice {...form} onDiscard={form.discard} onReload={refresh} />
      <p className="novel-meta">
        呈现顺序是读者接触顺序，独立于故事时间；同一事件可以顺叙、回忆、伏笔、转述、梦境或复述。
      </p>
      {error && <div className="novel-banner novel-banner-error" role="alert">{error}</div>}
      <FormSection title="已有呈现">
        {presentations.length === 0 ? (
          <p className="novel-muted">尚未记录叙事呈现；事件仍可单独存在。</p>
        ) : (
          <ul className="novel-timeline-presentation-list">
            {presentations.map((presentation) => (
              <li key={presentation.id}>
                <span className="novel-timeline-presentation-main">
                  <strong>{chapterLabel(chapters, presentation.chapterId)}</strong>
                  <span>{sceneLabel(scenes, presentation.sceneId)}</span>
                  <span>顺序 {presentation.presentationOrder}</span>
                  <span>{PRESENTATION_MODE_LABELS[presentation.presentationMode]}</span>
                  <span>{DISCLOSURE_LEVEL_LABELS[presentation.disclosureLevel]}</span>
                </span>
                {presentation.note && <span className="novel-meta">{presentation.note}</span>}
                <button
                  type="button"
                  className="novel-icon-btn"
                  aria-label="删除叙事呈现"
                  data-tip="删除叙事呈现"
                  disabled={archived || saving || localSaving || form.conflict || form.missingVersion}
                  onClick={() => void removePresentation(presentation.id)}
                >
                  <Trash2 size={12} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </FormSection>
      <FormSection title="新增呈现">
        <div className="novel-field-grid">
          <Field label="章节">
            <Select
              ariaLabel="呈现章节"
              value={chapterId}
              options={chapterOptions}
              placeholder="选择章节"
              disabled={archived || saving || localSaving || chapters.length === 0}
              onChange={(id) => {
                setChapterId(id);
                setSceneId("");
              }}
            />
            {errors.chapter && <span className="novel-field-error">{errors.chapter}</span>}
          </Field>
          <Field label="场景（可空）">
            <Select
              ariaLabel="呈现场景"
              value={sceneId}
              options={sceneOptions}
              placeholder="章节级呈现，不指定场景"
              disabled={archived || saving || localSaving || !chapterId}
              onChange={setSceneId}
            />
          </Field>
          <Field label="叙事顺序" htmlFor="timeline-presentation-order">
            <input
              id="timeline-presentation-order"
              type="number"
              min={0}
              className="novel-input"
              value={order}
              disabled={archived || saving || localSaving}
              onChange={(event) => setOrder(Number(event.target.value))}
            />
            {errors.presentationOrder && (
              <span className="novel-field-error">{errors.presentationOrder}</span>
            )}
            <p className="novel-tlx-field-hint">读者接触顺序，不是故事时间</p>
          </Field>
          <Field label="呈现方式">
            <Select
              ariaLabel="呈现方式"
              value={mode}
              options={PRESENTATION_MODE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setMode}
            />
          </Field>
          <Field label="披露程度">
            <Select
              ariaLabel="披露程度"
              value={disclosure}
              options={DISCLOSURE_OPTIONS}
              disabled={archived || saving || localSaving}
              onChange={setDisclosure}
            />
          </Field>
          <Field label="备注" htmlFor="timeline-presentation-note">
            <input
              id="timeline-presentation-note"
              className="novel-input"
              value={note}
              disabled={archived || saving || localSaving}
              onChange={(event) => setNote(event.target.value)}
            />
            {errors.note && <span className="novel-field-error">{errors.note}</span>}
          </Field>
        </div>
        <div className="novel-form-actions">
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || saving || localSaving || form.conflict || form.missingVersion || chapters.length === 0}
            onClick={() => void addPresentation()}
          >
            {localSaving ? "保存中…" : "添加呈现"}
          </button>
        </div>
      </FormSection>
      <TimelineDeleteConfirm preview={deleteTarget} group="event-presentation" onCancel={() => setDeleteTarget(null)} onConfirm={() => void confirmDelete()} />
    </div>
  );
}

/** 详情页只读摘要轨：时间关系 / 参与方 / 出场记录，全部派生自已加载快照；编辑跳对应页签。 */
function TimelineDetailRail({
  selected,
  relations,
  presentations,
  links,
  events,
  characters,
  plotlines,
  worldviews,
  nodes,
  chapters,
  scenes,
  onJump,
}: {
  selected: NovelTimelineEvent;
  relations: NovelTimelineRelation[];
  presentations: NovelEventPresentation[];
  links: NovelEventLink[];
  events: NovelTimelineEvent[];
  characters: NovelCharacter[];
  plotlines: NovelPlotline[];
  worldviews: NovelWorldviewEntry[];
  nodes: NovelOutlineNode[];
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  onJump: (tab: DetailTab) => void;
}) {
  const peerEvent = (relation: NovelTimelineRelation) => {
    const peerId =
      relation.fromEventId === selected.id ? relation.toEventId : relation.fromEventId;
    return events.find((event) => event.id === peerId) ?? null;
  };

  function relationTag(relation: NovelTimelineRelation): { cls: string; label: string } {
    const out = relation.fromEventId === selected.id;
    switch (relation.relationType) {
      case "before":
        return out ? { cls: "is-after", label: "后续事件" } : { cls: "is-before", label: "前置事件" };
      case "after":
        return out ? { cls: "is-before", label: "前置事件" } : { cls: "is-after", label: "后续事件" };
      case "causes":
        return { cls: "is-other", label: out ? "导致" : "被导致" };
      case "caused_by":
        return { cls: "is-other", label: out ? "由…导致" : "导致" };
      default:
        return { cls: "is-other", label: RELATION_TYPE_LABELS[relation.relationType] };
    }
  }

  const linkGroups: Array<{
    key: string;
    label: string;
    icon: TlxIcon;
    items: Array<{ id: string; name: string }>;
  }> = [
    {
      key: "character",
      label: "人物",
      icon: Users,
      items: links
        .filter((link) => link.entityType === "character")
        .map((link) => ({
          id: link.entityId,
          name: characters.find((item) => item.id === link.entityId)?.name ?? "未知人物",
        })),
    },
    {
      key: "faction",
      label: "组织",
      icon: UsersRound,
      items: links
        .filter((link) => link.entityType === "worldview")
        .map((link) => worldviews.find((item) => item.id === link.entityId))
        .filter((entry) => entry?.kind === "faction")
        .map((entry) => ({ id: entry!.id, name: entry!.name })),
    },
    {
      key: "location",
      label: "地点",
      icon: MapPin,
      items: links
        .filter((link) => link.entityType === "worldview")
        .map((link) => worldviews.find((item) => item.id === link.entityId))
        .filter((entry) => entry?.kind === "location")
        .map((entry) => ({ id: entry!.id, name: entry!.name })),
    },
    {
      key: "plotline",
      label: "剧情线",
      icon: Route,
      items: links
        .filter((link) => link.entityType === "plotline")
        .map((link) => ({
          id: link.entityId,
          name: plotlines.find((item) => item.id === link.entityId)?.name ?? "未知剧情线",
        })),
    },
    {
      key: "outline_node",
      label: "大纲节点",
      icon: List,
      items: links
        .filter((link) => link.entityType === "outline_node")
        .map((link) => ({
          id: link.entityId,
          name: nodes.find((item) => item.id === link.entityId)?.title ?? "未知节点",
        })),
    },
  ];

  const summary = (names: string[]) =>
    names.length === 0 ? "暂无关联" : names.slice(0, 3).join("、") + (names.length > 3 ? "…" : "");
  // 已关联但类型不在摘要组内（如世界观条目）也会让 links 非空；这里只按摘要组统计，
  // 全部组为空时才给「去关联」引导，避免有数据却提示没有参与方。
  const linkedCount = linkGroups.reduce((sum, group) => sum + group.items.length, 0);

  return (
    <div className="novel-tlx-rail">
      <section className="novel-tlx-rail-card" aria-label="时间关系摘要">
        <header className="novel-tlx-rail-head">
          <span className="novel-tlx-rail-title">
            <Anchor size={14} aria-hidden /> 时间关系
          </span>
          <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("relations")}>
            管理 <ChevronRight size={12} aria-hidden />
          </button>
        </header>
        {relations.length === 0 ? (
          <p className="novel-tlx-rail-empty">尚未建立早于 / 晚于 / 因果等关系。</p>
        ) : (
          relations.map((relation) => {
            const peer = peerEvent(relation);
            const tag = relationTag(relation);
            return (
              <div key={relation.id} className="novel-tlx-rail-row">
                <span className={`novel-tlx-chain-tag ${tag.cls}`}>{tag.label}</span>
                <span className="novel-tlx-rail-row-main">
                  <strong>{peer?.title ?? "未知事件"}</strong>
                  <span>{peer ? eventTimeLabel(peer, null) : "—"}</span>
                </span>
              </div>
            );
          })
        )}
      </section>

      <section className="novel-tlx-rail-card" aria-label="参与方摘要">
        <header className="novel-tlx-rail-head">
          <span className="novel-tlx-rail-title">
            <Users size={14} aria-hidden /> 参与方
          </span>
          <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("links")}>
            管理 <ChevronRight size={12} aria-hidden />
          </button>
        </header>
        {linkedCount === 0 ? (
          <WorkspaceState
            kind="no-data"
            density="inline"
            title="该事件还没有参与方或关联"
            hint="可关联人物、组织、地点、剧情线与大纲节点；关联后再保存。"
            action={
              <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("links")}>
                去关联 <ChevronRight size={12} aria-hidden />
              </button>
            }
          />
        ) : (
          linkGroups.map((group) => {
            const Icon = group.icon;
            return (
              <div key={group.key} className="novel-tlx-rail-row">
                <Icon size={15} className="novel-tlx-rail-row-icon" aria-hidden />
                <span className="novel-tlx-rail-row-main">
                  <strong>{group.label}</strong>
                  <span>{summary(group.items.map((item) => item.name))}</span>
                </span>
                <span className="novel-tlx-rail-count">{group.items.length}</span>
              </div>
            );
          })
        )}
      </section>

      <section className="novel-tlx-rail-card" aria-label="出场记录摘要">
        <header className="novel-tlx-rail-head">
          <span className="novel-tlx-rail-title">
            <BookOpenText size={14} aria-hidden /> 出场记录（叙事呈现）
          </span>
          <button type="button" className="novel-tlx-rail-link" onClick={() => onJump("presentations")}>
            查看全部 <ChevronRight size={12} aria-hidden />
          </button>
        </header>
        {presentations.length === 0 ? (
          <p className="novel-tlx-rail-empty">尚未记录读者在哪个章节获知该事件。</p>
        ) : (
          presentations.map((presentation) => (
            <div key={presentation.id} className="novel-tlx-rail-row">
              <BookOpenText size={15} className="novel-tlx-rail-row-icon" aria-hidden />
              <span className="novel-tlx-rail-row-main">
                <strong>{chapterLabel(chapters, presentation.chapterId)}</strong>
                <span>
                  {sceneLabel(scenes, presentation.sceneId)} ·{" "}
                  {PRESENTATION_MODE_LABELS[presentation.presentationMode]} ·{" "}
                  {DISCLOSURE_LEVEL_LABELS[presentation.disclosureLevel]}
                </span>
              </span>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

/** 详情编辑：事件详情 / 时间关系 / 参与方 / 叙事呈现四个页签；关联等依赖已保存事件。 */
function TimelineDetail({
  projectId,
  selected,
  creating,
  draft,
  setDraft,
  archived,
  saving,
  saveError,
  onSave,
  onDelete,
  events,
  locations,
  chapters,
  scenes,
  characters,
  worldviews,
  plotlines,
  nodes,
  refErrors,
  snapshot,
  refresh,
  onNotice,
  editState,
  onGuardChange,
}: {
  projectId: string;
  selected: NovelTimelineEvent | null;
  creating: boolean;
  draft: TimelineEventDraft;
  setDraft: (draft: TimelineEventDraft) => void;
  archived: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  onDelete: () => void;
  events: NovelTimelineEvent[];
  locations: NovelWorldviewEntry[];
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  characters: NovelCharacter[];
  worldviews: NovelWorldviewEntry[];
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  refErrors: TimelineRefErrors;
  snapshot: TimelineSnapshot;
  refresh: () => Promise<void>;
  onNotice: CreativeModuleProps["onNotice"];
  editState: Pick<ReturnType<typeof useTimelineEditor>, "eventDirty" | "navigationLocked" | "conflict" | "missingVersion" | "behind" | "discardEventEdits">;
  onGuardChange: TimelineGuardChange;
}) {
  const [tab, setTab] = useState<DetailTab>("fields");
  const linksGuard = useCallback((guard: TimelineGuardState | null) => onGuardChange("links", guard), [onGuardChange]);
  const relationGuard = useCallback((guard: TimelineGuardState | null) => onGuardChange("relation", guard), [onGuardChange]);
  const presentationGuard = useCallback((guard: TimelineGuardState | null) => onGuardChange("presentation", guard), [onGuardChange]);
  const initialLinks = selected ? snapshot.eventLinks.filter((link) => link.eventId === selected.id).map(({ entityType, entityId, role, note }) => ({ entityType, entityId, role, note })) : [];
  const linksForm = useTimelineDraft({ scopeKey: `${projectId}:${selected?.id ?? "new"}:links`, initialDraft: initialLinks, revision: snapshot.timelineRevision, archived, onGuardChange: linksGuard, onError: (message) => onNotice("error", message), refresh });
  const links = linksForm.draft;
  const setLinks = (links: EventLinkDraft[]) => linksForm.setDraft(links);
  const linksSaving = linksForm.saving;
  const linksError = linksForm.error;
  useEffect(() => { setTab("fields"); }, [selected?.id]);

  const selectedRelations = selected
    ? snapshot.relations.filter(
        (relation) =>
          relation.fromEventId === selected.id || relation.toEventId === selected.id,
      )
    : [];
  const selectedPresentations = selected
    ? snapshot.presentations.filter((presentation) => presentation.eventId === selected.id)
    : [];

  async function saveLinks() {
    if (!selected || saving) return;
    await linksForm.run((expected) => novelTimelineEventLinksSet(projectId, selected.id, links, expected), async (rows, accepted) => {
      linksForm.acceptDraft(rows.map(({ entityType, entityId, role, note }) => ({ entityType, entityId, role, note })), accepted);
      onNotice("ok", "事件关联已保存"); await refresh();
    });
  }

  const detailTabs: Array<{ id: DetailTab; label: string; icon: TabIcon }> = [
    { id: "fields", label: "事件详情", icon: CalendarClock },
    { id: "relations", label: "时间关系", icon: Anchor },
    { id: "links", label: "参与方", icon: Users },
    { id: "presentations", label: "叙事呈现", icon: BookOpenText },
  ];

  return (
    <aside className="novel-timeline-detail novel-tlx-detail" aria-label="时间线事件详情">
      <header className="novel-tlx-detail-head">
        <div className="novel-tlx-detail-title-wrap">
          <div className="novel-tlx-detail-title-row">
            <h2>{creating ? "未命名事件" : selected?.title ?? "事件"}</h2>
            {selected && (
              <span className={`novel-tlx-detail-status ${statusTone(selected.status)}`}>
                {EVENT_STATUS_LABELS[selected.status]}
              </span>
            )}
          </div>
          <p className="novel-tlx-detail-sub">
            {creating ? "新建事件" : "事件详情 · 管理事件的时间、关联与叙事呈现"}
          </p>
        </div>
        {!creating && selected && (
          <button
            type="button"
            className="novel-icon-btn"
            aria-label="删除时间线事件"
            data-tip="删除时间线事件"
            disabled={archived || saving || editState.navigationLocked || editState.conflict || editState.missingVersion}
            onClick={onDelete}
          >
            <Trash2 size={13} />
          </button>
        )}
      </header>
      {saveError && <div className="novel-banner novel-banner-error" role="alert">{saveError}</div>}
      {!creating && selected && anchorChain(selected.id, events).length > 0 && (
        <div className="novel-timeline-anchor-chain">
          <Anchor size={12} />
          <span>
            相对锚点链：{anchorChain(selected.id, events).map((event) => event.title).join(" → ")}
          </span>
        </div>
      )}

      <SectionTabs
        items={detailTabs.map((item) => ({ id: item.id, label: item.label, icon: item.icon, disabled: editState.navigationLocked && item.id !== tab }))}
        activeId={tab}
        onChange={setTab}
        aria-label="事件详情页签"
        idPrefix="tlx-detail"
        size="sm"
      />

      <div className="novel-tlx-detail-body">
        <div
          id={`tlx-detail-panel-${tab}`}
          role="tabpanel"
          aria-labelledby={`tlx-detail-tab-${tab}`}
        >
        {tab === "fields" && (
          <>
            <TimelineFormNotice {...editState} saving={saving} onDiscard={editState.discardEventEdits} onReload={refresh} />
            <TimelineFields
              projectId={projectId}
              draft={draft}
              setDraft={setDraft}
              errors={validateTimelineEventDraft(draft, events)}
              archived={archived}
              saving={saving}
              events={events}
              locations={locations}
              worldviewsUnavailable={isTimelineRefUnavailable(refErrors, "worldviews", worldviews.length)}
            />
            <div className="novel-form-actions">
              <button
                type="button"
                className="novel-btn novel-btn-primary"
                disabled={archived || saving || editState.conflict || editState.missingVersion}
                onClick={onSave}
              >
                {saving ? "保存中…" : creating ? "创建事件" : "保存字段"}
              </button>
              {selected && (
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived || saving || linksSaving || linksForm.conflict || linksForm.missingVersion || editState.navigationLocked}
                  onClick={() => { if (!editState.navigationLocked) setTab("links"); }}
                >
                  去维护参与方
                </button>
              )}
            </div>
          </>
        )}

        {tab === "relations" && (
          <TimelineRelations
            revision={snapshot.timelineRevision}
            readToken={snapshot}
            onGuardChange={relationGuard}
            projectId={projectId}
            selected={selected}
            relations={selectedRelations}
            events={events}
            archived={archived}
            saving={saving}
            refresh={refresh}
            onNotice={onNotice}
          />
        )}

        {tab === "links" && (
          <>
            <TimelineFormNotice {...linksForm} onDiscard={linksForm.discard} onReload={refresh} />
            {linksError && (
              <div className="novel-banner novel-banner-error" role="alert">{linksError}</div>
            )}
            <TimelineLinks
              projectId={projectId}
              selected={selected}
              draftLinks={links}
              setDraftLinks={setLinks}
              archived={archived}
              saving={saving || linksSaving}
              characters={characters}
              worldviews={worldviews}
              plotlines={plotlines}
              nodes={nodes}
              refErrors={refErrors}
            />
            {selected && (
              <div className="novel-form-actions">
                <button
                  type="button"
                  className="novel-btn novel-btn-primary"
                  disabled={archived || saving || linksSaving || linksForm.conflict || linksForm.missingVersion}
                  onClick={() => void saveLinks()}
                >
                  {linksSaving ? "保存中…" : "保存关联"}
                </button>
              </div>
            )}
          </>
        )}

        {tab === "presentations" && (
          <TimelinePresentations
            revision={snapshot.timelineRevision}
            readToken={snapshot}
            onGuardChange={presentationGuard}
            projectId={projectId}
            selected={selected}
            presentations={selectedPresentations}
            chapters={chapters}
            scenes={scenes}
            archived={archived}
            saving={saving}
            refresh={refresh}
            onNotice={onNotice}
          />
        )}
        </div>

        {!creating && selected && (
          <TimelineDetailRail
            selected={selected}
            relations={selectedRelations}
            presentations={selectedPresentations}
            links={snapshot.eventLinks.filter((link) => link.eventId === selected.id)}
            events={events}
            characters={characters}
            plotlines={plotlines}
            worldviews={worldviews}
            nodes={nodes}
            chapters={chapters}
            scenes={scenes}
            onJump={(next) => { if (editState.navigationLocked) onNotice("error", "请先保存或放弃当前修改"); else setTab(next); }}
          />
        )}
      </div>
    </aside>
  );
}

function TimelinePanelSession({ projectId, archived, onNotice }: CreativeModuleProps) {
  const data = useTimelineData(projectId);
  const {
    chapters,
    characters,
    worldviews,
    characterTruncated,
    worldviewTruncated,
    scenes,
    plotlines,
    nodes,
    refErrors,
    refsLoading,
  } = data;
  const editor = useTimelineEditor({ projectId, snapshot: data.snapshot, archived, refresh: data.reload, onNotice });
  const { snapshot, selected, selectedId, creating, draft, setDraft, saving, saveError, deleteTarget, cancelDelete, selectEvent, startCreate, saveEvent, askDelete, deleteEvent } = editor;
  const locations = useMemo(() => worldviews.filter((entry) => entry.kind === "location"), [worldviews]);


  /**
   * P1 状态分支：首次加载中 / 首次失败 / 已就绪（空或内容）。
   * 关键约束：从未成功加载过时，`snapshot.events` 是空数组，但绝不能因此渲染
   * 「还没有时间线事件」——那会把读取失败误报成「数据库里没有事件」。
   * 页面级状态只由核心数据（时间线快照）决定；辅助数据失败走独立提示（05 §3.2）。
   */
  const phase = resolveTimelinePhase({
    loading: data.loading,
    loadError: data.loadError,
    loaded: data.loaded,
  });
  // 成功过之后的失败 = 刷新失败：保留旧快照，用过期提示而非清空。
  const staleError = phase === "ready" ? data.loadError : null;
  // 辅助数据故障：逐组独立表达，不升级为整页错误（05 §3.2 / §6.1）。
  // 文案按「失败组自身是否有旧数据可保留」区分：有旧数据 = 刷新失败（保留列表）；
  // 无旧数据 = 首次失败（暂不可用）。判定逻辑在 timelineData 纯函数，不在此堆叠。
  const failedRefs = failedTimelineRefGroups(refErrors);
  const failedRefHasData = failedRefGroupsHaveData(refErrors, {
    chapters,
    characters,
    worldviews,
    scenes,
    plotlines,
    nodes,
  });
  const refsRefreshingAfterFailure = refsLoading && failedRefs.length > 0;

  return (
    <section
      className="novel-planning-root novel-timeline-root novel-tlx-root"
      aria-label="故事时间线"
    >
      <PageHeader
        title="故事时间线"
        subtitle="按故事内时间组织事件顺序、参与方与叙事呈现；不确定的时间保留原始语义，不编造日期。"
        testId="timeline-header"
      />
      {archived && <ArchivedTimelineBanner />}
      {phase === "loading" && (
        <WorkspaceState
          kind="loading"
          title="正在读取时间线"
          hint="事件、时间关系、参与方与叙事呈现加载完成后显示。"
        />
      )}
      {phase === "error" && (
        <WorkspaceState
          kind="error"
          title="时间线读取失败"
          hint={`${data.loadError ?? "读取未返回可用数据"}。重试只重新读取，不会清空或改写任何事件。`}
          action={
            <button
              type="button"
              className="novel-btn"
              onClick={() => void data.reloadCore()}
            >
              重试加载
            </button>
          }
        />
      )}
      {phase === "ready" && (
        <>
          {/* 后台刷新中（06.1 状态表 #3）：保留旧数据，轻提示不打断操作 */}
          {!staleError && data.loading && data.loaded && (
            <WorkspaceState
              kind="refreshing"
              density="inline"
              className="novel-tlx-stale"
              title="正在更新时间线…"
              hint="已有事件保留；更新完成后自动替换。"
            />
          )}
          {staleError && (
            <WorkspaceState
              kind="stale-error"
              density="inline"
              className="novel-tlx-stale"
              title="刷新失败，正在显示上次读取的时间线"
              hint="已有事件未被清空；重新加载成功后才会替换。"
              action={
                <button
                  type="button"
                  className="novel-btn-ghost"
                  onClick={() => void data.reload()}
                >
                  重新加载
                </button>
              }
            />
          )}
          {failedRefs.length > 0 && (
            <WorkspaceState
              kind="stale-error"
              density="inline"
              className="novel-tlx-stale"
              title={
                refsRefreshingAfterFailure
                  ? "正在更新辅助数据…"
                  : failedRefHasData
                    ? "部分辅助数据更新失败，正在显示上次读取的列表"
                    : "部分辅助数据暂不可用"
              }
              hint={`${failedRefs.map((group) => TIMELINE_REF_GROUP_LABELS[group]).join("、")}读取失败（${
                failedRefs.map((group) => refErrors[group]).join("；")
              }）。时间线事件不受影响。`}
              action={
                <button
                  type="button"
                  className="novel-btn-ghost"
                  onClick={() => void data.reloadRefs()}
                >
                  重试辅助数据
                </button>
              }
            />
          )}
          <div className="novel-timeline-layout novel-tlx-layout">
            <TimelineBoard
              snapshot={snapshot}
              selectedId={selectedId}
              onSelect={selectEvent}
              onCreate={startCreate}
              chapters={chapters}
              characters={characters}
              plotlines={plotlines}
              worldviews={worldviews}
              characterTruncated={characterTruncated}
              worldviewTruncated={worldviewTruncated}
              refErrors={refErrors}
              archived={archived}
            />
            {(selected || creating) && (
              <TimelineDetail
                key={projectId}
                editState={editor}
                onGuardChange={editor.onGuardChange}
                projectId={projectId}
                selected={selected}
                creating={creating}
                draft={draft}
                setDraft={setDraft}
                archived={archived}
                saving={saving}
                saveError={saveError}
                onSave={() => void saveEvent()}
                onDelete={() => void askDelete()}
                events={snapshot.events}
                locations={locations}
                chapters={chapters}
                scenes={scenes}
                characters={characters}
                worldviews={worldviews}
                plotlines={plotlines}
                nodes={nodes}
                refErrors={refErrors}
                snapshot={snapshot}
                refresh={data.reload}
                onNotice={onNotice}
              />
            )}
            {!selected && !creating && snapshot.events.length > 0 && (
              <aside className="novel-timeline-detail novel-timeline-placeholder">
                <WorkspaceState
                  kind="no-selection"
                  title="选择一个事件查看详情"
                  hint="上方时间轴按剧情线 / 人物分组；选中事件后可编辑时间、关联参与方并记录叙事呈现。"
                />
              </aside>
            )}
          </div>
        </>
      )}
      <TimelineDeleteConfirm preview={deleteTarget} group="timeline-event" onCancel={cancelDelete} onConfirm={() => void deleteEvent()} />
    </section>
  );
}

export function TimelinePanel(props: CreativeModuleProps) { return <TimelinePanelSession key={props.projectId} {...props} />; }
