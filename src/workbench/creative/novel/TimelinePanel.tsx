//! 小说 Phase 2「故事时间线」模块：事件分组时间轴 / 并行泳道 / 列表 + 详情。
//!
//! 边界：
//! - 故事时间与叙事顺序是两套字段：事件保存时间表达，呈现记录读者在章节/场景
//!   中的接触顺序；本面板不会用呈现顺序改写事件时间。
//! - 不精确/未知时间不放到精确日期刻度；这里用「时间语义分组」而不是伪造坐标。
//! - 关系环、锚点链、项目归属由 Rust v103 事务校验；前端只做空值与组合提示。
//! - 归档项目只读；不显示没有真实调用链的按钮。

import { useCallback, useEffect, useMemo, useState, type ComponentType } from "react";
import {
  CalendarClock,
  BookOpenText,
  ChevronRight,
  List,
  MapPin,
  Route,
  Trash2,
  Anchor,
  Users,
  UsersRound,
} from "lucide-react";
import {
  PageHeader,
  SearchField,
  SectionTabs,
  Select,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import { novelTimelineEventLinksSet } from "./ipc";
import type { CreativeModuleProps } from "../types";
import { ObjectResearchControls, ObjectResearchHistory } from "./ObjectResearchControls";
import type {
  EventLinkDraft,
  EventStatus,
  NovelEventLink,
  NovelEventPresentation,
  NovelScenePlan,
  NovelTimelineEvent,
  NovelTimelineRelation,
  TimeKind,
  TimePrecision,
  TimelineEventDraft,
  TimelineFieldErrors,
} from "./timelineScene";
import {
  DISCLOSURE_LEVEL_LABELS,
  EVENT_LINK_ENTITY_LABELS,
  EVENT_STATUSES,
  EVENT_STATUS_LABELS,
  PRESENTATION_MODE_LABELS,
  RELATION_TYPE_LABELS,
  TIME_KINDS,
  TIME_KIND_LABELS,
  TIME_PRECISIONS,
  TIME_PRECISION_LABELS,
  anchorChain,
  eventTimeLabel,
  validateTimelineEventDraft,
} from "./timelineScene";
import {
  WORLDVIEW_KIND_LABELS,
  type NovelChapterSummary,
  type NovelCharacter,
  type NovelWorldviewEntry,
  type WorldviewKind,
} from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import { Field, FormSection, LoadError } from "./shared";
import { useTimelineEditor } from "./useTimelineEditor";
import { useTimelineDraft, type TimelineGuardState, type TimelineGuardChange } from "./useTimelineDraft";
import { TimelineFormNotice } from "./TimelineFormNotice";
import { TimelineDeleteConfirm } from "./TimelineDeleteConfirm";
import { TimelineRelations } from "./TimelineRelationEditor";
import { TimelinePresentations } from "./TimelinePresentationEditor";
import { TimelineContinuityReturn, useTimelineContinuityDetail, useTimelineContinuityNavigation, type TimelineContinuityLocation, type TimelineDetailTab } from "./useTimelineContinuityNavigation";
import {
  TIMELINE_REF_GROUP_LABELS,
  failedRefGroupsHaveData,
  failedTimelineRefGroups,
  fallbackEntityLabel,
  isTimelineRefUnavailable,
  resolveTimelinePhase,
  useTimelineData,
  type TimelineRefErrors,
  type TimelineSnapshot,
} from "./timelineData";
import { TimelineBoard } from "./TimelineBoard";
import { useCandidateSearch, candidateCountHint, type CandidateRow, type CandidateSource } from "./useTimelineCandidates";
import { buildTimelineChapterOptions, type VolumeLabelSource } from "./chapterLabels";
import "./timelineAxis.css";
import "./timelineCards.css";
import "./timeline.css";

type DetailTab = TimelineDetailTab;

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

function sceneLabel(scenes: NovelScenePlan[], id: string | null): string {
  if (!id) return "章节级（无场景）";
  return scenes.find((scene) => scene.id === id)?.title ?? `场景 ${id.slice(0, 8)}`;
}

/* ── 服务端候选搜索（人物 / 世界观）───────────────────────────────────
 * 首屏快照只作为「已选对象名回显」的解析缓存，不再被当作全量候选；候选本身
 * 走服务端关键词搜索，单页 50 条，禁止一次性拉全表。快速输入时按输入代次
 * 丢弃过期响应：晚到的旧结果不得覆盖新结果。
 */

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
  volumes,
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
  volumes: VolumeLabelSource[];
  scenes: NovelScenePlan[];
  onJump: (tab: DetailTab) => void;
}) {
  const chapterNames = useMemo(() => new Map(
    buildTimelineChapterOptions(chapters, volumes).map(item => [item.id, item.label]),
  ), [chapters, volumes]);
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
                <strong>{chapterNames.get(presentation.chapterId) ?? `章节 ${presentation.chapterId.slice(0, 8)}（名称未加载）`}</strong>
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
  chapterVolumes,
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
  location,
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
  chapterVolumes: VolumeLabelSource[];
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
  location: TimelineContinuityLocation;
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
  const detailRef = useTimelineContinuityDetail(location, tab, setTab);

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
    <aside ref={detailRef} className="novel-timeline-detail novel-tlx-detail" aria-label="时间线事件详情" data-timeline-event-id={selected?.id}>
      <header className="novel-tlx-detail-head">
        <div className="novel-tlx-detail-title-wrap">
          <div className="novel-tlx-detail-title-row">
            <h2 tabIndex={-1}>{creating ? "未命名事件" : selected?.title ?? "事件"}</h2>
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
      {!creating && selected && <ObjectResearchControls projectId={projectId} targetKind="timeline_event" targetId={selected.id}
        targetTitle={selected.title} disabled={archived || saving} onNotice={onNotice} />}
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
            <TimelineFormNotice {...editState} dirty={creating || editState.eventDirty} saving={saving} onDiscard={editState.discardEventEdits} onReload={refresh} />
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
            key={selected?.id ?? "new"}
            location={location}
            revision={snapshot.timelineRevision}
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
            key={selected?.id ?? "new"}
            location={location}
            revision={snapshot.timelineRevision}
            onGuardChange={presentationGuard}
            projectId={projectId}
            selected={selected}
            presentations={selectedPresentations}
            chapters={chapters}
            volumes={chapterVolumes}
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
            volumes={chapterVolumes}
            scenes={scenes}
            onJump={(next) => { if (editState.navigationLocked) onNotice("error", "请先保存或放弃当前修改"); else setTab(next); }}
          />
        )}
      </div>
    </aside>
  );
}

function TimelinePanelSession(props: CreativeModuleProps) {
  const { projectId, archived, onNotice } = props;
  const data = useTimelineData(projectId);
  const {
    chapters,
    chapterVolumes,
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
  const navigation = useTimelineContinuityNavigation(props, data, editor);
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
    <section className="novel-planning-root novel-timeline-root novel-tlx-root" aria-label="故事时间线">
      <PageHeader
        title="故事时间线"
        subtitle="按故事内时间组织事件顺序、参与方与叙事呈现；不确定的时间保留原始语义，不编造日期。"
        secondary={<ObjectResearchHistory projectId={projectId} targetKind="timeline_event" navigateTo={props.navigateTo} />}
        testId="timeline-header"
      />
      {archived && <ArchivedTimelineBanner />}
      <TimelineContinuityReturn onReturn={navigation.returnToFinding} blocked={editor.navigationLocked || editor.conflict || editor.creating} />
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
              projectId={projectId}
              navigationRequestId={navigation.activeLocation?.requestId}
              snapshot={snapshot}
              selectedId={selectedId}
              onSelect={selectEvent}
              onCreate={startCreate}
              chapters={chapters}
              chapterVolumes={chapterVolumes}
              chaptersLoaded={data.refsLoaded && !refErrors.chapters}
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
                location={navigation.activeLocation}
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
                chapterVolumes={chapterVolumes}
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
