//! 小说 Phase 3「人物弧光 / 关系阶段」模块。
//!
//! 弧光是人物档案之上的变化轨迹，不复制人物身份；关系阶段是关系主表之上的历史
//! 快照，方向由主表决定。两者都只读写 v106 领域命令，章节/场景/事件/大纲节点
//! 只作弱引用，目标删除后节点文字仍保留。
//!
//! 2026-11-29 UI 治理：
//! - 左栏人物/弧光选择，右栏成长轨迹为主体（成长阶段 → 关键事件时间线），
//!   不再把编辑表单和节点列表塞进一张放大卡片；
//! - 弧光快照（arc_snapshot）是核心读取，关系/章节/场景/时间线/故事企划各自
//!   allSettled 结算，单组失败只降级对应选择器，不拖垮整页；
//! - 空态按「未创建 / 未选人物 / 无结果 / 失败」区分，不用「暂无内容」兜底。

import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { GitBranch, Plus, Trash2 } from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  PageHeader,
  SearchField,
  SectionTabs,
  Select,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import {
  novelCharacterArcDelete,
  novelCharacterArcNodeDelete,
  novelCharacterArcNodeSave,
  novelCharacterArcSave,
  novelCharacterList,
  novelRelationStageDelete,
  novelRelationStageSave,
} from "./ipc";
import type { NovelCharacter } from "./types";
import type {
  ArcFieldErrors,
  ArcNodeKind,
  CharacterArcDraft,
  CharacterArcNodeDraft,
  NovelCharacterArc,
  NovelCharacterArcNode,
  NovelRelationStage,
  RelationStageDraft,
  StageRelationType,
} from "./arcsThreads";
import {
  ARC_NODE_KINDS,
  ARC_NODE_KIND_LABELS,
  ARC_STATUSES,
  ARC_STATUS_LABELS,
  STAGE_RELATION_TYPES,
  STAGE_RELATION_TYPE_LABELS,
  arcDraftFrom,
  arcNodeDraftFrom,
  emptyArcDraft,
  emptyArcNodeDraft,
  emptyStageDraft,
  stageDraftFrom,
  validateArcDraft,
  validateArcNodeDraft,
  validateStageDraft,
} from "./arcsThreads";
import { Field, FormSection, LoadError, errorText } from "./shared";
import "./arcThreads.css";

const ARC_STATUS_OPTIONS: SelectOption<ArcStatus>[] = ARC_STATUSES.map((status) => ({
  value: status,
  label: ARC_STATUS_LABELS[status],
}));
type ArcStatus = (typeof ARC_STATUSES)[number];
const NODE_KIND_OPTIONS: SelectOption<ArcNodeKind>[] = ARC_NODE_KINDS.map((kind) => ({
  value: kind,
  label: ARC_NODE_KIND_LABELS[kind],
}));
const STAGE_TYPE_OPTIONS: SelectOption<StageRelationType>[] = STAGE_RELATION_TYPES.map((type) => ({
  value: type,
  label: STAGE_RELATION_TYPE_LABELS[type],
}));

import { useArcData, type ArcDataState } from "./useArcData";
import { useArcWriteSession, requireArcRevision } from "./useArcWriteSession";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
const ARC_OPERATION_KINDS = ["novel.character_arc", "novel.character_arc_node", "novel.relation_stage", "novel.character_relation", "novel.character", "novel.chapter", "novel.volume", "novel.outline", "novel.timeline", "novel.scene"];

/** 人物候选单页条数：超过即提示继续输入关键词，不一次性铺开全量目录。 */
const CHARACTER_CANDIDATE_LIMIT = 50;
/** 服务端搜索防抖：连续输入只发最后一次。 */
const SEARCH_DEBOUNCE_MS = 300;

interface CharacterCandidateState {
  status: "idle" | "loading" | "ready" | "error";
  items: NovelCharacter[];
  total: number;
  truncated: boolean;
  error: string | null;
}

const IDLE_CANDIDATES: CharacterCandidateState = {
  status: "idle",
  items: [],
  total: 0,
  truncated: false,
  error: null,
};

/**
 * 人物选择器的服务端候选搜索：
 * - 不预加载全量目录，输入关键词后才按姓名 / 别名 / 标签检索；
 * - 每次请求带独立代次序号，快速输入时旧响应不得覆盖新结果；
 * - 已选中但不在当前候选里的人物由调用方按快照姓名回显，不因过滤清空。
 */
function useCharacterSearch(projectId: string) {
  const [keyword, setKeyword] = useState("");
  const [state, setState] = useState<CharacterCandidateState>(IDLE_CANDIDATES);
  const [retryTick, setRetryTick] = useState(0);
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
    const trimmed = keyword.trim();
    if (!trimmed) {
      seqRef.current += 1;
      setState(IDLE_CANDIDATES);
      return;
    }
    const timer = setTimeout(async () => {
      const token = ++seqRef.current;
      setState((prev) => ({ ...prev, status: "loading", error: null }));
      try {
        const result = await novelCharacterList(projectId, trimmed, {
          limit: CHARACTER_CANDIDATE_LIMIT,
        });
        if (!mountedRef.current || token !== seqRef.current) return;
        const rows = result.characters ?? [];
        const total = result.total ?? rows.length;
        setState({
          status: "ready",
          items: rows,
          total,
          truncated:
            rows.length >= CHARACTER_CANDIDATE_LIMIT || result.truncated || total > rows.length,
          error: null,
        });
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setState({
          status: "error",
          items: [],
          total: 0,
          truncated: false,
          error: errorText(error),
        });
      }
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [keyword, projectId, retryTick]);

  return {
    keyword,
    setKeyword,
    state,
    retry: () => setRetryTick((tick) => tick + 1),
  };
}

/** 同结构草稿是否一致：只用于未保存离开保护，不做字段级 diff 展示。 */
function sameDraft(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 当前值不在选项里时补一条只读回显，避免辅助数据失败后下拉显示空白。 */
function withCurrentOption<T extends string>(
  options: Array<SelectOption<T>>,
  value: T | null,
  label: string | undefined,
): Array<SelectOption<T>> {
  if (!value || !label || options.some((option) => option.value === value)) return options;
  return [{ value, label }, ...options];
}

function RetryButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" className="novel-btn novel-btn-ghost" disabled={disabled} onClick={onClick}>
      重试
    </button>
  );
}

/** 辅助数据失败的行内说明：语义为 stale-error（保留已加载数据）。 */
function AuxDegradedNote({
  label,
  message,
  onRetry,
  stale,
}: {
  label: string;
  message: string;
  onRetry: () => void;
  stale: boolean;
}) {
  return (
    <WorkspaceState
      kind={stale ? "stale-error" : "error"}
      density="inline"
      title={`${label}读取失败`}
      hint={stale ? `${message} 正在显示上次加载的数据。` : message}
      action={<RetryButton onClick={onRetry} />}
    />
  );
}

function ArcFields({
  draft,
  setDraft,
  archived,
  saving,
  errors,
}: {
  draft: CharacterArcDraft;
  setDraft: (draft: CharacterArcDraft) => void;
  archived: boolean;
  saving: boolean;
  errors: ArcFieldErrors;
}) {
  return (
    <>
      <div className="novel-field-grid">
        <Field label="弧光名称" htmlFor="arc-title" hint="必填；同一人物可有多条">
          <input
            id="arc-title"
            className="novel-input"
            value={draft.title}
            disabled={archived || saving}
            aria-invalid={Boolean(errors.title)}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          {errors.title && <span className="novel-field-error">{errors.title}</span>}
        </Field>
        <Field label="弧光状态">
          <Select
            ariaLabel="弧光状态"
            value={draft.status}
            options={ARC_STATUS_OPTIONS}
            disabled={archived || saving}
            onChange={(status) => setDraft({ ...draft, status })}
          />
        </Field>
        <Field label="排序" htmlFor="arc-sort">
          <input
            id="arc-sort"
            type="number"
            min={0}
            max={1000000}
            className="novel-input"
            value={draft.sortOrder}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })}
          />
        </Field>
      </div>
      <Field label="弧光概述" htmlFor="arc-premise">
        <textarea
          id="arc-premise"
          className="novel-textarea"
          rows={2}
          value={draft.premise}
          disabled={archived || saving}
          onChange={(event) => setDraft({ ...draft, premise: event.target.value })}
        />
      </Field>
      <div className="novel-field-grid">
        <Field label="初始信念" htmlFor="arc-belief">
          <input
            id="arc-belief"
            className="novel-input"
            value={draft.initialBelief}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, initialBelief: event.target.value })}
          />
        </Field>
        <Field label="初始目标" htmlFor="arc-goal">
          <input
            id="arc-goal"
            className="novel-input"
            value={draft.initialGoal}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, initialGoal: event.target.value })}
          />
        </Field>
        <Field label="内在缺陷" htmlFor="arc-flaw">
          <input
            id="arc-flaw"
            className="novel-input"
            value={draft.innerFlaw}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, innerFlaw: event.target.value })}
          />
        </Field>
        <Field label="关键挑战" htmlFor="arc-challenge">
          <input
            id="arc-challenge"
            className="novel-input"
            value={draft.keyChallenge}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, keyChallenge: event.target.value })}
          />
        </Field>
        <Field label="终局状态" htmlFor="arc-final">
          <input
            id="arc-final"
            className="novel-input"
            value={draft.finalState}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, finalState: event.target.value })}
          />
        </Field>
      </div>
    </>
  );
}

function NodeEditor({
  selectedArc,
  nodes,
  nodeTarget,
  setNodeTarget,
  draft,
  setDraft,
  data,
  archived,
  saving,
  onSave,
  onDelete,
}: {
  selectedArc: NovelCharacterArc;
  nodes: NovelCharacterArcNode[];
  nodeTarget: "new" | string | null;
  setNodeTarget: (value: "new" | string | null) => void;
  draft: CharacterArcNodeDraft;
  setDraft: (draft: CharacterArcNodeDraft) => void;
  data: ArcDataState;
  archived: boolean;
  saving: boolean;
  onSave: () => void;
  onDelete: (node: NovelCharacterArcNode) => void;
}) {
  const currentNode =
    nodeTarget && nodeTarget !== "new" ? nodes.find((node) => node.id === nodeTarget) ?? null : null;
  const chapterOptions = useMemo(
    () =>
      withCurrentOption(
        data.chapters.map((item) => ({ value: item.id, label: item.title })),
        draft.chapterId,
        currentNode?.chapterTitle,
      ),
    [data.chapters, draft.chapterId, currentNode?.chapterTitle],
  );
  const sceneOptions = useMemo(
    () =>
      withCurrentOption(
        data.scenes.map((item) => ({
          value: item.id,
          label: `${item.title}（${
            data.chapters.find((chapter) => chapter.id === item.chapterId)?.title ?? "未归章"
          }）`,
        })),
        draft.sceneId,
        currentNode?.sceneTitle,
      ),
    [data.scenes, data.chapters, draft.sceneId, currentNode?.sceneTitle],
  );
  const eventOptions = useMemo(
    () =>
      withCurrentOption(
        data.events.map((item) => ({ value: item.id, label: item.title })),
        draft.timelineEventId,
        currentNode?.timelineEventTitle,
      ),
    [data.events, draft.timelineEventId, currentNode?.timelineEventTitle],
  );
  const outlineOptions = useMemo(
    () =>
      withCurrentOption(
        data.outlineNodes.map((item) => ({ value: item.id, label: item.title })),
        draft.outlineNodeId,
        currentNode?.outlineNodeTitle,
      ),
    [data.outlineNodes, draft.outlineNodeId, currentNode?.outlineNodeTitle],
  );
  const errors = validateArcNodeDraft(draft);
  const chapterBroken = Boolean(data.auxErrors.chapters);
  const sceneBroken = Boolean(data.auxErrors.scenes);
  const eventBroken = Boolean(data.auxErrors.events);
  const planningBroken = Boolean(data.auxErrors.planning);
  const auxBroken = chapterBroken || sceneBroken || eventBroken || planningBroken;
  const auxLabel = [
    chapterBroken ? "章节" : null,
    sceneBroken ? "场景" : null,
    eventBroken ? "时间事件" : null,
    planningBroken ? "大纲" : null,
  ]
    .filter(Boolean)
    .join(" / ");

  return (
    <section className="novel-arc-node-editor" aria-label="弧光节点">
      <header className="novel-arc-section-head">
        <div>
          <h4>{nodeTarget === "new" ? "新增节点" : "编辑节点"}</h4>
          <p className="novel-meta">节点可关联章节/场景/事件/大纲 Beat；目标删除只保留文字。</p>
        </div>
        <div className="novel-arc-section-actions">
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || saving}
            onClick={onSave}
          >
            {saving ? "保存中…" : "保存节点"}
          </button>
          <button type="button" className="novel-btn" disabled={saving} onClick={() => setNodeTarget(null)}>
            收起
          </button>
        </div>
      </header>
      {auxBroken && (
        <div className="novel-arc-aux-note" role="status">
          <span>{`${auxLabel} 列表读取失败，对应选择器暂时只能回显已保存项。`}</span>
          <RetryButton onClick={() => void data.reload()} />
        </div>
      )}
      <FormSection title="节点信息">
        <Field label="节点标题" htmlFor="arc-node-title">
          <input
            id="arc-node-title"
            className="novel-input"
            value={draft.title}
            disabled={archived || saving}
            aria-invalid={Boolean(errors.nodeTitle)}
            onChange={(event) => setDraft({ ...draft, title: event.target.value })}
          />
          {errors.nodeTitle && <span className="novel-field-error">{errors.nodeTitle}</span>}
        </Field>
        <div className="novel-field-grid">
          <Field label="节点类型">
            <Select
              ariaLabel="节点类型"
              value={draft.nodeKind}
              options={NODE_KIND_OPTIONS}
              disabled={archived || saving}
              onChange={(nodeKind) => setDraft({ ...draft, nodeKind })}
            />
          </Field>
          <Field label="节点顺序" htmlFor="arc-node-sort">
            <input
              id="arc-node-sort"
              type="number"
              min={0}
              className="novel-input"
              value={draft.sortOrder}
              disabled={archived || saving}
              onChange={(event) => setDraft({ ...draft, sortOrder: Number(event.target.value) })}
            />
          </Field>
          <Field label="章节" hint={chapterBroken ? "章节列表读取失败，暂不能重新选择。" : undefined}>
            <Select
              ariaLabel="节点关联章节"
              value={draft.chapterId}
              options={chapterOptions}
              placeholder="不关联章节"
              disabled={archived || saving || chapterBroken}
              onChange={(chapterId) => setDraft({ ...draft, chapterId: chapterId || null })}
            />
          </Field>
          <Field label="场景" hint={sceneBroken ? "场景列表读取失败，暂不能重新选择。" : undefined}>
            <Select
              ariaLabel="节点关联场景"
              value={draft.sceneId}
              options={sceneOptions}
              placeholder="不关联场景"
              disabled={archived || saving || sceneBroken}
              onChange={(sceneId) => setDraft({ ...draft, sceneId: sceneId || null })}
            />
          </Field>
          <Field label="时间事件" hint={eventBroken ? "时间事件读取失败，暂不能重新选择。" : undefined}>
            <Select
              ariaLabel="节点关联时间事件"
              value={draft.timelineEventId}
              options={eventOptions}
              placeholder="不关联事件"
              disabled={archived || saving || eventBroken}
              onChange={(timelineEventId) =>
                setDraft({ ...draft, timelineEventId: timelineEventId || null })
              }
            />
          </Field>
          <Field label="大纲节点" hint={planningBroken ? "故事企划读取失败，暂不能重新选择。" : undefined}>
            <Select
              ariaLabel="节点关联大纲"
              value={draft.outlineNodeId}
              options={outlineOptions}
              placeholder="不关联大纲"
              disabled={archived || saving || planningBroken}
              onChange={(outlineNodeId) =>
                setDraft({ ...draft, outlineNodeId: outlineNodeId || null })
              }
            />
          </Field>
        </div>
        <Field label="节点说明" htmlFor="arc-node-desc">
          <textarea
            id="arc-node-desc"
            className="novel-textarea"
            rows={2}
            value={draft.description}
            disabled={archived || saving}
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        </Field>
        <div className="novel-form-actions">
          <button
            type="button"
            className="novel-btn novel-btn-danger"
            disabled={archived || saving || nodeTarget === "new"}
            onClick={() => {
              if (currentNode) onDelete(currentNode);
            }}
          >
            删除节点
          </button>
          <span className="novel-meta">当前弧光：{selectedArc.title}</span>
        </div>
      </FormSection>
    </section>
  );
}

function ArcList({
  characterId,
  onCharacterChange,
  characterNames,
  search,
  arcs,
  selectedId,
  onSelect,
  onCreate,
  onDelete,
  archived,
  busy,
}: {
  characterId: string;
  onCharacterChange: (id: string) => void;
  characterNames: Record<string, string>;
  search: {
    keyword: string;
    onKeywordChange: (value: string) => void;
    state: CharacterCandidateState;
    onRetry: () => void;
    inputRef?: RefObject<HTMLInputElement | null>;
  };
  arcs: NovelCharacterArc[];
  selectedId: string | null;
  onSelect: (arc: NovelCharacterArc) => void;
  onCreate: () => void;
  onDelete: (arc: NovelCharacterArc) => void;
  archived: boolean;
  busy: boolean;
}) {
  const candidateIds = new Set(search.state.items.map((item) => item.id));
  const echoRows = Object.entries(characterNames)
    .filter(([id]) => !candidateIds.has(id))
    .map(([id, name]) => ({ id, name }));
  const candidateRows = search.state.items.map((item) => ({ id: item.id, name: item.name }));
  const rows = [...echoRows, ...candidateRows];
  const searching = search.keyword.trim().length > 0;

  return (
    <WorkspacePanel
      className="novel-arc-list-panel"
      title="人物弧光"
      subtitle="一个人物可以有多条并行或互斥的成长轨迹。"
      actions={
        <button
          type="button"
          className="novel-btn novel-btn-primary"
          disabled={archived || busy || !characterId}
          data-tip={!characterId ? "先在下方搜索并选择人物" : undefined}
          onClick={onCreate}
        >
          <Plus size={13} /> 新建弧光
        </button>
      }
      testId="arc-list-panel"
    >
      <Field label="选择人物">
        <SearchField
          value={search.keyword}
          onChange={search.onKeywordChange}
          ariaLabel="搜索人物"
          placeholder="输入姓名 / 别名 / 标签搜索"
          disabled={busy}
          inputRef={search.inputRef}
        />
        {search.state.status === "loading" && (
          <WorkspaceState kind="loading" density="inline" title="正在搜索人物…" />
        )}
        {search.state.status === "error" && (
          <LoadError message={`搜索失败：${search.state.error ?? "未知错误"}`} onRetry={search.onRetry} />
        )}
        {search.state.status !== "error" && rows.length > 0 && (
          <ul className="novel-arc-candidates">
            {rows.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  className={`novel-arc-candidate${characterId === row.id ? " is-selected" : ""}`}
                  aria-label={`选择人物「${row.name}」`}
                  disabled={busy}
                  onClick={() => onCharacterChange(row.id)}
                >
                  <span className="novel-arc-candidate-name">{row.name}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {search.state.status === "ready" && search.state.items.length === 0 && !search.state.error && (
          <WorkspaceState
            kind="no-results"
            density="inline"
            title="没有匹配的人物。"
            hint={
              searching
                ? `没有找到与「${search.keyword.trim()}」匹配的人物；可更换关键词，或到「人物」模块创建。`
                : "先到「人物」模块创建人物。"
            }
            action={
              searching ? (
                <button
                  type="button"
                  className="novel-btn novel-btn-ghost"
                  onClick={() => search.onKeywordChange("")}
                >
                  清除搜索
                </button>
              ) : undefined
            }
          />
        )}
        {search.state.status === "ready" && search.state.items.length > 0 && (
          <p className="novel-meta">
            已加载 {search.state.items.length} / 共 {search.state.total}
          </p>
        )}
        {search.state.truncated && (
          <p className="novel-meta">仅显示匹配前 {CHARACTER_CANDIDATE_LIMIT} 条，请继续输入关键词。</p>
        )}
      </Field>
      {arcs.length === 0 ? (
        <EmptyState
          size="sm"
          framed
          title={characterId ? "该人物还没有弧光" : "还没有选中人物"}
          hint={characterId ? "在右侧创建第一条，记录从初始信念到终局状态的变化。" : "先搜索并选择人物。"}
          action={
            characterId ? (
              <button
                type="button"
                className="novel-btn novel-btn-primary"
                disabled={archived || busy}
                onClick={onCreate}
              >
                为该人物创建弧光
              </button>
            ) : undefined
          }
        />
      ) : (
        <ul className="novel-arc-rows">
          {arcs.map((arc) => (
            <li key={arc.id}>
              <button
                type="button"
                className={`novel-arc-row${selectedId === arc.id ? " is-selected" : ""}`}
                aria-label={`弧光 ${arc.title}`}
                onClick={() => onSelect(arc)}
              >
                <GitBranch size={13} />
                <span>
                  <strong>{arc.title}</strong>
                  <span className="novel-meta">
                    {ARC_STATUS_LABELS[arc.status]} · {arc.characterName}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="novel-icon-btn"
                aria-label={`删除弧光 ${arc.title}`}
                data-tip="删除弧光"
                disabled={archived || busy}
                onClick={() => onDelete(arc)}
              >
                <Trash2 size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </WorkspacePanel>
  );
}

/** 成长轨迹主体：成长阶段（起点 / 转折 / 终点）+ 关键事件时间线。 */
function ArcJourneyBody({
  arc,
  nodes,
  archived,
  onAddNode,
  onSelectNode,
  onDeleteNode,
}: {
  arc: NovelCharacterArc;
  nodes: NovelCharacterArcNode[];
  archived: boolean;
  onAddNode: () => void;
  onSelectNode: (node: NovelCharacterArcNode) => void;
  onDeleteNode: (node: NovelCharacterArcNode) => void;
}) {
  const linkedChapters = useMemo(
    () => new Set(nodes.map((node) => node.chapterId).filter((id): id is string => Boolean(id))).size,
    [nodes],
  );

  return (
    <>
      <p className="novel-arc-premise">{arc.premise.trim() || "未填写弧光概述。"}</p>

      <section className="novel-arc-rail" aria-label="成长阶段">
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">起点 · 初始信念</span>
          <strong>{arc.initialBelief.trim() || "未填写"}</strong>
          <span className="novel-meta">初始目标：{arc.initialGoal.trim() || "未填写"}</span>
        </article>
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">转折 · 内在缺陷 / 关键挑战</span>
          <strong>{arc.innerFlaw.trim() || "未填写内在缺陷"}</strong>
          <span className="novel-meta">{arc.keyChallenge.trim() || "未填写关键挑战"}</span>
        </article>
        <article className="novel-arc-rail-step">
          <span className="novel-arc-rail-label">终点 · 终局状态</span>
          <strong>{arc.finalState.trim() || "未填写"}</strong>
          <span className="novel-meta">状态变化：{ARC_STATUS_LABELS[arc.status]}</span>
        </article>
      </section>

      <header className="novel-arc-timeline-head">
        <h4>关键事件</h4>
        <span className="novel-meta">
          {nodes.length} 个节点 · 关联 {linkedChapters} 章
        </span>
      </header>

      {nodes.length === 0 ? (
        <WorkspaceState
          kind="no-data"
          title="这条弧光还没有节点"
          hint="节点记录起点、转折、危机、抉择与收束，可关联章节、场景、时间事件与大纲 Beat。"
          action={
            <button type="button" className="novel-btn" disabled={archived} onClick={onAddNode}>
              新增第一个节点
            </button>
          }
        />
      ) : (
        <ol className="novel-arc-timeline" aria-label="弧光关键事件时间线">
          {nodes.map((node, index) => {
            const refs = [
              node.chapterTitle ? `章节 · ${node.chapterTitle}` : null,
              node.sceneTitle ? `场景 · ${node.sceneTitle}` : null,
              node.timelineEventTitle ? `事件 · ${node.timelineEventTitle}` : null,
              node.outlineNodeTitle ? `大纲 · ${node.outlineNodeTitle}` : null,
            ].filter((item): item is string => Boolean(item));
            return (
              <li className="novel-arc-timeline-item" key={node.id}>
                <span className="novel-arc-timeline-marker" aria-hidden="true">
                  {index + 1}
                </span>
                <div className="novel-arc-timeline-card">
                  <div className="novel-arc-timeline-top">
                    <button
                      type="button"
                      className="novel-arc-timeline-title"
                      aria-label={`编辑弧光节点 ${node.title}`}
                      onClick={() => onSelectNode(node)}
                    >
                      {node.title}
                    </button>
                    <span className="novel-arc-node-kind">{ARC_NODE_KIND_LABELS[node.nodeKind]}</span>
                    <button
                      type="button"
                      className="novel-icon-btn"
                      aria-label={`删除弧光节点 ${node.title}`}
                      data-tip="删除节点"
                      disabled={archived}
                      onClick={() => onDeleteNode(node)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                  {node.description.trim() && (
                    <p className="novel-arc-timeline-desc">{node.description}</p>
                  )}
                  <div className="novel-arc-timeline-refs">
                    {refs.length > 0 ? (
                      refs.map((ref) => (
                        <span className="novel-arc-timeline-ref" key={ref}>
                          {ref}
                        </span>
                      ))
                    ) : (
                      <span className="novel-meta">未关联位置</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </>
  );
}

/** 整页级空态：无人物弧光 / 未选人物 / 选中人物无弧光。 */
function ArcMainEmpty({
  title,
  hint,
  action,
  secondaryAction,
}: {
  title: string;
  hint: ReactNode;
  action?: ReactNode;
  secondaryAction?: ReactNode;
}) {
  return (
    <WorkspacePanel
      className="novel-arc-journey-panel"
      title="成长轨迹"
      subtitle="弧光按成长阶段与关键事件展开。"
    >
      <EmptyState size="lg" title={title} hint={hint} action={action} secondaryAction={secondaryAction} />
    </WorkspacePanel>
  );
}

function RelationStagePanel({
  projectId,
  data,
  archived,
  onNotice,
}: {
  projectId: string;
  data: ArcDataState;
  archived: boolean;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const [relationId, setRelationId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<RelationStageDraft>(() => emptyStageDraft());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelRelationStage | null>(null);
  const writeSession = useArcWriteSession(projectId, archived);
  const stageBase = useRef<{ id: string | null; revision?: number; draft: RelationStageDraft } | null>(null);
  useModuleGuard({
    id: `novel-relation-stages:${projectId}`, label: creating ? "新增关系阶段" : "编辑关系阶段",
    dirty: Boolean(stageBase.current && !sameDraft(draft, stageBase.current.draft)),
    discard: discardStageDraft,
  });
  useEffect(() => {
    stageBase.current = null; setRelationId(""); setSelectedId(null); setCreating(false);
    setDraft(emptyStageDraft()); setSaving(false); setSaveError(null); setDeleteTarget(null);
  }, [projectId]);

  useEffect(() => {
    if (data.relations.length === 0) {
      setRelationId("");
      return;
    }
    if (!data.relations.some((relation) => relation.id === relationId)) {
      setRelationId(data.relations[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.relations]);

  const relationOptions = useMemo(
    () =>
      data.relations.map((relation) => ({
        value: relation.id,
        label: `${relation.fromName} → ${relation.toName}（${relation.relationType}）`,
      })),
    [data.relations],
  );
  const relation = data.relations.find((item) => item.id === relationId) ?? null;
  const stages = useMemo(
    () =>
      data.stages
        .filter((stage) => stage.relationId === relationId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    [data.stages, relationId],
  );
  const selected = stages.find((stage) => stage.id === selectedId) ?? null;
  function discardStageDraft() {
    const target = selected ?? stages[0] ?? null;
    const next = target ? stageDraftFrom(target) : emptyStageDraft();
    stageBase.current = target ? { id: target.id, revision: target.revision, draft: next } : null;
    setCreating(false); setSelectedId(target?.id ?? null); setDraft(next); setSaveError(null);
  }

  useEffect(() => {
    if (creating) return;
    if (selectedId && !selected) return;
    const first = stages[0] ?? null;
    if (selected) {
      if (stageBase.current?.id === selected.id && !sameDraft(draft, stageBase.current.draft)) return;
      const next = stageDraftFrom(selected);
      stageBase.current = { id: selected.id, revision: selected.revision, draft: next };
      setDraft(next);
      return;
    }
    if (first) {
      const next = stageDraftFrom(first);
      stageBase.current = { id: first.id, revision: first.revision, draft: next };
      setSelectedId(first.id);
      setDraft(next);
      return;
    }
    setDraft(emptyStageDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, stages, creating]);

  const chapterBroken = Boolean(data.auxErrors.chapters);
  const sceneBroken = Boolean(data.auxErrors.scenes);
  const eventBroken = Boolean(data.auxErrors.events);
  const chapterOptions = useMemo(
    () =>
      withCurrentOption(
        data.chapters.map((item) => ({ value: item.id, label: item.title })),
        draft.chapterId,
        selected?.chapterTitle,
      ),
    [data.chapters, draft.chapterId, selected?.chapterTitle],
  );
  const sceneOptions = useMemo(
    () =>
      withCurrentOption(
        data.scenes.map((item) => ({
          value: item.id,
          label: `${item.title}（${
            data.chapters.find((chapter) => chapter.id === item.chapterId)?.title ?? "未归章"
          }）`,
        })),
        draft.sceneId,
        selected?.sceneTitle,
      ),
    [data.scenes, data.chapters, draft.sceneId, selected?.sceneTitle],
  );
  const startEventOptions = useMemo(
    () =>
      withCurrentOption(
        data.events.map((item) => ({ value: item.id, label: item.title })),
        draft.startEventId,
        selected?.startEventTitle,
      ),
    [data.events, draft.startEventId, selected?.startEventTitle],
  );
  const endEventOptions = useMemo(
    () =>
      withCurrentOption(
        data.events.map((item) => ({ value: item.id, label: item.title })),
        draft.endEventId,
        selected?.endEventTitle,
      ),
    [data.events, draft.endEventId, selected?.endEventTitle],
  );
  const errors = validateStageDraft(draft);
  const relationsBroken = Boolean(data.auxErrors.relations);
  const auxBroken = chapterBroken || sceneBroken || eventBroken;
  const auxLabel = [
    chapterBroken ? "章节" : null,
    sceneBroken ? "场景" : null,
    eventBroken ? "时间事件" : null,
  ]
    .filter(Boolean)
    .join(" / ");

  async function saveStage() {
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (!relation) throw new Error("所属关系已删除或不可用，草稿仍保留；请复制所需内容后放弃修改");
      if (!creating && !selected) throw new Error("该阶段已删除，草稿仍保留；请复制所需内容后放弃修改");
      const saved = await novelRelationStageSave(
        projectId,
        relation.id,
        draft,
        creating ? null : selectedId,
        creating ? undefined : requireArcRevision(stageBase.current?.id === selectedId ? stageBase.current.revision : undefined),
      );
      if (!ticket.current()) return;
      const next = stageDraftFrom(saved);
      stageBase.current = { id: saved.id, revision: saved.revision, draft: next };
      setDraft(next);
      onNotice("ok", creating ? "已新增关系阶段" : "已保存关系阶段");
      setCreating(false);
      setSelectedId(saved.id);
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `保存关系阶段失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  async function deleteStage() {
    if (!deleteTarget) return;
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    setSaving(true);
    setSaveError(null);
    try {
      await novelRelationStageDelete(projectId, deleteTarget.id, requireArcRevision(deleteTarget.revision));
      if (!ticket.current()) return;
      onNotice("ok", `已删除关系阶段「${deleteTarget.label}」`);
      if (selectedId === deleteTarget.id) setSelectedId(null);
      setDeleteTarget(null);
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `删除关系阶段失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  return (
    <div className="novel-stage-root">
      {saveError && (
        <div className="novel-banner novel-banner-error" role="alert">
          {saveError}
        </div>
      )}
      {relationsBroken && (
        <AuxDegradedNote
          label="人物关系"
          message={data.auxErrors.relations ?? ""}
          stale={data.relations.length > 0}
          onRetry={() => void data.reload()}
        />
      )}
      {data.relations.length === 0 && !(stageBase.current && !sameDraft(draft, stageBase.current.draft)) ? (
        relationsBroken ? null : (
          <EmptyState
            title="还没有人物关系"
            hint="关系阶段基于关系主表；先到「人物」模块建立至少一条人物关系。"
          />
        )
      ) : (
        <div className="novel-stage-layout">
          <section className="novel-stage-list" aria-label="关系阶段列表">
            <Field label="选择人物关系">
              <Select
                ariaLabel="关系阶段所属关系"
                value={relationId}
                options={relationOptions}
                disabled={saving}
                onChange={(id) => {
                  setRelationId(id);
                  setCreating(false);
                  setSelectedId(null);
                }}
              />
            </Field>
            <header className="novel-arc-section-head">
              <div>
                <h3>阶段历史</h3>
                <p className="novel-meta">
                  {relation ? `${relation.fromName} → ${relation.toName}` : ""}
                </p>
              </div>
              <button
                type="button"
                className="novel-btn novel-btn-primary"
                disabled={archived || saving}
                onClick={() => {
                  setCreating(true);
                  setSelectedId(null);
                  const next = emptyStageDraft(stages.length);
                  stageBase.current = { id: null, draft: next };
                  setDraft(next);
                }}
              >
                <Plus size={12} /> 新增阶段
              </button>
            </header>
            {stages.length === 0 ? (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="还没有阶段"
                hint="第一个阶段用于记录关系开始时的状态。"
              />
            ) : (
              <ul className="novel-stage-rows">
                {stages.map((stage) => (
                  <li key={stage.id}>
                    <button
                      type="button"
                      className={`novel-stage-row${selectedId === stage.id ? " is-selected" : ""}`}
                      aria-label={`关系阶段 ${stage.label}`}
                      onClick={() => {
                        setSelectedId(stage.id);
                        setCreating(false);
                        setDraft(stageDraftFrom(stage));
                      }}
                    >
                      <span>
                        <strong>
                          {stage.label}
                          {stage.isCurrent ? "（当前）" : ""}
                        </strong>
                        <span className="novel-meta">
                          {STAGE_RELATION_TYPE_LABELS[stage.relationType]}
                          {stage.effectiveFrom ? ` · ${stage.effectiveFrom}` : ""}
                          {stage.effectiveTo ? ` → ${stage.effectiveTo}` : ""}
                        </span>
                      </span>
                    </button>
                    <button
                      type="button"
                      className="novel-icon-btn"
                      aria-label={`删除关系阶段 ${stage.label}`}
                      data-tip="删除阶段"
                      disabled={archived || saving}
                      onClick={() => setDeleteTarget(stage)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {(selected || creating || (stageBase.current && stageBase.current.id === selectedId && !sameDraft(draft, stageBase.current.draft))) && (
            <aside className="novel-stage-detail" aria-label="关系阶段详情">
              <header className="novel-arc-detail-head">
                <div>
                  <p className="novel-meta">{creating ? "新增关系阶段" : "关系阶段详情"}</p>
                  <h2>{creating ? "未命名阶段" : selected?.label ?? "选择阶段"}</h2>
                </div>
              </header>
              <FormSection title="阶段定义">
                {auxBroken && (
                  <div className="novel-arc-aux-note" role="status">
                    <span>{`${auxLabel} 列表读取失败，对应选择器暂时只能回显已保存项。`}</span>
                    <RetryButton onClick={() => void data.reload()} />
                  </div>
                )}
                <Field label="阶段名称" htmlFor="stage-label">
                  <input
                    id="stage-label"
                    className="novel-input"
                    value={draft.label}
                    disabled={archived || saving}
                    aria-invalid={Boolean(errors.label)}
                    onChange={(event) => setDraft({ ...draft, label: event.target.value })}
                  />
                  {errors.label && <span className="novel-field-error">{errors.label}</span>}
                </Field>
                <div className="novel-field-grid">
                  <Field label="阶段关系类型">
                    <Select
                      ariaLabel="阶段关系类型"
                      value={draft.relationType}
                      options={STAGE_TYPE_OPTIONS}
                      disabled={archived || saving}
                      onChange={(relationType) => setDraft({ ...draft, relationType })}
                    />
                  </Field>
                  <Field label="排序" htmlFor="stage-sort">
                    <input
                      id="stage-sort"
                      type="number"
                      min={0}
                      className="novel-input"
                      value={draft.sortOrder}
                      disabled={archived || saving}
                      onChange={(event) =>
                        setDraft({ ...draft, sortOrder: Number(event.target.value) })
                      }
                    />
                  </Field>
                  <Field label="有效起点" htmlFor="stage-from" hint="自由文本，如「第一年冬」">
                    <input
                      id="stage-from"
                      className="novel-input"
                      value={draft.effectiveFrom}
                      disabled={archived || saving}
                      onChange={(event) =>
                        setDraft({ ...draft, effectiveFrom: event.target.value })
                      }
                    />
                  </Field>
                  <Field label="有效终点" htmlFor="stage-to" hint="可留空表示仍有效">
                    <input
                      id="stage-to"
                      className="novel-input"
                      value={draft.effectiveTo}
                      disabled={archived || saving}
                      onChange={(event) => setDraft({ ...draft, effectiveTo: event.target.value })}
                    />
                  </Field>
                </div>
                {errors.effectiveRange && (
                  <span className="novel-field-error">{errors.effectiveRange}</span>
                )}
                <Field label="变化原因" htmlFor="stage-reason">
                  <textarea
                    id="stage-reason"
                    className="novel-textarea"
                    rows={2}
                    value={draft.changeReason}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, changeReason: event.target.value })}
                  />
                </Field>
                <label className="novel-check">
                  <input
                    type="checkbox"
                    checked={draft.isCurrent}
                    disabled={archived || saving}
                    onChange={(event) => setDraft({ ...draft, isCurrent: event.target.checked })}
                  />
                  设为当前阶段（同一关系只保留一个当前阶段）
                </label>
                <div className="novel-field-grid">
                  <Field label="关联章节" hint={chapterBroken ? "章节列表读取失败，暂不能重新选择。" : undefined}>
                    <Select
                      ariaLabel="阶段关联章节"
                      value={draft.chapterId}
                      options={chapterOptions}
                      placeholder="不关联章节"
                      disabled={archived || saving || chapterBroken}
                      onChange={(chapterId) => setDraft({ ...draft, chapterId: chapterId || null })}
                    />
                  </Field>
                  <Field label="关联场景" hint={sceneBroken ? "场景列表读取失败，暂不能重新选择。" : undefined}>
                    <Select
                      ariaLabel="阶段关联场景"
                      value={draft.sceneId}
                      options={sceneOptions}
                      placeholder="不关联场景"
                      disabled={archived || saving || sceneBroken}
                      onChange={(sceneId) => setDraft({ ...draft, sceneId: sceneId || null })}
                    />
                  </Field>
                  <Field label="起始事件" hint={eventBroken ? "时间事件读取失败，暂不能重新选择。" : undefined}>
                    <Select
                      ariaLabel="阶段起始事件"
                      value={draft.startEventId}
                      options={startEventOptions}
                      placeholder="不关联起始事件"
                      disabled={archived || saving || eventBroken}
                      onChange={(startEventId) =>
                        setDraft({ ...draft, startEventId: startEventId || null })
                      }
                    />
                  </Field>
                  <Field label="结束事件" hint={eventBroken ? "时间事件读取失败，暂不能重新选择。" : undefined}>
                    <Select
                      ariaLabel="阶段结束事件"
                      value={draft.endEventId}
                      options={endEventOptions}
                      placeholder="不关联结束事件"
                      disabled={archived || saving || eventBroken}
                      onChange={(endEventId) =>
                        setDraft({ ...draft, endEventId: endEventId || null })
                      }
                    />
                  </Field>
                </div>
                <div className="novel-form-actions">
                  <button
                    type="button"
                    className="novel-btn novel-btn-primary"
                    disabled={archived || saving}
                    onClick={() => void saveStage()}
                  >
                    {saving ? "保存中…" : creating ? "创建阶段" : "保存阶段"}
                  </button>
                  {(creating || saveError || (stageBase.current && !sameDraft(draft, stageBase.current.draft))) && (
                    <button type="button" className="novel-btn" disabled={saving} onClick={discardStageDraft}>
                      {creating ? "取消新增" : "放弃修改"}
                    </button>
                  )}
                  {!creating && selected && (
                    <button
                      type="button"
                      className="novel-btn novel-btn-danger"
                      disabled={archived || saving}
                      onClick={() => setDeleteTarget(selected)}
                    >
                      删除阶段
                    </button>
                  )}
                </div>
              </FormSection>
            </aside>
          )}
        </div>
      )}
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="删除关系阶段？"
        danger
        confirmLabel="删除阶段"
        detail={
          deleteTarget
            ? `“${deleteTarget.label}”会从关系历史中删除；关系主表、章节、场景与时间事件不受影响。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteStage()}
      />
    </div>
  );
}

export function CharacterArcPanel({ projectId, archived, onNotice, switchModule }: CreativeModuleProps) {
  const data = useArcData(projectId);
  const characterSearch = useCharacterSearch(projectId);
  const [tab, setTab] = useState<"arcs" | "stages">("arcs");
  const [characterId, setCharacterId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<CharacterArcDraft>(() => emptyArcDraft(""));
  const [baseline, setBaseline] = useState<CharacterArcDraft>(() => emptyArcDraft(""));
  const [nodeTarget, setNodeTarget] = useState<"new" | string | null>(null);
  const [nodeDraft, setNodeDraft] = useState<CharacterArcNodeDraft>(() => emptyArcNodeDraft());
  const [nodeBaseline, setNodeBaseline] = useState<CharacterArcNodeDraft>(() => emptyArcNodeDraft());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArcTarget, setDeleteArcTarget] = useState<NovelCharacterArc | null>(null);
  const [deleteNodeTarget, setDeleteNodeTarget] = useState<NovelCharacterArcNode | null>(null);
  const writeSession = useArcWriteSession(projectId, archived);
  const arcRevision = useRef<number | undefined>(undefined);
  const characterSearchRef = useRef<HTMLInputElement | null>(null);
  const nodeRevision = useRef<number | undefined>(undefined);
  const nodeEditorArc = useRef<string | null>(null);
  const selectedCache = useRef<NovelCharacterArc | null>(null);
  useEffect(() => {
    arcRevision.current = undefined; nodeRevision.current = undefined; nodeEditorArc.current = null; selectedCache.current = null;
    setCharacterId(""); setSelectedId(null); setCreating(false); setEditing(false); setNodeTarget(null);
    setDraft(emptyArcDraft("")); setBaseline(emptyArcDraft("")); setSaving(false); setSaveError(null);
    setDeleteArcTarget(null); setDeleteNodeTarget(null);
  }, [projectId]);

  useEffect(() => {
    const ids = Object.keys(data.characterNames);
    if (ids.length === 0) {
      setCharacterId("");
      return;
    }
    if (!ids.includes(characterId)) {
      setCharacterId(ids[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.characterNames]);

  // 渲染期兜底：状态默认值尚未由被动 effect 同步时，直接取首条弧光所属人物，
  // 避免行列表多等一次提交（首屏即出列表，不等二次渲染）。
  const heldSelection = !creating && (editing || nodeTarget !== null) && selectedCache.current?.projectId === projectId ? selectedCache.current : null;
  const resolvedCharacterId =
    heldSelection?.characterId || characterId || data.arcs.find((arc) => arc.characterId)?.characterId || "";
  const characterArcs = useMemo(
    () =>
      data.arcs
        .filter((arc) => arc.characterId === resolvedCharacterId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    [data.arcs, resolvedCharacterId],
  );
  const selected = characterArcs.find((arc) => arc.id === selectedId) ?? null;
  // 渲染期兜底：被动 effect 同步 selectedId 之前，详情区直接落在首条弧光上，不等二次提交。
  const liveSelected = selected ?? (!heldSelection ? characterArcs[0] : null) ?? null;
  if (liveSelected) selectedCache.current = liveSelected;
  const resolvedSelected = liveSelected ?? (heldSelection?.id === selectedId ? heldSelection : null) ?? characterArcs[0] ?? null;
  const resolvedSelectedId = resolvedSelected?.id ?? null;
  const characterName =
    data.characterNames[resolvedCharacterId] ??
    characterSearch.state.items.find((item) => item.id === resolvedCharacterId)?.name ?? heldSelection?.characterName ??
    null;
  const character = characterName ? { id: resolvedCharacterId, name: characterName } : null;
  const nodes = useMemo(
    () =>
      data.nodes
        .filter((node) => node.arcId === resolvedSelectedId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    [data.nodes, resolvedSelectedId],
  );

  useEffect(() => {
    if (creating || editing) return;
    // 新建/保存后 selectedId 已指向后端返回的新对象，但 reload 尚未完成；
    // 此时旧数组里找不到它，不能立刻回退到第一条，否则新对象永远选不中。
    if (selectedId && !selected) return;
    const first = characterArcs[0] ?? null;
    const next = selected
      ? arcDraftFrom(selected)
      : first
        ? arcDraftFrom(first)
        : emptyArcDraft(characterId);
    if (!selected && first) setSelectedId(first.id);
    arcRevision.current = selected?.revision ?? first?.revision;
    setDraft(next);
    setBaseline(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, characterArcs, characterId, creating, editing]);

  // 节点编辑只跟随「当前弧光」变化：辅助数据刷新、人物状态同步等重渲染
  // 不得关闭正在填写的节点表单。
  useEffect(() => {
    if (nodeEditorArc.current === resolvedSelectedId) return;
    nodeEditorArc.current = null;
    setNodeTarget(null);
    setNodeDraft(emptyArcNodeDraft());
    setNodeBaseline(emptyArcNodeDraft());
  }, [resolvedSelectedId]);

  function startCreate() {
    arcRevision.current = undefined;
    const targetCharacterId = resolvedCharacterId;
    if (!targetCharacterId) return;
    const next = emptyArcDraft(targetCharacterId, characterArcs.length);
    setCreating(true);
    setEditing(true);
    setSelectedId(null);
    setNodeTarget(null);
    setDraft(next);
    setBaseline(next);
    setSaveError(null);
  }

  function selectArc(arc: NovelCharacterArc) {
    arcRevision.current = arc.revision;
    const next = arcDraftFrom(arc);
    setCreating(false);
    setEditing(false);
    setSelectedId(arc.id);
    setDraft(next);
    setBaseline(next);
    setNodeTarget(null);
    setNodeDraft(emptyArcNodeDraft());
    setNodeBaseline(emptyArcNodeDraft());
    setSaveError(null);
  }

  function startEdit() {
    if (!resolvedSelected) return;
    arcRevision.current = resolvedSelected.revision;
    const next = arcDraftFrom(resolvedSelected);
    setCreating(false);
    setEditing(true);
    setDraft(next);
    setBaseline(next);
    setSaveError(null);
  }

  function cancelEdit() {
    setDraft(baseline);
    setSaveError(null);
    setEditing(false);
    if (creating) {
      setCreating(false);
      setSelectedId(null);
    }
  }

  function startAddNode() {
    nodeRevision.current = undefined;
    if (!resolvedSelected) return;
    nodeEditorArc.current = resolvedSelected.id;
    const next = emptyArcNodeDraft(nodes.length);
    setNodeTarget("new");
    setNodeDraft(next);
    setNodeBaseline(next);
  }

  function openNode(node: NovelCharacterArcNode) {
    nodeEditorArc.current = node.arcId;
    nodeRevision.current = node.revision;
    const next = arcNodeDraftFrom(node);
    setNodeTarget(node.id);
    setNodeDraft(next);
    setNodeBaseline(next);
  }

  /** 表单是否与进入编辑 / 新建时的基线不同：只用于模块级未保存离开保护。 */
  const arcDirty = editing && !sameDraft(draft, baseline);
  const nodeDirty = nodeTarget !== null && !sameDraft(nodeDraft, nodeBaseline);
  useProjectOperationRefresh(projectId, ARC_OPERATION_KINDS, () => { void data.reload(); }, arcDirty || nodeDirty || saving || data.loading);

  /**
   * 用户明确放弃未保存修改：恢复基线草稿并退出编辑/节点编辑；
   * 新建态直接丢弃，由自动选中逻辑回到首条弧光或空态。
   * 由 `useModuleGuard` 在模块/项目切换确认后调用。
   */
  function discardEdits() {
    setDraft(baseline);
    setNodeDraft(nodeBaseline);
    setNodeTarget(null);
    setEditing(false);
    setCreating(false);
    setSaveError(null);
  }

  useModuleGuard({
    id: `novel-character-arcs:${projectId}`,
    label: creating ? "新建人物弧光" : nodeTarget ? "编辑弧光节点" : "编辑人物弧光",
    dirty: arcDirty || nodeDirty,
    discard: discardEdits,
  });

  async function saveArc() {
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (!creating && !data.arcs.some((row) => row.id === resolvedSelected?.id)) throw new Error("该弧光已删除，草稿仍保留；请复制所需内容后取消编辑");
      const saved = await novelCharacterArcSave(
        projectId,
        draft,
        creating ? null : resolvedSelected?.id,
        creating ? undefined : requireArcRevision(arcRevision.current),
      );
      if (!ticket.current()) return;
      const next = arcDraftFrom(saved);
      onNotice("ok", creating ? `已创建弧光「${saved.title}」` : `已保存弧光「${saved.title}」`);
      setCreating(false);
      setEditing(false);
      setSelectedId(saved.id);
      setDraft(next);
      setBaseline(next);
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `保存弧光失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  async function deleteArc() {
    if (!deleteArcTarget) return;
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    const target = deleteArcTarget;
    setDeleteArcTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelCharacterArcDelete(projectId, target.id, requireArcRevision(target.revision));
      if (!ticket.current()) return;
      onNotice("ok", `已删除弧光「${target.title}」`);
      if (selectedId === target.id) {
        setSelectedId(null);
        setCreating(false);
        setEditing(false);
      }
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `删除弧光失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  async function saveNode() {
    if (!resolvedSelected) return;
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (!data.arcs.some((row) => row.id === resolvedSelected.id) || (nodeTarget !== "new" && !data.nodes.some((row) => row.id === nodeTarget))) throw new Error("节点或所属弧光已删除，草稿仍保留；请复制所需内容后取消编辑");
      await novelCharacterArcNodeSave(
        projectId,
        resolvedSelected.id,
        nodeDraft,
        nodeTarget === "new" ? null : nodeTarget,
        nodeTarget === "new" ? undefined : requireArcRevision(nodeRevision.current),
      );
      if (!ticket.current()) return;
      onNotice("ok", nodeTarget === "new" ? "已新增弧光节点" : "已保存弧光节点");
      setNodeTarget(null);
      setNodeDraft(emptyArcNodeDraft());
      setNodeBaseline(emptyArcNodeDraft());
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `保存节点失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  async function deleteNode() {
    if (!deleteNodeTarget) return;
    const ticket = data.scopeReady ? writeSession.begin() : null;
    if (!ticket) return;
    const target = deleteNodeTarget;
    setDeleteNodeTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelCharacterArcNodeDelete(projectId, target.id, requireArcRevision(target.revision));
      if (!ticket.current()) return;
      onNotice("ok", `已删除节点「${target.title}」`);
      if (nodeTarget === target.id) setNodeTarget(null);
      await data.reload();
    } catch (error) {
      if (ticket.current()) {
        const message = errorText(error);
        setSaveError(message);
        onNotice("error", `删除节点失败：${message}`);
        await data.reload();
      }
    } finally {
      if (ticket.finish()) setSaving(false);
    }
  }

  const characterSelected = Boolean(resolvedCharacterId);

  return (
    <section className="novel-planning-root novel-arc-root" aria-label="人物弧光">
      <PageHeader
        title="人物弧光"
        subtitle="记录人物从初始信念到终局状态的变化轨迹；关系阶段独立呈现人物关系随故事发展的阶段变化，两套记录互不混用。"
        testId="character-arcs-header"
      />
      {data.refreshError && (
        <WorkspaceState kind="stale-error" density="inline" title="人物弧光刷新失败"
          hint={data.refreshError} action={<RetryButton onClick={() => void data.reload()} />} />
      )}
      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档，人物弧光与关系阶段只读；恢复为进行中后才能新增、编辑或删除。
        </div>
      )}
      {data.loading ? (
        <WorkspaceState
          kind="loading"
          title="正在加载人物弧光…"
          hint="读取弧光快照，并并行加载人物关系、章节、场景、时间线与故事企划。"
        />
      ) : data.loadError ? (
        <WorkspaceState
          kind="error"
          title="人物弧光读取失败"
          hint={`${data.loadError} 弧光快照是页面核心数据；失败时不展示空态或创建入口。`}
          action={<RetryButton onClick={() => void data.reload()} />}
        />
      ) : (
        <>
          <SectionTabs
            items={[
              { id: "arcs" as const, label: "人物弧光" },
              { id: "stages" as const, label: "关系阶段" },
            ]}
            activeId={tab}
            onChange={(id) => setTab(id)}
            aria-label="弧光与关系阶段"
            idPrefix="arc"
          />
          <div
            id="arc-panel-arcs"
            role="tabpanel"
            aria-labelledby="arc-tab-arcs"
            hidden={tab !== "arcs"}
          >
            <div className="novel-arc-workbench">
              <ArcList
                characterId={resolvedCharacterId}
                onCharacterChange={(id) => {
                  setCharacterId(id);
                  setCreating(false);
                  setEditing(false);
                  setSelectedId(null);
                  setNodeTarget(null);
                }}
                characterNames={data.characterNames}
                search={{
                  keyword: characterSearch.keyword,
                  onKeywordChange: characterSearch.setKeyword,
                  state: characterSearch.state,
                  onRetry: characterSearch.retry,
                  inputRef: characterSearchRef,
                }}
                arcs={characterArcs}
                selectedId={resolvedSelectedId}
                onSelect={selectArc}
                onCreate={startCreate}
                onDelete={setDeleteArcTarget}
                archived={archived}
                busy={saving}
              />
              {creating || editing ? (
                <WorkspacePanel
                  className="novel-arc-journey-panel"
                  title={creating ? "新建人物弧光" : "编辑弧光设定"}
                  subtitle={character ? `人物：${character.name}` : "先在左侧选择人物"}
                  actions={
                    <button type="button" className="novel-btn novel-btn-ghost" onClick={cancelEdit}>
                      取消
                    </button>
                  }
                  testId="arc-editor-panel"
                >
                  {saveError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {saveError}
                    </div>
                  )}
                  <FormSection title="变化轨迹">
                    <ArcFields
                      draft={draft}
                      setDraft={setDraft}
                      archived={archived}
                      saving={saving}
                      errors={validateArcDraft(draft)}
                    />
                    <div className="novel-form-actions">
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived || saving || !draft.characterId}
                        onClick={() => void saveArc()}
                      >
                        {saving ? "保存中…" : creating ? "创建弧光" : "保存弧光"}
                      </button>
                      {!creating && resolvedSelected && (
                        <button
                          type="button"
                          className="novel-btn novel-btn-danger"
                          disabled={archived || saving}
                          onClick={() => setDeleteArcTarget(resolvedSelected)}
                        >
                          删除弧光
                        </button>
                      )}
                    </div>
                  </FormSection>
                </WorkspacePanel>
              ) : !characterSelected ? (
                <ArcMainEmpty
                  title="还没有人物弧光"
                  hint="先在左侧搜索并选择人物，或到「人物」模块创建人物后再记录弧光。"
                  action={
                    <button
                      type="button"
                      className="novel-btn novel-btn-primary"
                      onClick={() => void switchModule("characters")}
                    >
                      打开人物档案
                    </button>
                  }
                  secondaryAction={
                    <button
                      type="button"
                      className="novel-btn novel-btn-ghost"
                      onClick={() => characterSearchRef.current?.focus()}
                    >
                      去左侧搜索人物
                    </button>
                  }
                />
              ) : !resolvedSelected ? (
                <ArcMainEmpty
                  title={`「${character?.name ?? "该人物"}」还没有人物弧光`}
                  hint="弧光记录人物从初始信念到终局状态的变化；一个人物可以有多条并行或互斥的轨迹。"
                  action={
                    <button
                      type="button"
                      className="novel-btn novel-btn-primary"
                      disabled={archived || saving}
                      onClick={startCreate}
                    >
                      新建弧光
                    </button>
                  }
                />
              ) : (
                <WorkspacePanel
                  className="novel-arc-journey-panel"
                  title={resolvedSelected.title}
                  subtitle={`人物：${resolvedSelected.characterName} · ${ARC_STATUS_LABELS[resolvedSelected.status]}`}
                  actions={
                    <>
                      <button
                        type="button"
                        className="novel-btn novel-btn-ghost"
                        disabled={archived}
                        onClick={startEdit}
                      >
                        编辑设定
                      </button>
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived}
                        onClick={startAddNode}
                      >
                        <Plus size={13} /> 新增节点
                      </button>
                    </>
                  }
                  testId="arc-journey-panel"
                >
                  {saveError && (
                    <div className="novel-banner novel-banner-error" role="alert">
                      {saveError}
                    </div>
                  )}
                  <ArcJourneyBody
                    arc={resolvedSelected}
                    nodes={nodes}
                    archived={archived}
                    onAddNode={startAddNode}
                    onSelectNode={openNode}
                    onDeleteNode={setDeleteNodeTarget}
                  />
                  {nodeTarget && (
                    <NodeEditor
                      selectedArc={resolvedSelected}
                      nodes={nodes}
                      nodeTarget={nodeTarget}
                      setNodeTarget={setNodeTarget}
                      draft={nodeDraft}
                      setDraft={setNodeDraft}
                      data={data}
                      archived={archived}
                      saving={saving}
                      onSave={() => void saveNode()}
                      onDelete={setDeleteNodeTarget}
                    />
                  )}
                </WorkspacePanel>
              )}
            </div>
          </div>
          {tab === "stages" && (
            <div
              id="arc-panel-stages"
              role="tabpanel"
              aria-labelledby="arc-tab-stages"
            >
              <RelationStagePanel
                projectId={projectId}
                data={data}
                archived={archived}
                onNotice={onNotice}
              />
            </div>
          )}
        </>
      )}
      <ConfirmDialog
        open={Boolean(deleteArcTarget)}
        title="删除人物弧光？"
        danger
        confirmLabel="删除弧光"
        detail={
          deleteArcTarget
            ? `“${deleteArcTarget.title}”及其全部节点会删除；人物档案与章节出场引用不受影响。`
            : undefined
        }
        onCancel={() => setDeleteArcTarget(null)}
        onConfirm={() => void deleteArc()}
      />
      <ConfirmDialog
        open={Boolean(deleteNodeTarget)}
        title="删除弧光节点？"
        danger
        confirmLabel="删除节点"
        detail={
          deleteNodeTarget
            ? `“${deleteNodeTarget.title}”会从弧光轨迹中删除；已关联的章节、场景与事件不受影响。`
            : undefined
        }
        onCancel={() => setDeleteNodeTarget(null)}
        onConfirm={() => void deleteNode()}
      />
    </section>
  );
}
