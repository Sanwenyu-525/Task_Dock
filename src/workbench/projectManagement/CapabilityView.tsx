/**
 * 能力与资源子视图：能力需求维护 + 能力 ↔ 资源关联。
 *
 * - 能力需求 CRUD 走 `project_hub_capability_requirement_*`（v126 新增）。
 * - 资源关联沿用既有 `project_hub_resource_*` 五条命令，**不改服务语义**。
 * - 没有能力需求时使用完整空状态：**不**渲染「选择一项能力查看资源关联」、
 *   **不**渲染候选资源、**不**渲染空下拉框。
 */

import { useCreateFocus } from "./useCreateFocus";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Boxes, Pencil, Plus, Trash2, Unlink } from "lucide-react";
import Spinner from "../../components/ui/Spinner";

import {
  projectHubCapabilityRequirementCreate,
  projectHubCapabilityRequirementDelete,
  projectHubCapabilityRequirementUpdate,
  projectHubResourceCandidates,
  projectHubResourceLink,
  projectHubResourceLinks,
  projectHubResourceUnlink,
  projectHubResourceValidate,
  type CapabilityRequirementInput,
  type CapabilityRequirementPatch,
  type ProjectHubCapability,
  type ProjectHubPhase,
  type ProjectHubResourceCandidate,
  type ProjectHubResourceLink,
} from "../../lib/bridge";
import {
  CAPABILITY_CATEGORIES,
  CAPABILITY_LEVELS,
  CAPABILITY_NECESSITIES,
  CAPABILITY_REQUIREMENT_STATUSES,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { ConfirmDialog, Select, WorkspaceState } from "../../components/ui";
import type { EntityRef } from "../../lib/developmentLifecycle";
import CapabilityIssueLinks from "./CapabilityIssueLinks";
import { parseSortOrder } from "./numericInput";
import {
  AVAILABILITY_META,
  BINDABLE_RESOURCE_KINDS,
  capabilityGapBadge,
  capabilityGapLabel,
  capabilityResourceSummary,
  categoryLabel,
  currentLevelLabel,
  deriveCapabilityGap,
  matchesGapFilter,
  masteryLabel,
  matchesQuery,
  necessityLabel,
  requirementStatusLabel,
  resolveAvailabilityState,
  resourceKindLabel,
  targetLevelLabel,
  type CapabilityGapFilter,
} from "./labels";

export type CapabilityNoticeKind = "ok" | "error" | "info";

interface RequirementDraft {
  name: string;
  category: string;
  description: string;
  necessity: string;
  targetLevel: string;
  assessmentLevel: string;
  status: string;
  impact: string;
  alternative: string;
  phaseId: string;
  sortOrder: string;
}

function emptyDraft(): RequirementDraft {
  return {
    name: "",
    category: "human",
    description: "",
    necessity: "required",
    targetLevel: "basic",
    assessmentLevel: "",
    status: "open",
    impact: "",
    alternative: "",
    phaseId: "",
    sortOrder: "",
  };
}

function draftFrom(capability: ProjectHubCapability): RequirementDraft {
  return {
    name: capability.name,
    category: capability.category,
    description: capability.description,
    necessity: capability.necessity,
    targetLevel: capability.targetLevel,
    assessmentLevel: capability.assessmentLevel ?? "",
    status: capability.status,
    impact: capability.impact,
    alternative: capability.alternative,
    phaseId: capability.phaseId ?? "",
    sortOrder: "",
  };
}

type DraftResult<T> = { ok: true; value: T } | { ok: false; message: string };

function toCreateInput(draft: RequirementDraft): DraftResult<CapabilityRequirementInput> {
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      name: draft.name,
      category: draft.category,
      description: draft.description,
      necessity: draft.necessity,
      targetLevel: draft.targetLevel,
      // 空串表示「尚未评估」：必须传 null，不能传 "unknown"。
      assessmentLevel: draft.assessmentLevel === "" ? null : draft.assessmentLevel,
      status: draft.status as CapabilityRequirementInput["status"],
      impact: draft.impact,
      alternative: draft.alternative,
      phaseId: draft.phaseId === "" ? null : draft.phaseId,
      sortOrder: sort.value,
    },
  };
}

function toPatch(
  draft: RequirementDraft,
  expectedRevision: number,
): DraftResult<CapabilityRequirementPatch> {
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      expectedRevision,
      necessity: draft.necessity,
      targetLevel: draft.targetLevel,
      assessmentLevel: draft.assessmentLevel === "" ? null : draft.assessmentLevel,
      status: draft.status as CapabilityRequirementPatch["status"],
      impact: draft.impact,
      alternative: draft.alternative,
      phaseId: draft.phaseId === "" ? null : draft.phaseId,
      ...(sort.value == null ? {} : { sortOrder: sort.value }),
    },
  };
}

export interface CapabilityViewProps {
  projectId: string;
  capabilities: readonly ProjectHubCapability[];
  phases: readonly ProjectHubPhase[];
  readOnly: boolean;
  onNotice: (kind: CapabilityNoticeKind, text: string) => void;
  onChanged: () => Promise<void> | void;
  /** 首次加载中（尚无任何快照）：与「真实空集合」区分。 */
  loading?: boolean;
  onRetry?: () => void;
  /** 打开来源需求（研发工作项）的完整详情；由宿主面板切换到工作项视图。 */
  onOpenIssue?: (ref: EntityRef) => void;
}

export default function CapabilityView({
  projectId,
  capabilities,
  phases,
  readOnly,
  onNotice,
  onChanged,
  loading = false,
  onOpenIssue,
}: CapabilityViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [necessityFilter, setNecessityFilter] = useState("all");
  const [gapFilter, setGapFilter] = useState<CapabilityGapFilter>("all");
  const [editor, setEditor] = useState<
    { mode: "create" } | { mode: "edit"; capability: ProjectHubCapability } | null
  >(null);
  const [draft, setDraft] = useState<RequirementDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProjectHubCapability | null>(null);

  const visible = useMemo(
    () =>
      capabilities.filter((capability) => {
        if (necessityFilter !== "all" && capability.necessity !== necessityFilter) return false;
        if (!matchesGapFilter(deriveCapabilityGap(capability), gapFilter)) return false;
        return matchesQuery(
          [capability.name, capability.category, capability.description, capability.impact],
          query,
        );
      }),
    [capabilities, gapFilter, necessityFilter, query],
  );

  const activeCapability = useMemo(() => {
    if (visible.length === 0) return null;
    return visible.find((item) => item.id === selectedId) ?? visible[0];
  }, [selectedId, visible]);

  const createFocus = useCreateFocus(editor?.mode === "create", saving);
  const openCreate = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (editor?.mode === "edit" || !createFocus.begin(event.currentTarget)) return;
    setFormError(null);
    setDraft(emptyDraft());
    setEditor({ mode: "create" });
  };

  const openEdit = (capability: ProjectHubCapability) => {
    setFormError(null);
    setDraft(draftFrom(capability));
    setEditor({ mode: "edit", capability });
  };

  const submit = async () => {
    if (!editor || saving) return;
    const payload =
      editor.mode === "create"
        ? toCreateInput(draft)
        : toPatch(draft, editor.capability.revision);
    if (!payload.ok) {
      setFormError(payload.message);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editor.mode === "create") {
        const created = await projectHubCapabilityRequirementCreate(projectId, payload.value as CapabilityRequirementInput);
        if (created.capabilityReused) {
          // 复用共享定义时如实说明，避免用户以为刚写的说明生效了。
          onNotice(
            "ok",
            created.description
              ? `已复用共享能力定义「${created.name}」；现有说明：${created.description}`
              : `已复用共享能力定义「${created.name}」（该定义还没有说明）`,
          );
        } else {
          onNotice("ok", `已新增能力需求「${created.name}」`);
        }
        setSelectedId(created.id);
      } else {
        await projectHubCapabilityRequirementUpdate(
          projectId,
          editor.capability.id,
          payload.value as CapabilityRequirementPatch,
        );
        onNotice("ok", "已保存能力需求修改");
      }
      if (editor.mode === "create") createFocus.saved();
      setEditor(null);
      await onChanged();
    } catch (cause) {
      setFormError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || saving) return;
    setSaving(true);
    try {
      const outcome = await projectHubCapabilityRequirementDelete(
        projectId,
        pendingDelete.id,
        pendingDelete.revision,
      );
      setPendingDelete(null);
      setSelectedId(null);
      onNotice(
        "ok",
        outcome.removedProjectLinks > 0
          ? `已删除能力需求，并解除本项目 ${outcome.removedProjectLinks} 条私有资源关联（能力定义与共享资源保留）`
          : "已删除能力需求（能力定义与共享资源保留）",
      );
      await onChanged();
    } catch (cause) {
      onNotice("error", `删除能力需求失败：${errorMessage(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  // ── 首次加载：与「真实空集合」严格区分 ──────────────────────────────
  if (loading && capabilities.length === 0) {
    return <WorkspaceState kind="loading" title="正在读取能力与资源" density="inline" />;
  }

  // ── 无能力需求：完整空状态，不渲染任何资源关联操作区 ──────────────
  if (capabilities.length === 0) {
    return (
      <section className="pm-section" aria-label="能力需求">
        <div className="pm-section-head">
          <h3>
            <Boxes size={14} aria-hidden="true" /> 能力需求与缺口
          </h3>
          {!readOnly ? (
            <button ref={createFocus.header} type="button" className="ws-btn" disabled={editor?.mode === "edit" || saving} onClick={openCreate}>
              <Plus size={12} aria-hidden="true" /> 新增能力需求
            </button>
          ) : null}
        </div>
        {!editor && (
          <WorkspaceState
            kind="no-data"
            title="这个项目还没有能力需求"
            hint="能力需求记录「项目需要什么能力、当前掌握到什么程度、目标是什么」。新增能力需求后，才可以把它和知识库、Skill、MCP、Agent 或工作流关联起来。"
            action={
              readOnly ? undefined : (
                <button ref={createFocus.empty} type="button" className="ws-btn" onClick={openCreate}>
                  新增第一个能力需求
                </button>
              )
            }
            testId="pm-capability-empty"
          />
        )}
        {editor ? (
          <RequirementForm
            firstInput={createFocus.first}
            mode={editor.mode}
            draft={draft}
            saving={saving}
            error={formError}
            phases={phases}
            onDraft={setDraft}
            onCancel={() => {
              if (!saving) {
                setEditor(null);
                setFormError(null);
              }
            }}
            onSubmit={() => void submit()}
          />
        ) : null}
      </section>
    );
  }

  return (
    <div className="pm-capability-grid">
      <aside className="pm-cap-list-pane" aria-label="能力清单">
        <div className="pm-section-head">
          <h3>
            <Boxes size={14} aria-hidden="true" /> 能力需求与缺口
          </h3>
          {!readOnly ? (
            <button ref={createFocus.header} type="button" className="ws-btn" disabled={editor?.mode === "edit" || saving} onClick={openCreate}>
              <Plus size={12} aria-hidden="true" /> 新增
            </button>
          ) : null}
        </div>

        <div className="pm-filters">
          <label className="pm-filter">
            <span>搜索</span>
            <input
              type="search"
              className="ws-input"
              value={query}
              placeholder="能力名称或说明"
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="pm-filter">
            <span>必要程度</span>
            <Select
              block
              ariaLabel="按必要程度筛选"
              value={necessityFilter}
              options={[
                { value: "all", label: "全部" },
                ...CAPABILITY_NECESSITIES.map((value) => ({ value, label: necessityLabel(value) })),
              ]}
              onChange={setNecessityFilter}
            />
          </div>
          <div className="pm-filter">
            <span>缺口</span>
            <Select
              block
              ariaLabel="按缺口筛选"
              value={gapFilter}
              options={[
                { value: "all", label: "全部" },
                { value: "gap", label: "有缺口" },
                { value: "unassessed", label: "待评估" },
                { value: "unknown-current", label: "无法判定" },
                { value: "unknown-target", label: "目标待明确" },
                { value: "met", label: "已达标" },
              ]}
              onChange={(value) => setGapFilter(value as CapabilityGapFilter)}
            />
          </div>
        </div>

        {visible.length === 0 ? (
          <WorkspaceState
            kind="no-results"
            title="没有符合筛选条件的能力需求"
            hint="筛选无结果不等于项目没有能力需求。"
            density="inline"
            action={
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                onClick={() => {
                  setQuery("");
                  setNecessityFilter("all");
                  setGapFilter("all");
                }}
              >
                清空筛选
              </button>
            }
            testId="pm-capability-filtered-empty"
          />
        ) : (
          <div className="pm-cap-list">
            {visible.map((capability) => {
              const gap = deriveCapabilityGap(capability);
              const activeRow = capability.id === activeCapability?.id;
              return (
                <button
                  type="button"
                  key={capability.id}
                  className={`pm-cap${activeRow ? " is-active" : ""}`}
                  aria-pressed={activeRow}
                  onClick={() => setSelectedId(capability.id)}
                >
                  <span className="pm-cap-head">
                    <strong className="pm-item-title">{capability.name}</strong>
                    <span className="ws-badge">{necessityLabel(capability.necessity)}</span>
                  </span>
                  <span className="ws-meta">
                    {categoryLabel(capability.category)} · 当前 {currentLevelLabel(capability)} · 目标{" "}
                    {targetLevelLabel(capability)}
                  </span>
                  <span className="pm-cap-gap">
                    <span className={`ws-badge ${capabilityGapBadge(gap)}`}>
                      {capabilityGapLabel(gap)}
                    </span>
                    <span className="ws-meta">{capabilityResourceSummary(capability)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </aside>

      <section className="pm-cap-detail-pane" aria-label="能力详情与资源关联">
        {activeCapability ? (
          <>
            <div className="pm-cap-detail-head">
              <h4>{activeCapability.name}</h4>
              <p className="ws-meta">
                {activeCapability.description || "暂无能力说明"}
                {activeCapability.alternative ? ` · 备选：${activeCapability.alternative}` : ""}
                {activeCapability.impact ? ` · 影响：${activeCapability.impact}` : ""}
              </p>
              <div className="pm-cap-facts">
                <span className="ws-badge">{necessityLabel(activeCapability.necessity)}</span>
                <span className="ws-badge">{requirementStatusLabel(activeCapability.status)}</span>
                <span className="ws-meta">
                  当前 {currentLevelLabel(activeCapability)} → 目标 {targetLevelLabel(activeCapability)}
                </span>
                {!readOnly ? (
                  <>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label={`编辑能力需求：${activeCapability.name}`}
                      disabled={Boolean(editor)}
                      onClick={() => openEdit(activeCapability)}
                    >
                      <Pencil size={12} aria-hidden="true" /> 编辑
                    </button>
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      aria-label={`删除能力需求：${activeCapability.name}`}
                      onClick={() => setPendingDelete(activeCapability)}
                    >
                      <Trash2 size={12} aria-hidden="true" /> 删除
                    </button>
                  </>
                ) : null}
              </div>
            </div>

            {onOpenIssue ? (
              <CapabilityIssueLinks
                key={activeCapability.id}
                projectId={projectId}
                capability={activeCapability}
                readOnly={readOnly}
                onNotice={onNotice}
                onOpenIssue={onOpenIssue}
              />
            ) : null}

            <ResourceSection
              projectId={projectId}
              capability={activeCapability}
              readOnly={readOnly}
              onNotice={onNotice}
            />
          </>
        ) : (
          <WorkspaceState
            kind="no-selection"
            title="没有可展示的能力需求"
            hint="清空筛选后可重新选择。"
            density="block"
          />
        )}

        {editor ? (
          <RequirementForm
            firstInput={createFocus.first}
            mode={editor.mode}
            draft={draft}
            saving={saving}
            error={formError}
            phases={phases}
            onDraft={setDraft}
            onCancel={() => {
              if (!saving) {
                setEditor(null);
                setFormError(null);
              }
            }}
            onSubmit={() => void submit()}
          />
        ) : null}
      </section>

      <ConfirmDialog
        open={pendingDelete !== null}
        busy={saving}
        title="删除这项能力需求？"
        detail={
          <>
            {pendingDelete?.name}
            {" · "}
            只删除本项目的需求关系和本项目私有资源关联；能力定义与其他项目的需求不受影响，资源本体不会删除。
          </>
        }
        confirmLabel="确认删除"
        onCancel={() => {
          if (!saving) setPendingDelete(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}

// ── 能力需求表单 ────────────────────────────────────────────────────

function RequirementForm({
  firstInput,
  mode,
  draft,
  saving,
  error,
  phases,
  onDraft,
  onCancel,
  onSubmit,
}: {
  firstInput: React.Ref<HTMLInputElement>;
  mode: "create" | "edit";
  draft: RequirementDraft;
  saving: boolean;
  error: string | null;
  phases: readonly ProjectHubPhase[];
  onDraft: (draft: RequirementDraft) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div className="pm-form" role="group" aria-label={mode === "create" ? "新增能力需求" : "编辑能力需求"}>
      <h4>{mode === "create" ? "新增能力需求" : "编辑能力需求"}</h4>
      <div className="pm-form-grid">
        <label className="pm-field pm-field-wide">
          <span>能力名称</span>
          <input
            ref={firstInput}
            className="ws-input"
            value={draft.name}
            disabled={saving || mode === "edit"}
            data-tip={mode === "edit" ? "能力名称属于共享能力定义，不能在这里修改" : undefined}
            onChange={(event) => onDraft({ ...draft, name: event.target.value })}
          />
        </label>
        <div className="pm-field">
          <span>能力类别</span>
          <Select
            block
            ariaLabel="能力类别"
            value={draft.category}
            disabled={saving || mode === "edit"}
            options={CAPABILITY_CATEGORIES.map((value) => ({ value, label: categoryLabel(value) }))}
            onChange={(category) => onDraft({ ...draft, category })}
          />
        </div>
        <div className="pm-field">
          <span>必要程度</span>
          <Select
            block
            ariaLabel="必要程度"
            value={draft.necessity}
            disabled={saving}
            options={CAPABILITY_NECESSITIES.map((value) => ({ value, label: necessityLabel(value) }))}
            onChange={(necessity) => onDraft({ ...draft, necessity })}
          />
        </div>
        <div className="pm-field">
          <span>当前掌握程度</span>
          <Select
            block
            ariaLabel="当前掌握程度"
            value={draft.assessmentLevel}
            disabled={saving}
            options={[
              { value: "", label: "尚未评估" },
              ...CAPABILITY_LEVELS.map((value) => ({ value, label: masteryLabel(value) })),
            ]}
            onChange={(assessmentLevel) => onDraft({ ...draft, assessmentLevel })}
          />
        </div>
        <div className="pm-field">
          <span>目标掌握程度</span>
          <Select
            block
            ariaLabel="目标掌握程度"
            value={draft.targetLevel}
            disabled={saving}
            options={CAPABILITY_LEVELS.map((value) => ({ value, label: masteryLabel(value) }))}
            onChange={(targetLevel) => onDraft({ ...draft, targetLevel })}
          />
        </div>
        <div className="pm-field">
          <span>需求状态</span>
          <Select
            block
            ariaLabel="需求状态"
            value={draft.status}
            disabled={saving}
            options={CAPABILITY_REQUIREMENT_STATUSES.map((value) => ({
              value,
              label: requirementStatusLabel(value),
            }))}
            onChange={(status) => onDraft({ ...draft, status })}
          />
        </div>
        <div className="pm-field">
          <span>所属阶段</span>
          <Select
            block
            ariaLabel="所属阶段"
            value={draft.phaseId}
            disabled={saving}
            options={[
              { value: "", label: "全项目（不限阶段）" },
              ...phases.map((phase) => ({ value: phase.id, label: phase.name })),
            ]}
            onChange={(phaseId) => onDraft({ ...draft, phaseId })}
          />
        </div>
        <label className="pm-field">
          <span>排序</span>
          <input
            className="ws-input"
            type="number"
            min={0}
            step={1}
            value={draft.sortOrder}
            disabled={saving}
            placeholder={mode === "create" ? "留空自动排到末尾" : "留空保持当前排序"}
            onChange={(event) => onDraft({ ...draft, sortOrder: event.target.value })}
          />
        </label>
        <label className="pm-field pm-field-wide">
          <span>能力说明（共享定义）</span>
          <textarea
            className="ws-input"
            rows={2}
            value={draft.description}
            disabled={saving || mode === "edit"}
            onChange={(event) => onDraft({ ...draft, description: event.target.value })}
          />
          <span className="ws-meta">
            {mode === "edit"
              ? "能力定义跨项目共享，说明只能展示、不能在这里修改。"
              : "说明会写入共享能力定义；同名同类别已存在时复用现有定义，输入的说明不会被静默覆盖。"}
          </span>
        </label>
        <label className="pm-field">
          <span>缺口影响</span>
          <input
            className="ws-input"
            value={draft.impact}
            disabled={saving}
            onChange={(event) => onDraft({ ...draft, impact: event.target.value })}
          />
        </label>
        <label className="pm-field">
          <span>替代方案</span>
          <input
            className="ws-input"
            value={draft.alternative}
            disabled={saving}
            onChange={(event) => onDraft({ ...draft, alternative: event.target.value })}
          />
        </label>
      </div>
      {error ? (
        <p className="pm-form-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="pm-form-actions">
        <button type="button" className="ws-btn ws-btn-primary" disabled={saving} onClick={onSubmit}>
          {saving ? "保存中…" : mode === "create" ? "创建能力需求" : "保存修改"}
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" disabled={saving} onClick={onCancel}>
          取消
        </button>
      </div>
    </div>
  );
}

// ── 能力 ↔ 资源关联（沿用既有五条命令）──────────────────────────────

function ResourceSection({
  projectId,
  capability,
  readOnly,
  onNotice,
}: {
  projectId: string;
  capability: ProjectHubCapability;
  readOnly: boolean;
  onNotice: (kind: CapabilityNoticeKind, text: string) => void;
}) {
  const [links, setLinks] = useState<ProjectHubResourceLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ProjectHubResourceCandidate[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bindKind, setBindKind] = useState<string>("knowledge");
  const linksSeq = useRef(0);
  const candidatesSeq = useRef(0);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  const loadLinks = useCallback(async () => {
    const seq = ++linksSeq.current;
    setLinksLoading(true);
    setLinksError(null);
    try {
      const rows = await projectHubResourceLinks(projectId);
      if (seq !== linksSeq.current || projectIdRef.current !== projectId) return;
      if (!Array.isArray(rows)) {
        setLinksError("关联清单返回为空");
        return;
      }
      setLinks(rows);
    } catch (cause) {
      if (seq !== linksSeq.current || projectIdRef.current !== projectId) return;
      // 失败不是「没有资源」：保留上次成功清单，只给可区分的错误态。
      setLinksError(errorMessage(cause));
    } finally {
      if (seq === linksSeq.current) setLinksLoading(false);
    }
  }, [projectId]);

  const loadCandidates = useCallback(async () => {
    const seq = ++candidatesSeq.current;
    setCandidatesLoading(true);
    setCandidatesError(null);
    try {
      const rows = await projectHubResourceCandidates(projectId, bindKind);
      if (seq !== candidatesSeq.current || projectIdRef.current !== projectId) return;
      if (!Array.isArray(rows)) {
        setCandidatesError("候选清单返回为空");
        return;
      }
      setCandidates(rows);
    } catch (cause) {
      if (seq !== candidatesSeq.current || projectIdRef.current !== projectId) return;
      setCandidatesError(errorMessage(cause));
    } finally {
      if (seq === candidatesSeq.current) setCandidatesLoading(false);
    }
  }, [bindKind, projectId]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  // 项目切换：清掉上一项目的关联与候选，避免旧数据残留（首载不触发）。
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    linksSeq.current += 1;
    candidatesSeq.current += 1;
    setLinks([]);
    setLinksError(null);
    setCandidates([]);
    setCandidatesError(null);
    setBusyKey(null);
  }, [projectId]);

  const guardReadOnly = useCallback(() => {
    if (!readOnly) return false;
    onNotice("error", "项目已归档：请先恢复为进行中，再修改能力资源");
    return true;
  }, [onNotice, readOnly]);

  const bind = async (resourceId: string) => {
    if (guardReadOnly()) return;
    const key = `bind:${resourceId}`;
    setBusyKey(key);
    try {
      await projectHubResourceLink(projectId, {
        capabilityId: capability.capabilityId,
        resourceKind: bindKind,
        resourceId,
      });
      if (projectIdRef.current !== projectId) return;
      await Promise.all([loadLinks(), loadCandidates()]);
      onNotice("ok", "资源已关联到能力（共享资源只建立关系，不复制本体）");
    } catch (cause) {
      onNotice("error", `关联失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const unlink = async (linkId: string) => {
    if (guardReadOnly()) return;
    setBusyKey(`unlink:${linkId}`);
    try {
      await projectHubResourceUnlink(projectId, linkId);
      if (projectIdRef.current !== projectId) return;
      await loadLinks();
      onNotice("ok", "已解除关联（资源本体未删除）");
    } catch (cause) {
      onNotice("error", `解除关联失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const validate = async (linkId: string) => {
    if (guardReadOnly()) return;
    setBusyKey(`validate:${linkId}`);
    try {
      await projectHubResourceValidate(projectId, linkId);
      if (projectIdRef.current !== projectId) return;
      await loadLinks();
      onNotice("ok", "可用性校验完成");
    } catch (cause) {
      // 校验失败要如实报错，不能伪装成 unavailable 或空列表。
      onNotice("error", `可用性校验失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const detailLinks = links.filter((link) => link.capabilityId === capability.capabilityId);

  return (
    <div className="pm-resource-section">
      {linksError ? (
        <WorkspaceState
          kind="error"
          title="资源关联读取失败"
          hint={linksError}
          action={
            <button type="button" className="ws-btn" onClick={() => void loadLinks()}>
              重试
            </button>
          }
          testId="pm-resource-error"
        />
      ) : null}

      {!linksError &&
        (linksLoading && detailLinks.length === 0 ? (
          <p className="ws-meta" role="status">
            <Spinner size={12} /> 正在读取关联资源…
          </p>
        ) : detailLinks.length === 0 ? (
          <WorkspaceState
            kind="no-selection"
            title="该能力还没有关联资源"
            hint="未关联不等于不可用：可在下方候选清单中选择知识库、Skill、MCP、Agent 或工作流建立关联。"
            density="inline"
            testId="pm-capability-no-link"
          />
        ) : (
          <ul className="pm-list pm-resource-list">
            {detailLinks.map((link) => {
              const availability = resolveAvailabilityState(link.availability, link.detail);
              const meta = AVAILABILITY_META[availability];
              const busyThis =
                busyKey === `validate:${link.id}` || busyKey === `unlink:${link.id}`;
              return (
                <li key={link.id}>
                  <span className="ws-badge">{resourceKindLabel(link.resourceKind)}</span>
                  <span className="ws-flex">{link.label || link.resourceId}</span>
                  {link.scope === "global" ? <span className="ws-badge">共享</span> : null}
                  <span className={`ws-badge ${meta.badge}`}>{meta.label}</span>
                  <span className="ws-meta">
                    {link.lastCheckedAt ? `校验于 ${link.lastCheckedAt.slice(0, 10)}` : "尚未校验"}
                    {link.detail ? ` · ${link.detail}` : ""}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    disabled={readOnly || busyThis}
                    onClick={() => void validate(link.id)}
                  >
                    校验
                  </button>
                  {/* 共享关联对其他项目可见，但解除权只属于创建者：不展示注定被拒绝的按钮。 */}
                  {link.projectId === projectId ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      disabled={readOnly || busyThis}
                      onClick={() => void unlink(link.id)}
                    >
                      <Unlink size={12} aria-hidden="true" /> 解除
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ))}

      <div className="pm-bind">
        <div className="field">
          <span>资源类型</span>
          <Select
            block
            ariaLabel="资源类型"
            value={bindKind}
            options={BINDABLE_RESOURCE_KINDS.map((kind) => ({
              value: kind,
              label: resourceKindLabel(kind),
            }))}
            onChange={setBindKind}
            disabled={readOnly}
          />
        </div>
      </div>

      {candidatesError ? (
        <WorkspaceState
          kind="error"
          title="候选资源读取失败"
          hint={candidatesError}
          action={
            <button type="button" className="ws-btn" onClick={() => void loadCandidates()}>
              重试
            </button>
          }
          testId="pm-candidates-error"
        />
      ) : null}

      {!candidatesError &&
        (candidatesLoading && candidates.length === 0 ? (
          <p className="ws-meta" role="status">
            <Spinner size={12} /> 正在读取可关联资源…
          </p>
        ) : candidates.length === 0 ? (
          <p className="ws-meta">
            没有可关联的{resourceKindLabel(bindKind)}：该类资源库当前为空，或都不在当前项目可见范围内。
          </p>
        ) : (
          <ul className="pm-list">
            {candidates.map((candidate) => {
              const availability = resolveAvailabilityState(candidate.availability, candidate.detail);
              return (
                <li key={`${candidate.kind}:${candidate.id}`}>
                  <span className="ws-flex">{candidate.label}</span>
                  <span className="ws-meta">
                    {resourceKindLabel(candidate.kind)} ·{" "}
                    {candidate.scope === "project" ? "项目内" : "全局"} ·{" "}
                    {AVAILABILITY_META[availability].label}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    disabled={readOnly || busyKey === `bind:${candidate.id}`}
                    onClick={() => void bind(candidate.id)}
                  >
                    <Plus size={12} aria-hidden="true" /> 关联
                  </button>
                </li>
              );
            })}
          </ul>
        ))}

      <p className="ws-meta">
        解除关联只删除「能力 ← 资源」这条关系，不会删除知识库、Skill、MCP、Agent 或工作流本体。
      </p>
    </div>
  );
}
