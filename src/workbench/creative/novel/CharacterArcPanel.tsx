//! 小说 Phase 3「人物弧光 / 关系阶段」模块。
//!
//! 弧光是人物档案之上的变化轨迹，不复制人物身份；关系阶段是关系主表之上的历史
//! 快照，方向由主表决定。两者都只读写 v106 领域命令，章节/场景/事件/大纲节点
//! 只作弱引用，目标删除后节点文字仍保留。

import { useEffect, useMemo, useRef, useState } from "react";
import { GitBranch, Plus, Trash2, Users } from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelCharacterArcDelete,
  novelCharacterArcNodeDelete,
  novelCharacterArcNodeSave,
  novelCharacterArcSave,
  novelCharacterArcSnapshot,
  novelCharacterList,
  novelCharacterRelationList,
  novelRelationStageDelete,
  novelRelationStageSave,
  novelScenePlanningSnapshot,
  novelStoryPlanningSnapshot,
  novelTimelineSnapshot,
} from "./ipc";
import type { NovelChapterSummary, NovelCharacter, NovelCharacterRelation } from "./types";
import type { NovelOutlineNode, NovelPlotline } from "./storyPlanning";
import type { NovelScenePlan, NovelTimelineEvent } from "./timelineScene";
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

type ArcData = {
  arcs: NovelCharacterArc[];
  nodes: NovelCharacterArcNode[];
  stages: NovelRelationStage[];
  characters: NovelCharacter[];
  relations: NovelCharacterRelation[];
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  events: NovelTimelineEvent[];
  plotlines: NovelPlotline[];
  outlineNodes: NovelOutlineNode[];
};

type ArcDataState = ArcData & {
  loading: boolean;
  loadError: string | null;
  reload: () => Promise<void>;
};

function useArcData(projectId: string) {
  const [data, setData] = useState<ArcData>({
    arcs: [],
    nodes: [],
    stages: [],
    characters: [],
    relations: [],
    chapters: [],
    scenes: [],
    events: [],
    plotlines: [],
    outlineNodes: [],
  });
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  async function load(showSpinner = false) {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const [arcs, characters, relations, chapters, scenes, timeline, planning] =
        await Promise.all([
          novelCharacterArcSnapshot(projectId),
          novelCharacterList(projectId),
          novelCharacterRelationList(projectId),
          novelChapterList(projectId),
          novelScenePlanningSnapshot(projectId),
          novelTimelineSnapshot(projectId),
          novelStoryPlanningSnapshot(projectId),
        ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setData({
        arcs: arcs.arcs,
        nodes: arcs.nodes,
        stages: arcs.relationStages,
        characters: characters.characters,
        relations: relations.relations,
        chapters: chapters.chapters,
        scenes: scenes.scenes,
        events: timeline.events,
        plotlines: planning.plotlines,
        outlineNodes: planning.nodes,
      });
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return { ...data, loading, loadError, reload: () => load(false) };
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
  data: ArcData;
  archived: boolean;
  saving: boolean;
  onSave: () => void;
  onDelete: (node: NovelCharacterArcNode) => void;
}) {
  const chapterOptions = useMemo(
    () => data.chapters.map((item) => ({ value: item.id, label: item.title })),
    [data.chapters],
  );
  const sceneOptions = useMemo(
    () =>
      data.scenes.map((item) => ({
        value: item.id,
        label: `${item.title}（${
          data.chapters.find((chapter) => chapter.id === item.chapterId)?.title ?? "未归章"
        }）`,
      })),
    [data.scenes, data.chapters],
  );
  const eventOptions = useMemo(
    () => data.events.map((item) => ({ value: item.id, label: item.title })),
    [data.events],
  );
  const outlineOptions = useMemo(
    () => data.outlineNodes.map((item) => ({ value: item.id, label: item.title })),
    [data.outlineNodes],
  );
  const errors = validateArcNodeDraft(draft);

  return (
    <section className="novel-arc-nodes" aria-label="弧光节点">
      <header className="novel-arc-section-head">
        <div>
          <h3>弧光节点</h3>
          <p className="novel-meta">节点可关联章节/场景/事件/大纲 Beat；目标删除只保留文字。</p>
        </div>
        <button
          type="button"
          className="novel-btn"
          disabled={archived || saving}
          onClick={() => {
            setNodeTarget("new");
            setDraft(emptyArcNodeDraft(nodes.length));
          }}
        >
          <Plus size={12} /> 新增节点
        </button>
      </header>
      {nodes.length === 0 ? (
        <p className="novel-muted">这条弧光还没有节点。先记录起点或第一个转折。</p>
      ) : (
        <ul className="novel-arc-node-rows">
          {nodes.map((node) => (
            <li key={node.id}>
              <button
                type="button"
                className={`novel-arc-node-row${nodeTarget === node.id ? " is-selected" : ""}`}
                aria-label={`弧光节点 ${node.title}`}
                onClick={() => {
                  setNodeTarget(node.id);
                  setDraft(arcNodeDraftFrom(node));
                }}
              >
                <span className="novel-arc-node-kind">{ARC_NODE_KIND_LABELS[node.nodeKind]}</span>
                <span>
                  <strong>{node.title}</strong>
                  <span className="novel-meta">
                    {[
                      node.chapterTitle,
                      node.sceneTitle,
                      node.timelineEventTitle,
                      node.outlineNodeTitle,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "未关联位置"}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="novel-icon-btn"
                aria-label={`删除弧光节点 ${node.title}`}
                data-tip="删除节点"
                disabled={archived || saving}
                onClick={() => onDelete(node)}
              >
                <Trash2 size={12} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {nodeTarget && (
        <div className="novel-arc-node-editor">
          <FormSection title={nodeTarget === "new" ? "新增节点" : "编辑节点"}>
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
              <Field label="章节">
                <Select
                  ariaLabel="节点关联章节"
                  value={draft.chapterId}
                  options={chapterOptions}
                  placeholder="不关联章节"
                  disabled={archived || saving}
                  onChange={(chapterId) => setDraft({ ...draft, chapterId: chapterId || null })}
                />
              </Field>
              <Field label="场景">
                <Select
                  ariaLabel="节点关联场景"
                  value={draft.sceneId}
                  options={sceneOptions}
                  placeholder="不关联场景"
                  disabled={archived || saving}
                  onChange={(sceneId) => setDraft({ ...draft, sceneId: sceneId || null })}
                />
              </Field>
              <Field label="时间事件">
                <Select
                  ariaLabel="节点关联时间事件"
                  value={draft.timelineEventId}
                  options={eventOptions}
                  placeholder="不关联事件"
                  disabled={archived || saving}
                  onChange={(timelineEventId) =>
                    setDraft({ ...draft, timelineEventId: timelineEventId || null })
                  }
                />
              </Field>
              <Field label="大纲节点">
                <Select
                  ariaLabel="节点关联大纲"
                  value={draft.outlineNodeId}
                  options={outlineOptions}
                  placeholder="不关联大纲"
                  disabled={archived || saving}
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
                className="novel-btn novel-btn-primary"
                disabled={archived || saving}
                onClick={onSave}
              >
                {saving ? "保存中…" : "保存节点"}
              </button>
              <button
                type="button"
                className="novel-btn"
                disabled={saving}
                onClick={() => setNodeTarget(null)}
              >
                收起
              </button>
            </div>
          </FormSection>
        </div>
      )}
      <p className="novel-meta">当前弧光：{selectedArc.title}</p>
    </section>
  );
}

function ArcList({
  characters,
  characterId,
  onCharacterChange,
  arcs,
  selectedId,
  onSelect,
  onCreate,
  onDelete,
  archived,
  busy,
}: {
  characters: NovelCharacter[];
  characterId: string;
  onCharacterChange: (id: string) => void;
  arcs: NovelCharacterArc[];
  selectedId: string | null;
  onSelect: (arc: NovelCharacterArc) => void;
  onCreate: () => void;
  onDelete: (arc: NovelCharacterArc) => void;
  archived: boolean;
  busy: boolean;
}) {
  const options = characters.map((item) => ({ value: item.id, label: item.name }));
  return (
    <section className="novel-arc-list" aria-label="人物弧光列表">
      <header className="novel-arc-list-head">
        <div>
          <h2>人物弧光</h2>
          <p className="novel-meta">一个人物可以有多条并行或互斥的成长轨迹。</p>
        </div>
        <button
          type="button"
          className="novel-btn novel-btn-primary"
          disabled={archived || busy || !characterId}
          onClick={onCreate}
        >
          <Plus size={13} /> 新建弧光
        </button>
      </header>
      <Field label="选择人物">
        <Select
          ariaLabel="弧光所属人物"
          value={characterId}
          options={options}
          placeholder={characters.length === 0 ? "暂无人物" : "选择人物"}
          disabled={busy || characters.length === 0}
          onChange={onCharacterChange}
        />
      </Field>
      {arcs.length === 0 ? (
        <EmptyState
          title="该人物还没有弧光"
          hint="弧光记录「从什么信念走到什么状态」，不是人物小传的复制。"
          action={
            <button
              type="button"
              className="novel-btn novel-btn-primary"
              disabled={archived || busy || !characterId}
              onClick={onCreate}
            >
              创建第一条弧光
            </button>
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
    </section>
  );
}

function ArcDetail({
  selected,
  creating,
  character,
  draft,
  setDraft,
  archived,
  saving,
  saveError,
  onSave,
  onDelete,
  nodes,
  nodeTarget,
  setNodeTarget,
  nodeDraft,
  setNodeDraft,
  data,
  onSaveNode,
  onDeleteNode,
}: {
  selected: NovelCharacterArc | null;
  creating: boolean;
  character: NovelCharacter | null;
  draft: CharacterArcDraft;
  setDraft: (draft: CharacterArcDraft) => void;
  archived: boolean;
  saving: boolean;
  saveError: string | null;
  onSave: () => void;
  onDelete: () => void;
  nodes: NovelCharacterArcNode[];
  nodeTarget: "new" | string | null;
  setNodeTarget: (value: "new" | string | null) => void;
  nodeDraft: CharacterArcNodeDraft;
  setNodeDraft: (draft: CharacterArcNodeDraft) => void;
  data: ArcData;
  onSaveNode: () => void;
  onDeleteNode: (node: NovelCharacterArcNode) => void;
}) {
  const errors = validateArcDraft(draft);
  return (
    <aside className="novel-arc-detail" aria-label="人物弧光详情">
      <header className="novel-arc-detail-head">
        <div>
          <p className="novel-meta">{creating ? "新建人物弧光" : "人物弧光详情"}</p>
          <h2>{creating ? "未命名弧光" : selected?.title ?? "选择一条弧光"}</h2>
          {character && <p className="novel-meta">人物：{character.name}</p>}
        </div>
      </header>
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
          errors={errors}
        />
        <div className="novel-form-actions">
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || saving || !draft.characterId}
            onClick={onSave}
          >
            {saving ? "保存中…" : creating ? "创建弧光" : "保存弧光"}
          </button>
          {!creating && selected && (
            <button
              type="button"
              className="novel-btn novel-btn-danger"
              disabled={archived || saving}
              onClick={onDelete}
            >
              删除弧光
            </button>
          )}
        </div>
      </FormSection>
      {selected && (
        <NodeEditor
          selectedArc={selected}
          nodes={nodes}
          nodeTarget={nodeTarget}
          setNodeTarget={setNodeTarget}
          draft={nodeDraft}
          setDraft={setNodeDraft}
          data={data}
          archived={archived}
          saving={saving}
          onSave={onSaveNode}
          onDelete={onDeleteNode}
        />
      )}
    </aside>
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

  useEffect(() => {
    if (creating) return;
    if (selectedId && !selected) return;
    const first = stages[0] ?? null;
    if (selected) {
      setDraft(stageDraftFrom(selected));
      return;
    }
    if (first) {
      setSelectedId(first.id);
      setDraft(stageDraftFrom(first));
      return;
    }
    setDraft(emptyStageDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, stages, creating]);

  const chapterOptions = useMemo(
    () => data.chapters.map((item) => ({ value: item.id, label: item.title })),
    [data.chapters],
  );
  const sceneOptions = useMemo(
    () =>
      data.scenes.map((item) => ({
        value: item.id,
        label: `${item.title}（${
          data.chapters.find((chapter) => chapter.id === item.chapterId)?.title ?? "未归章"
        }）`,
      })),
    [data.scenes, data.chapters],
  );
  const eventOptions = useMemo(
    () => data.events.map((item) => ({ value: item.id, label: item.title })),
    [data.events],
  );
  const errors = validateStageDraft(draft);

  async function saveStage() {
    if (!relation) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelRelationStageSave(
        projectId,
        relation.id,
        draft,
        creating ? null : selectedId,
      );
      onNotice("ok", creating ? "已新增关系阶段" : "已保存关系阶段");
      setCreating(false);
      setSelectedId(saved.id);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteStage() {
    if (!deleteTarget) return;
    setSaving(true);
    setSaveError(null);
    try {
      await novelRelationStageDelete(projectId, deleteTarget.id);
      onNotice("ok", `已删除关系阶段「${deleteTarget.label}」`);
      if (selectedId === deleteTarget.id) setSelectedId(null);
      setDeleteTarget(null);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="novel-stage-root">
      {saveError && (
        <div className="novel-banner novel-banner-error" role="alert">
          {saveError}
        </div>
      )}
      {data.relations.length === 0 ? (
        <EmptyState
          title="还没有人物关系"
          hint="关系阶段基于关系主表；先到「人物」模块建立至少一条人物关系。"
        />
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
                <h2>阶段历史</h2>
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
                  setDraft(emptyStageDraft(stages.length));
                }}
              >
                <Plus size={12} /> 新增阶段
              </button>
            </header>
            {stages.length === 0 ? (
              <p className="novel-muted">还没有阶段。第一个阶段用于记录关系开始时的状态。</p>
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
          {(selected || creating) && (
            <aside className="novel-stage-detail" aria-label="关系阶段详情">
              <header className="novel-arc-detail-head">
                <div>
                  <p className="novel-meta">{creating ? "新增关系阶段" : "关系阶段详情"}</p>
                  <h2>{creating ? "未命名阶段" : selected?.label ?? "选择阶段"}</h2>
                </div>
              </header>
              <FormSection title="阶段定义">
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
                      onChange={(event) =>
                        setDraft({ ...draft, effectiveTo: event.target.value })
                      }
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
                    onChange={(event) =>
                      setDraft({ ...draft, changeReason: event.target.value })
                    }
                  />
                </Field>
                <label className="novel-check">
                  <input
                    type="checkbox"
                    checked={draft.isCurrent}
                    disabled={archived || saving}
                    onChange={(event) =>
                      setDraft({ ...draft, isCurrent: event.target.checked })
                    }
                  />
                  设为当前阶段（同一关系只保留一个当前阶段）
                </label>
                <div className="novel-field-grid">
                  <Field label="关联章节">
                    <Select
                      ariaLabel="阶段关联章节"
                      value={draft.chapterId}
                      options={chapterOptions}
                      placeholder="不关联章节"
                      disabled={archived || saving}
                      onChange={(chapterId) => setDraft({ ...draft, chapterId: chapterId || null })}
                    />
                  </Field>
                  <Field label="关联场景">
                    <Select
                      ariaLabel="阶段关联场景"
                      value={draft.sceneId}
                      options={sceneOptions}
                      placeholder="不关联场景"
                      disabled={archived || saving}
                      onChange={(sceneId) => setDraft({ ...draft, sceneId: sceneId || null })}
                    />
                  </Field>
                  <Field label="起始事件">
                    <Select
                      ariaLabel="阶段起始事件"
                      value={draft.startEventId}
                      options={eventOptions}
                      placeholder="不关联起始事件"
                      disabled={archived || saving}
                      onChange={(startEventId) =>
                        setDraft({ ...draft, startEventId: startEventId || null })
                      }
                    />
                  </Field>
                  <Field label="结束事件">
                    <Select
                      ariaLabel="阶段结束事件"
                      value={draft.endEventId}
                      options={eventOptions}
                      placeholder="不关联结束事件"
                      disabled={archived || saving}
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

export function CharacterArcPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const data = useArcData(projectId);
  const [tab, setTab] = useState<"arcs" | "stages">("arcs");
  const [characterId, setCharacterId] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [draft, setDraft] = useState<CharacterArcDraft>(() => emptyArcDraft(""));
  const [nodeTarget, setNodeTarget] = useState<"new" | string | null>(null);
  const [nodeDraft, setNodeDraft] = useState<CharacterArcNodeDraft>(() => emptyArcNodeDraft());
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [deleteArcTarget, setDeleteArcTarget] = useState<NovelCharacterArc | null>(null);
  const [deleteNodeTarget, setDeleteNodeTarget] = useState<NovelCharacterArcNode | null>(null);

  useEffect(() => {
    if (data.characters.length === 0) {
      setCharacterId("");
      return;
    }
    if (!data.characters.some((character) => character.id === characterId)) {
      setCharacterId(data.characters[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data.characters]);

  const characterArcs = useMemo(
    () =>
      data.arcs
        .filter((arc) => arc.characterId === characterId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    [data.arcs, characterId],
  );
  const selected = characterArcs.find((arc) => arc.id === selectedId) ?? null;
  const character = data.characters.find((item) => item.id === characterId) ?? null;
  const nodes = useMemo(
    () =>
      data.nodes
        .filter((node) => node.arcId === selectedId)
        .sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt)),
    [data.nodes, selectedId],
  );

  useEffect(() => {
    if (creating) return;
    // 新建/保存后 selectedId 已指向后端返回的新对象，但 reload 尚未完成；
    // 此时旧数组里找不到它，不能立刻回退到第一条，否则新对象永远选不中。
    if (selectedId && !selected) return;
    const first = characterArcs[0] ?? null;
    if (selected) {
      setDraft(arcDraftFrom(selected));
      return;
    }
    if (first) {
      setSelectedId(first.id);
      setDraft(arcDraftFrom(first));
      return;
    }
    setDraft(emptyArcDraft(characterId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, characterArcs, characterId, creating]);

  function startCreate() {
    setCreating(true);
    setSelectedId(null);
    setNodeTarget(null);
    setDraft(emptyArcDraft(characterId, characterArcs.length));
  }

  function selectArc(arc: NovelCharacterArc) {
    setCreating(false);
    setSelectedId(arc.id);
    setDraft(arcDraftFrom(arc));
    setNodeTarget(null);
  }

  async function saveArc() {
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await novelCharacterArcSave(
        projectId,
        draft,
        creating ? null : selectedId,
      );
      onNotice("ok", creating ? `已创建弧光「${saved.title}」` : `已保存弧光「${saved.title}」`);
      setCreating(false);
      setSelectedId(saved.id);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteArc() {
    if (!deleteArcTarget) return;
    const target = deleteArcTarget;
    setDeleteArcTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelCharacterArcDelete(projectId, target.id);
      onNotice("ok", `已删除弧光「${target.title}」`);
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

  async function saveNode() {
    if (!selected) return;
    setSaving(true);
    setSaveError(null);
    try {
      await novelCharacterArcNodeSave(
        projectId,
        selected.id,
        nodeDraft,
        nodeTarget === "new" ? null : nodeTarget,
      );
      onNotice("ok", nodeTarget === "new" ? "已新增弧光节点" : "已保存弧光节点");
      setNodeTarget(null);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  async function deleteNode() {
    if (!deleteNodeTarget) return;
    const target = deleteNodeTarget;
    setDeleteNodeTarget(null);
    setSaving(true);
    setSaveError(null);
    try {
      await novelCharacterArcNodeDelete(projectId, target.id);
      onNotice("ok", `已删除节点「${target.title}」`);
      if (nodeTarget === target.id) setNodeTarget(null);
      await data.reload();
    } catch (error) {
      setSaveError(errorText(error));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="novel-planning-root novel-arc-root">
      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档，人物弧光与关系阶段只读；恢复为进行中后才能新增、编辑或删除。
        </div>
      )}
      {data.loadError && <LoadError message={data.loadError} onRetry={() => void data.reload()} />}
      {data.loading && <p className="novel-muted">加载人物弧光与关系阶段…</p>}
      {!data.loading && !data.loadError && (
        <>
          <div className="novel-planning-tabs" role="tablist" aria-label="弧光与关系阶段">
            {[
              { id: "arcs" as const, label: "人物弧光" },
              { id: "stages" as const, label: "关系阶段" },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                className={`novel-planning-tab${tab === item.id ? " is-active" : ""}`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          {data.characters.length === 0 ? (
            <EmptyState
              title="还没有人物"
              hint="弧光必须挂在人物档案上；先到「人物」模块创建人物，再回来记录变化轨迹。"
              action={
                <button type="button" className="novel-btn" disabled>
                  <Users size={13} /> 暂无人物可挂载
                </button>
              }
            />
          ) : tab === "arcs" ? (
            <div className="novel-arc-layout">
              <ArcList
                characters={data.characters}
                characterId={characterId}
                onCharacterChange={(id) => {
                  setCharacterId(id);
                  setCreating(false);
                  setSelectedId(null);
                  setNodeTarget(null);
                }}
                arcs={characterArcs}
                selectedId={selectedId}
                onSelect={selectArc}
                onCreate={startCreate}
                onDelete={setDeleteArcTarget}
                archived={archived}
                busy={saving}
              />
              {(selected || creating) && (
                <ArcDetail
                  selected={selected}
                  creating={creating}
                  character={character}
                  draft={draft}
                  setDraft={setDraft}
                  archived={archived}
                  saving={saving}
                  saveError={saveError}
                  onSave={() => void saveArc()}
                  onDelete={() => {
                    if (selected) setDeleteArcTarget(selected);
                  }}
                  nodes={nodes}
                  nodeTarget={nodeTarget}
                  setNodeTarget={setNodeTarget}
                  nodeDraft={nodeDraft}
                  setNodeDraft={setNodeDraft}
                  data={data}
                  onSaveNode={() => void saveNode()}
                  onDeleteNode={setDeleteNodeTarget}
                />
              )}
              {!selected && !creating && characterArcs.length > 0 && (
                <aside className="novel-arc-detail novel-timeline-placeholder">
                  <p className="novel-muted">从左侧选择一条弧光查看轨迹与节点。</p>
                </aside>
              )}
            </div>
          ) : (
            <RelationStagePanel
              projectId={projectId}
              data={data}
              archived={archived}
              onNotice={onNotice}
            />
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
    </div>
  );
}
