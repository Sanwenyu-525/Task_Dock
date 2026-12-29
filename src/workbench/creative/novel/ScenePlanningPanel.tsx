//! 小说 Phase 2「场景规划」模块：章节内场景列表 + 计划字段 + 关联。
//!
//! 场景是计划单位，不是正文存储单位：正文仍只写 `novel_chapters.content`，
//! 场景摘要不会复制正文，也不保存字符 offset。章节允许零场景直接写作。
//!
//! 视觉口径（2026-11-27 原型校准）：三栏骨架 = 左栏章节/场景树、中栏场景详情、
//! 右栏关联与状态栏。原型中场景类型标签、镜头数、时长、情绪曲线、重要程度星级、
//! 章节结构进度条、完成度百分比、主题/重点描写等本地无字段，统一标「暂未提供」，
//! 不编造数字、不放假色块与进度条。

import { useMemo, useRef, useState } from "react";
import {
  Activity,
  BookOpen,
  FileText,
  Link2,
  PenLine,
  Plus,
  Shapes,
  Signal,
} from "lucide-react";
import { SceneTrashIcon } from "./SceneTrashIcon";
import {
  ConfirmDialog,
  EmptyState,
  SearchField,
  SectionTabs,
  Select,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { ObjectResearchControls, ObjectResearchHistory } from "./ObjectResearchControls";
import { candidateCountHint, useCandidateSearch, type CandidateRow, type CandidateSource } from "./useTimelineCandidates";
import { useSceneWorldviewLinks } from "./useSceneWorldviewLinks";
import {
  type NovelChapterSummary,
  type NovelCharacter,
  type NovelWorldviewEntry,
  type WorldviewKind,
} from "./types";
import { candidateRowLabel } from "./panelCandidateLabel";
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
  sceneChapterScenes,
  validateSceneDraft,
} from "./timelineScene";
import { Field, FormSection, LoadError } from "./shared";
import { useSceneEditor } from "./useSceneEditor";
import { useSceneData, SCENE_AUX_GROUPS, SCENE_AUX_GROUP_LABELS } from "./useSceneData";
import { ScenePlanningTree } from "./ScenePlanningTree";
import { SceneContentFields } from "./SceneContentFields";
import { useScenePlanningNavigation } from "./useScenePlanningNavigation";
import { SceneLinkedObjectGroup, type AsideLinkGroup } from "./SceneLinkedObjectGroup";
import { SceneReadonlyChip } from "./SceneReadonlyChip";
import { buildTimelineChapterOptions } from "./chapterLabels";
import { SceneDetailLocation } from "./SceneDetailLocation";
import { NovelChapterPicker } from "./NovelChapterPicker";
import { SceneMainFoot } from "./SceneMainFoot";
import { SceneEntityPicker } from "./SceneEntityPicker";
import { useSceneLayoutMode } from "./useSceneLayoutMode";
import "./sceneBoard.css";
import "./sceneBoardStage.css";

const SCENE_STATUS_OPTIONS: SelectOption<SceneStatus>[] = SCENE_STATUSES.map((status) => ({
  value: status,
  label: SCENE_STATUS_LABELS[status],
}));



function ArchivedSceneBanner() {
  return (
    <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，场景规划只读；恢复为进行中后才能新增、编辑、排序或删除。
    </div>
  );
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
            <SceneTrashIcon size={11} />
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
      {state.status === "ready" && state.truncated && (
        <button type="button" className="novel-btn-ghost" disabled={disabled || state.loadingMore} onClick={state.loadMore}>
          {state.loadingMore ? "正在加载…" : state.error ? "重试加载候选" : "加载更多候选"}
        </button>
      )}
      {state.status === "ready" && state.error && <p role="alert">加载后续候选失败：{state.error}</p>}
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
          <div className="novel-scb-field span2">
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
            <div className="novel-scb-field-control">
              <SceneReadonlyChip
                icon={BookOpen}
                text={chapter?.title ?? ""}
                empty={!chapter}
                tip={chapter?.title}
              />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">场景类型</span>
            <div className="novel-scb-field-control">
              <SceneReadonlyChip icon={Shapes} text="" empty />
            </div>
          </div>

          <div className="novel-scb-field">
            <span className="novel-scb-field-label">视角角色</span>
            <div className="novel-scb-field-control">
              {availability.characters ? (
                <SceneEntityPicker
                  projectId={projectId}
                  source="character"
                  kind={null}
                  disabled={archived || saving}
                  selectedId={draft.povCharacterId}
                  selectedName={selectedPovName}
                  onPick={(row) => setDraft({ ...draft, povCharacterId: row.id })}
                  onClear={() => setDraft({ ...draft, povCharacterId: null })}
                  placeholder="搜索 POV 人物…"
                  triggerAriaLabel="选择视角角色"
                  searchAriaLabel="搜索场景 POV 人物"
                  clearLabel="清除所选视角角色"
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
                <SceneEntityPicker
                  projectId={projectId}
                  source="worldview"
                  kind="location"
                  disabled={archived || saving}
                  selectedId={draft.locationId}
                  selectedName={selectedLocationName}
                  onPick={(row) => setDraft({ ...draft, locationId: row.id })}
                  onClear={() => setDraft({ ...draft, locationId: null })}
                  placeholder="搜索地点…"
                  triggerAriaLabel="选择场景地点"
                  searchAriaLabel="搜索场景地点"
                  clearLabel="清除所选地点"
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
            <label className="novel-scb-field-label" htmlFor="scene-story-time">时间定位</label>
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
            <label className="novel-scb-field-label" htmlFor="scene-target-words">预计字数</label>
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
            <div className="novel-scb-field-control">
              <SceneReadonlyChip
                icon={Activity}
                text={emotion}
                empty={!emotion}
                tip={emotion.length > 16 ? `情绪曲线：${emotion}` : undefined}
              />
            </div>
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
              <SceneReadonlyChip icon={Signal} text="" empty />
            </div>
          </div>
        </div>
      </section>

      <SceneContentFields
        draft={draft}
        setDraft={setDraft}
        disabled={archived || saving}
        preconditionsError={errors.preconditions}
      />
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
  worldviews,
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
  worldviews: ReturnType<typeof useSceneWorldviewLinks>;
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
    return <p className="novel-muted">先保存场景，再添加人物、世界观设定等关联。</p>;
  }

  return (
    <div className="novel-scb-card">
      <p className="novel-muted">
        在这里关联场景涉及的对象。主要发生地点在「场景信息」里选择，其他地点可以作为世界观设定添加。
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
      <FormSection title={`世界观设定（${worldviews.selected.length}）`}>
        <CandidateMultiPicker
          projectId={projectId}
          source="worldview"
          kind={null}
          disabled={archived || saving}
          selected={worldviews.selected}
          onToggle={(row) => {
            if (!isSelected("worldview", row.id)) worldviews.remember(row);
            toggle("worldview", row.id);
          }}
          searchPlaceholder="输入设定名称…"
          searchAriaLabel="搜索场景关联设定"
          emptyHint="尚未关联世界观设定。"
        />
        {worldviews.error && <LoadError message={worldviews.error} onRetry={worldviews.retry} />}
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

/* ── 右栏：场景上下文（章节 / 顺序 / 已有关联） ──────────────────────── */

function SceneAside({
  selected,
  links,
  events,
  chapter,
  characters,
  linkedWorldviews,
  savedLinks,
  navigateTo,
  navigationBlocked,
  plotlines,
  nodes,
  availability,
  sceneIndex,
  sceneCount,
  onOpenLinks,
}: {
  selected: NovelScenePlan | null;
  links: SceneLinkDraft[];
  events: NovelTimelineEvent[];
  chapter: NovelChapterSummary | null;
  characters: NovelCharacter[];
  linkedWorldviews: ReturnType<typeof useSceneWorldviewLinks>["selected"];
  savedLinks: NovelSceneLink[];
  navigateTo?: CreativeModuleProps["navigateTo"];
  navigationBlocked: boolean;
  plotlines: NovelPlotline[];
  nodes: NovelOutlineNode[];
  availability: SceneAuxAvailability;
  sceneIndex: number;
  sceneCount: number;
  onOpenLinks?: () => void;
}) {
  function itemsFor(type: SceneLinkDraft["entityType"], getName: (id: string) => string | undefined) {
    return links.filter(link => link.entityType === type).map(({ entityId }) => {
      const name = getName(entityId);
      return { id: entityId, name: name ?? `${SCENE_LINK_ENTITY_LABELS[type]} ${entityId.slice(0, 8)}`, readable: name !== undefined };
    });
  }

  const groups: AsideLinkGroup[] = [
    {
      type: "character",
      label: SCENE_LINK_ENTITY_LABELS.character,
      available: availability.characters,
      items: itemsFor("character", id => characters.find(item => item.id === id)?.name),
    },
    {
      type: "worldview",
      label: SCENE_LINK_ENTITY_LABELS.worldview,
      available: true,
      items: linkedWorldviews,
    },
    {
      type: "plotline",
      label: SCENE_LINK_ENTITY_LABELS.plotline,
      available: availability.plotlines,
      items: itemsFor("plotline", id => plotlines.find(item => item.id === id)?.name),
    },
    {
      type: "outline_node",
      label: SCENE_LINK_ENTITY_LABELS.outline_node,
      available: availability.nodes,
      items: itemsFor("outline_node", id => nodes.find(item => item.id === id && item.projectId === selected?.projectId)?.title),
    },
    {
      type: "timeline_event",
      label: SCENE_LINK_ENTITY_LABELS.timeline_event,
      available: availability.events,
      items: itemsFor("timeline_event", id => events.find(item => item.id === id)?.title),
    },
  ];

  const visibleGroups = groups.filter(group => !group.available || group.items.length > 0);
  const updated = selected ? formatSceneTime(selected.updatedAt) : null;
  const orderLabel =
    selected && sceneCount > 0 ? `第 ${sceneIndex + 1} / 共 ${sceneCount} 个场景` : null;

  const linkedCount = visibleGroups.reduce((total, group) => total + group.items.length, 0);

  return (
    <div className="novel-scb-aside-body">
      <header className="novel-scb-aside-head">
        <h2>场景上下文</h2>
      </header>
      <div className="novel-scb-aside-scroll">
        <section className="novel-scb-ctx-sec" aria-label="章节与顺序">
          <h3 className="novel-scb-ctx-title">
            <BookOpen size={14} /> 章节与顺序
          </h3>
          <div className="novel-scb-stats">
            <div className="novel-scb-stat">
              <span className="novel-scb-stat-label">所属章节</span>
              <span className="novel-scb-stat-value">{chapter?.title ?? <Placeholder />}</span>
            </div>
            <div className="novel-scb-stat">
              <span className="novel-scb-stat-label">本章字数</span>
              <span className="novel-scb-stat-value">
                {chapter ? `${chapter.wordCount.toLocaleString("zh-CN")} 字` : <Placeholder />}
              </span>
            </div>
            <div className="novel-scb-stat">
              <span className="novel-scb-stat-label">章节内顺序</span>
              <span className="novel-scb-stat-value">{orderLabel ?? <Placeholder />}</span>
            </div>
            <div className="novel-scb-stat">
              <span className="novel-scb-stat-label">更新时间</span>
              <span className="novel-scb-stat-value">{updated ?? <Placeholder />}</span>
            </div>
          </div>
        </section>

        <section className="novel-scb-ctx-sec" aria-label="场景关联">
          <h3 className="novel-scb-ctx-title">
            <Link2 size={14} /> 关联
            <span className="novel-scb-cnt">{linkedCount}</span>
          </h3>
          {visibleGroups.length === 0 ? (
            selected ? (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="尚无关联"
                action={onOpenLinks && <button type="button" className="novel-btn-ghost" onClick={onOpenLinks}>管理关联</button>}
              />
            ) : (
              // 还没保存场景时没有可管理的关联：用一句说明，不渲染「缺少前置」
              // 这类系统徽章，避免把正常的编辑前置条件显示成异常。
              <p className="novel-scb-aside-empty">保存场景后可添加关联；保存后可在「关联」页签维护人物、地点与剧情线。</p>
            )
          ) : visibleGroups.map(group => <SceneLinkedObjectGroup key={group.type} group={group} savedLinks={savedLinks}
            navigateTo={navigateTo} navigationBlocked={navigationBlocked} />)}
        </section>
      </div>
    </div>
  );
}

/* ── 面板主体 ──────────────────────────────────────────────────────── */

export function ScenePlanningPanel(props: CreativeModuleProps) {
  return <ScenePlanningContent key={props.projectId} {...props} />;
}

function ScenePlanningContent({
  projectId,
  archived,
  onNotice,
  switchModule,
  navigationRequest,
  onNavigationConsumed,
  navigateTo,
}: CreativeModuleProps) {
  const data = useSceneData(projectId);
  const editor = useSceneEditor({ projectId, data, archived, refresh: data.reload, onNotice });
  const { chapterId, selected, selectedId, creating, draft, links, setDraft, setLinks, saving, saveError,
    deleteTarget, deleteScene, selectScene, selectChapter, startCreate, saveScene, saveSceneLinks, moveScene } = editor;
  const linksSaving = saving;
  const linksError = null;
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"fields" | "links">("fields");
  const mainRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLElement>(null);
  const railTitleRef = useRef<HTMLHeadingElement>(null);
  const { ref: rootRef, mode } = useSceneLayoutMode<HTMLDivElement>();
  const [treeOpen, setTreeOpen] = useState(false);
  const [ctxOpen, setCtxOpen] = useState(false);
  const [treeOff, setTreeOff] = useState(false);
  const [ctxOff, setCtxOff] = useState(false);
  function openLinks() {
    setTab("links");
    mainRef.current?.querySelector<HTMLButtonElement>('[role="tab"][data-section-tab-id="links"]')?.focus();
  }
  const navigation = useScenePlanningNavigation({ projectId, data, editor, navigationRequest, onNavigationConsumed,
    navigateTo, onNotice, reveal: () => { setQuery(""); setTab("fields"); } });
  function jumpTo(target: HTMLElement | null | undefined) {
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest", behavior: "instant" });
  }
  function returnToSceneList() {
    // 筛选或分页可能隐藏当前场景；不修改目录状态，回到可见的标题。
    const current = railRef.current?.querySelector<HTMLButtonElement>('[data-scene-tree-id][aria-current="true"]');
    jumpTo(current && !current.disabled ? current : railTitleRef.current);
  }
  const chapterScenes = useMemo(() => sceneChapterScenes({ scenes: editor.scenes, links: data.links }, chapterId), [editor.scenes, data.links, chapterId]);
  const chapterOptions = useMemo(() => buildTimelineChapterOptions(data.chapters, data.volumes)
    .map(item => ({ value: item.id, label: item.label })), [data.chapters, data.volumes]);
  const scenesByChapter = useMemo(() => {
    const map = new Map<string, NovelScenePlan[]>();
    for (const row of editor.scenes) {
      const group = map.get(row.chapterId);
      if (group) group.push(row);
      else map.set(row.chapterId, [row]);
    }
    for (const rows of map.values()) rows.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    return map;
  }, [editor.scenes]);
  const chapter = data.chapters.find((item) => item.id === chapterId) ?? null;
  const locations = data.worldviews.filter((entry) => entry.kind === "location");
  const linkedWorldviews = useSceneWorldviewLinks(projectId, links, data.worldviews);
  const savedLinks = useMemo(() => data.links.filter(link =>
    link.projectId === projectId && link.sceneId === selectedId), [data.links, projectId, selectedId]);
  const returnToSource = navigation.returnToWorldview ?? navigation.returnToOutline ?? navigation.returnToFinding;
  const sourceLabel = navigation.returnToWorldview ? "世界观条目" : navigation.returnToOutline ? "大纲节点" : "连续性发现";

  const selectedIndex = chapterScenes.findIndex((scene) => scene.id === selectedId);
  const prevScene = selectedIndex > 0 ? chapterScenes[selectedIndex - 1] : null;
  const nextScene =
    selectedIndex >= 0 && selectedIndex < chapterScenes.length - 1
      ? chapterScenes[selectedIndex + 1]
      : null;
  const indexLabel = selectedIndex >= 0 ? `${selectedIndex + 1} / ${chapterScenes.length}` : null;

  const railDrawer = mode === "dualDrawer" || mode === "single";
  const ctxDrawer = mode !== "wide";

  const treeToggle = {
    expanded: railDrawer ? treeOpen : !treeOff,
    controls: "novel-scb-rail",
    label: railDrawer
      ? treeOpen ? "收起章节列表" : "展开章节列表"
      : treeOff ? "展开章节列表" : "收起章节列表",
    onClick: () => (railDrawer ? setTreeOpen((open) => !open) : setTreeOff((off) => !off)),
  };
  const ctxToggle = {
    expanded: ctxDrawer ? ctxOpen : !ctxOff,
    controls: "novel-scb-aside",
    label: ctxDrawer
      ? ctxOpen ? "收起场景上下文" : "展开场景上下文"
      : ctxOff ? "展开场景上下文" : "收起场景上下文",
    onClick: () => (ctxDrawer ? setCtxOpen((open) => !open) : setCtxOff((off) => !off)),
  };

  function closeDrawers() {
    setTreeOpen(false);
    setCtxOpen(false);
  }

  // 状态派生：核心决定页面级 loading / error；辅助失败只降级对应选择器与提示。
  const coreFirstLoading = data.coreLoading && !data.coreLoaded;
  const coreFirstError = !data.coreLoaded && !data.coreLoading && data.coreError !== null;
  const coreStale = data.coreLoaded && data.coreError !== null;
  // 已有数据时的后台刷新：旧内容保留，只叠加轻量刷新提示，不清空列表。
  const coreRefreshing = data.coreLoaded && data.coreLoading;
  const auxRefreshing = data.auxLoaded && data.auxLoading;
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

  const drawerOpen = (railDrawer && treeOpen) || (ctxDrawer && ctxOpen);

  return (
    <div
      ref={rootRef}
      className={`novel-scb-root${!railDrawer && treeOff ? " is-tree-off" : ""}${!ctxDrawer && ctxOff ? " is-ctx-off" : ""}`}
      data-layout={mode}
      onKeyDown={(event) => {
        if (event.key === "Escape") closeDrawers();
      }}
    >
      {archived && <ArchivedSceneBanner />}
      {returnToSource && <div className="novel-scb-actions">
        <button type="button" className="novel-btn-ghost" disabled={navigation.blocked} onClick={returnToSource}>返回{sourceLabel}</button>
        {navigation.blocked && <p className="novel-muted">先保存或放弃当前场景草稿，再返回{sourceLabel}。</p>}
      </div>}
      {data.coreLoaded && (editor.conflict || editor.missingVersion) && <div className="novel-banner novel-banner-error" role="alert">
        {editor.missingVersion ? "未取得场景版本，请重新加载后编辑。" : "场景或关联已变化，草稿已保留；请复制所需内容，重新读取后再保存。"}
        <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void data.reload()}>重新读取场景</button>
        <button type="button" className="novel-btn-ghost" disabled={saving} onClick={editor.discard}>放弃草稿并读取当前场景</button>
      </div>}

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

      {coreRefreshing && (
        <WorkspaceState
          kind="refreshing"
          density="inline"
          title="正在更新场景…"
          hint="已加载的场景保留；更新完成后自动替换。"
        />
      )}
      {auxRefreshing && (
        <WorkspaceState
          kind="refreshing"
          density="inline"
          title="正在更新章节、人物与关联…"
          hint="已加载的辅助列表保留；更新完成后自动替换。"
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
        chaptersUnavailable && !selected && !creating ? (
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
        ) : chaptersPending && !selected && !creating ? (
          <WorkspaceState
            kind="loading"
            title="正在读取章节列表"
            hint="场景快照已读取，章节列表加载完成后显示。"
          />
        ) : data.chapters.length === 0 && !selected && !creating ? (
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
            <aside
              ref={railRef}
              id="novel-scb-rail"
              className={`novel-scb-rail${railDrawer ? " is-drawer" : ""}${railDrawer && treeOpen ? " is-open" : ""}`}
              aria-label="章节与场景列表"
            >
              <div className="novel-scb-rail-head">
                <h2 ref={railTitleRef} className="novel-scb-rail-title" tabIndex={-1}><BookOpen size={14} aria-hidden="true" /> 章节列表</h2>
                <button
                  type="button"
                  className="novel-btn novel-btn-ghost novel-scb-rail-new"
                  disabled={editor.blocked || saving || !chapterId}
                  onClick={startCreate}
                >
                  <Plus size={13} /> 新建
                </button>
              </div>
              {(selected || creating) && (
                <button type="button" className="novel-btn-ghost novel-scb-narrow-jump"
                  onClick={() => jumpTo(navigation.titleRef.current)}>
                  查看场景详情
                </button>
              )}
              <div className="novel-scb-rail-research">
                <ObjectResearchHistory projectId={projectId} targetKind="scene" navigateTo={navigateTo} />
              </div>
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder="搜索章节或场景…"
                ariaLabel="搜索章节或场景"
                clearLabel="清除关键词"
              />
              <div className="novel-scb-count">
                <span>
                  共 {data.chapters.length} 章 · {editor.scenes.length} 个场景
                </span>
                <span className="novel-scb-count-note">切换章节不会改写正文。</span>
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
              <div className="novel-scb-anchor">
                <Field label="快速定位章节">
                  <NovelChapterPicker
                    ariaLabel="场景所属章节"
                    value={chapterId}
                    options={chapterOptions}
                    disabled={saving}
                    placeholder={data.auxErrors.chapters ? "章节列表暂不可用" : undefined}
                    onChange={(id) => selectChapter(id)}
                  />
                </Field>
                <p className="novel-scb-anchor-hint">长目录可先在这里跳转；下方章节目录仍是主入口，两者保持同步。</p>
              </div>
              <ScenePlanningTree
                revealRequestId={navigation.activeLocation?.requestId}
                revealSceneId={navigation.activeLocation?.target.sceneId}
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
                onDelete={(scene) => void editor.askDelete(scene)}
              />
            </aside>

            <section ref={mainRef} className="novel-scb-main" aria-label="场景详情" data-scene-id={selectedId ?? undefined}>
              {!selected && !creating ? (
                <div className="novel-scb-empty">
                  <EmptyState
                    size="lg"
                    className="novel-scb-empty-state"
                    icon={<FileText size={22} />}
                    title={data.scenes.length === 0 ? "还没有任何场景" : "本章还没有场景规划"}
                    hint={
                      archived
                        ? "项目已归档，此处仅供查看。"
                        : data.scenes.length === 0
                        ? "可以直接写正文；场景是可选拆解层，不会复制或覆盖正文。需要拆节奏时再建场景，不写场景也能完成章节。"
                        : "可以直接写正文；这一章还没有拆场景。新建后可在「关联」里挂人物、剧情线、大纲 Beat 与时间事件。"
                    }
                    action={!archived && (
                      <button
                        type="button"
                        className="novel-btn"
                        disabled={editor.blocked || saving}
                        onClick={startCreate}
                      >
                        新建场景
                      </button>
                    )}
                    testId="scene-empty"
                  >
                    {!archived && data.scenes.length === 0 && (
                      <div className="novel-scb-empty-guide">
                        <p className="novel-scb-empty-guide-title">场景规划从这里开始</p>
                        <ol className="novel-scb-empty-steps" aria-label="场景规划步骤">
                          <li>
                            <span className="novel-scb-step-no" aria-hidden="true">1</span>
                            <span>确认要拆解的章节（上方目录随时可切换）</span>
                          </li>
                          <li>
                            <span className="novel-scb-step-no" aria-hidden="true">2</span>
                            <span>创建场景，起一个能识别场次的名字</span>
                          </li>
                          <li>
                            <span className="novel-scb-step-no" aria-hidden="true">3</span>
                            <span>填写场景目标、冲突与结局</span>
                          </li>
                          <li>
                            <span className="novel-scb-step-no" aria-hidden="true">4</span>
                            <span>关联人物、地点与剧情线</span>
                          </li>
                          <li>
                            <span className="novel-scb-step-no" aria-hidden="true">5</span>
                            <span>按场景顺序组织本章，再回正文写作</span>
                          </li>
                        </ol>
                        <p className="novel-scb-empty-note">
                          场景只承载规划信息；人物、剧情线、大纲 Beat 和时间事件都来自各自模块的真实数据。
                        </p>
                      </div>
                    )}
                  </EmptyState>
                </div>
              ) : (
                <>
                  <SceneDetailLocation editor={editor} data={data} navigation={navigation} chapterOptions={chapterOptions}
                    prevScene={prevScene} nextScene={nextScene} onMoved={() => setQuery("")}
                    indexLabel={indexLabel} treeToggle={treeToggle} ctxToggle={ctxToggle} />

                  <div className="novel-scb-document">
                  <section className="novel-scb-hero">
                    <div className="novel-scb-hero-main">
                      {creating && <p className="novel-muted">新建场景</p>}
                      <div className="novel-scb-hero-heading">
                        <h2 className="novel-scb-hero-title" ref={navigation.titleRef} tabIndex={-1}>
                          {creating ? "未命名场景" : selected?.title ?? "场景"}
                        </h2>
                        <span className="novel-scb-tag is-accent">
                          {SCENE_STATUS_LABELS[draft.status]}
                        </span>
                      </div>
                      {draft.summary.trim() && <p className="novel-scb-hero-summary">{draft.summary.trim()}</p>}
                      <button type="button" className="novel-btn-ghost novel-scb-narrow-jump" onClick={returnToSceneList}>
                        返回场景列表
                      </button>
                    </div>
                  </section>
                  <div className="novel-scb-detail-toolbar">
                    <SectionTabs
                      items={[
                        { id: "fields" as const, label: "场景信息" },
                        { id: "links" as const, label: "关联" },
                      ]}
                      activeId={tab}
                      onChange={setTab}
                      aria-label="场景详情页签"
                      idPrefix="scene"
                    />
                    {!creating && selected && <ObjectResearchControls projectId={projectId} targetKind="scene" targetId={selected.id}
                      targetTitle={selected.title} disabled={archived || saving} onNotice={onNotice} />}
                  </div>

                  {saveError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {saveError}
                      {!editor.conflict && !editor.missingVersion && <button type="button" className="novel-btn-ghost" disabled={saving} onClick={() => void data.reload()}>重新读取场景</button>}
                    </div>
                  )}
                  {linksError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {linksError}
                    </div>
                  )}

                  {tab === "fields" ? (
                    <div
                      id="scene-panel-fields"
                      role="tabpanel"
                      aria-labelledby="scene-tab-fields"
                      className="novel-scb-tabpanel"
                    >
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
                    </div>
                  ) : (
                    <div
                      id="scene-panel-links"
                      role="tabpanel"
                      aria-labelledby="scene-tab-links"
                      className="novel-scb-tabpanel"
                    >
                      <SceneLinks
                        projectId={projectId}
                        selected={selected}
                        draftLinks={links}
                        setDraftLinks={setLinks}
                        archived={archived}
                        saving={saving || linksSaving}
                        characters={data.characters}
                        worldviews={linkedWorldviews}
                        plotlines={data.plotlines}
                        nodes={data.nodes}
                        events={data.events}
                        availability={availability}
                      />
                    </div>
                  )}
                  </div>
                  <SceneMainFoot
                    saving={saving}
                    dirty={editor.dirty}
                    primaryLabel={
                      tab === "fields"
                        ? saving
                          ? "保存中…"
                          : creating
                            ? "创建场景"
                            : "保存场景"
                        : linksSaving
                          ? "保存中…"
                          : "保存关联"
                    }
                    primaryDisabled={
                      tab === "fields"
                        ? editor.blocked || saving || !draft.chapterId
                        : editor.blocked || saving || linksSaving
                    }
                    onPrimary={tab === "fields" ? () => void saveScene() : () => void saveSceneLinks()}
                    secondaryLabel={tab === "fields" && selected && !creating ? "维护关联" : undefined}
                    onSecondary={() => setTab("links")}
                  />
                </>
              )}
            </section>

            <aside
              id="novel-scb-aside"
              className={`novel-scb-aside${ctxDrawer ? " is-drawer" : ""}${ctxDrawer && ctxOpen ? " is-open" : ""}`}
              aria-label="场景上下文"
            >
              <SceneAside
                selected={selected}
                links={links}
                events={data.events}
                chapter={chapter}
                characters={data.characters}
                linkedWorldviews={linkedWorldviews.selected}
                savedLinks={savedLinks}
                navigateTo={navigateTo}
                navigationBlocked={navigation.blocked || data.coreLoading || Boolean(data.coreError)}
                plotlines={data.plotlines}
                nodes={data.nodes}
                availability={availability}
                sceneIndex={selectedIndex}
                sceneCount={chapterScenes.length}
                onOpenLinks={selected && !creating && !archived && tab !== "links" ? openLinks : undefined}
              />
              {selected && !creating && (
                <div className="novel-scb-ctx-foot">
                  <button
                    type="button"
                    className="novel-btn novel-btn-ghost is-danger"
                    disabled={editor.blocked || saving}
                    onClick={() => void editor.askDelete(selected)}
                  >
                    <SceneTrashIcon size={13} /> 删除场景
                  </button>
                </div>
              )}
            </aside>
          </div>
        )
      )}
      {drawerOpen && <div className="novel-scb-scrim" onClick={closeDrawers} aria-hidden="true" />}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除场景？"
        danger
        confirmLabel="删除场景"
        detail={
          deleteTarget
            ? `“${deleteTarget.target.title}”及 ${deleteTarget.impact.sceneLinksRemoved} 条关联会删除；${deleteTarget.impact.presentationsDetached} 条叙事呈现、${deleteTarget.impact.arcNodesDetached} 个弧光节点、${deleteTarget.impact.relationStagesDetached} 个关系阶段、${deleteTarget.impact.reviewIssuesDetached} 个审校问题、${deleteTarget.impact.findingsDetached} 个连续性结果将解除场景定位。另保留 ${deleteTarget.impact.weakThreadLinksPreserved} 条线索弱关联、${deleteTarget.impact.weakFindingsPreserved} 个连续性弱目标、${deleteTarget.impact.weakEvidencePreserved} 条证据和 ${deleteTarget.impact.weakRunsPreserved} 条历史运行，场景目标将失效。正文、事件和历史文字保留。${(deleteTarget.impact.objectResearchPreserved ?? 0) > 0 ? `另有 ${deleteTarget.impact.objectResearchPreserved} 条调研记录保留，可从场景调研历史回看。` : ""}`
            : undefined
        }
        onCancel={editor.cancelDelete}
        onConfirm={() => void deleteScene()}
      />
    </div>
  );
}
