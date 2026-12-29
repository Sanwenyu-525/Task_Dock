//! 规划中心「功能列表/功能详情」视图。
//!
//! - 功能详情就地展开，复用 PlanningFeatureCard（步骤、历史、状态）；
//! - 补齐新增/编辑功能入口：FeatureEditorView（页面内编辑态）负责名称、描述、
//!   验收标准、状态、优先级、里程碑、目标日期；保存失败保留输入；
//! - 列表按里程碑分组；搜索与状态/里程碑筛选可组合；
//! - 无功能时显示「尚未添加功能」，筛选无结果时给出清除筛选入口；
//! - 看板点击卡片后通过 focusFeatureId 定位并展开同一张卡片。

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Plus, SlidersHorizontal } from "lucide-react";
import Spinner from "../ui/Spinner";
import { Select, ConfirmDialog, SearchField } from "../ui";
import {
  PLANNING_FEATURE_STATUS_LABELS,
  type PlanningFeature,
  type PlanningFeatureStatus,
} from "../../lib/bridge";
import { usePlanningStore } from "../../store/usePlanningStore";
import { useUiStore } from "../../store/useUiStore";
import { usePlanningReadOnly } from "./planningAccess";
import { PlanningFeatureCard } from "./PlanningFeatureCard";
import { FeatureEditorView } from "./PlanningEditors";
import { findScrollParent } from "./PlanningBits";

export interface FeatureListViewProps {
  /** 从看板/里程碑跳转过来时要展开的功能 */
  focusFeatureId?: string | null;
  /** 从里程碑视图跳转过来时预选的里程碑筛选 */
  milestoneFilterId?: string | null;
  onFocusConsumed?: () => void;
  onClearMilestoneFilter?: () => void;
  onOpenMilestones: () => void;
}

const STATUS_FILTER_OPTIONS = [
  { value: "all", label: "全部状态" },
  ...(
    Object.keys(PLANNING_FEATURE_STATUS_LABELS) as PlanningFeatureStatus[]
  ).map((value) => ({ value, label: PLANNING_FEATURE_STATUS_LABELS[value] })),
];

const PRIORITY_FILTER_OPTIONS = [
  { value: "all", label: "全部优先级" },
  { value: "P0", label: "P0（紧急）" },
  { value: "P1", label: "P1（高）" },
  { value: "P2", label: "P2（中）" },
];

export default function FeatureListView({
  focusFeatureId,
  milestoneFilterId,
  onFocusConsumed,
  onClearMilestoneFilter,
  onOpenMilestones,
}: FeatureListViewProps) {
  const features = usePlanningStore((s) => s.features);
  const featuresLoading = usePlanningStore((s) => s.featuresLoading);
  const featuresError = usePlanningStore((s) => s.featuresError);
  const activeProjectId = usePlanningStore((s) => s.activePlanId);
  const readOnly = usePlanningReadOnly();
  const access = useRef({ planId: activeProjectId, readOnly });
  access.current = { planId: activeProjectId, readOnly };
  const loadedForProject = usePlanningStore((s) => s.loadedForPlan);
  const milestones = usePlanningStore((s) => s.milestones);
  const deleteFeature = usePlanningStore((s) => s.deleteFeature);
  const showToast = useUiStore((s) => s.showToast);

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [milestoneFilter, setMilestoneFilter] = useState<string>(milestoneFilterId ?? "all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [leavingId, setLeavingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PlanningFeature | null>(null);
  /** null = 列表态；非空 = 页面内编辑态（feature 为 null 表示新建）。 */
  const [editor, setEditor] = useState<{ feature: PlanningFeature | null; planId: string | null } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  /** 进入编辑前列表的滚动位置：返回时恢复，筛选条件由本组件 state 自然保留。 */
  const listScrollTop = useRef(0);

  // 切换项目：清空就地展开与筛选，避免展示上一个项目的详情
  useEffect(() => {
    setExpandedId(null);
    setLeavingId(null);
    setStatusFilter("all");
    setPriorityFilter("all");
    setSearch("");
    setMilestoneFilter("all");
  }, [activeProjectId]);

  useEffect(() => {
    if (!focusFeatureId && !milestoneFilterId) return;
    setExpandedId(focusFeatureId ?? null);
    setStatusFilter("all");
    setPriorityFilter("all");
    setMilestoneFilter(milestoneFilterId ?? "all");
    setSearch("");
  }, [focusFeatureId, milestoneFilterId]);

  const milestoneOptions = useMemo(
    () => [
      { value: "all", label: "全部里程碑" },
      { value: "none", label: "未关联里程碑" },
      ...milestones.map((m) => ({ value: m.id, label: m.name })),
    ],
    [milestones],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return features.filter((f) => {
      if (statusFilter !== "all" && f.status !== statusFilter) return false;
      if (priorityFilter !== "all" && f.priority !== priorityFilter) return false;
      if (milestoneFilter !== "all") {
        if (milestoneFilter === "none" ? f.milestone_id !== null : f.milestone_id !== milestoneFilter) {
          return false;
        }
      }
      if (q) {
        const stepText = f.steps.map((s) => s.title).join("\n");
        const hay = `${f.title}\n${f.description}\n${f.acceptance_criteria}\n${stepText}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [features, search, statusFilter, priorityFilter, milestoneFilter]);

  const grouped = useMemo(() => {
    const groups: {
      key: string;
      name: string;
      targetDate: string | null;
      items: PlanningFeature[];
    }[] = [];
    const byMilestone = new Map<string, (typeof groups)[number]>();
    for (const m of milestones) {
      const g = { key: m.id, name: m.name, targetDate: m.target_date, items: [] as PlanningFeature[] };
      byMilestone.set(m.id, g);
      groups.push(g);
    }
    const none = {
      key: "none",
      name: "未关联里程碑",
      targetDate: null,
      items: [] as PlanningFeature[],
    };
    for (const f of filtered) {
      if (f.milestone_id && byMilestone.has(f.milestone_id)) {
        byMilestone.get(f.milestone_id)!.items.push(f);
      } else {
        none.items.push(f);
      }
    }
    if (none.items.length > 0) groups.push(none);
    return groups.filter((g) => g.items.length > 0);
  }, [filtered, milestones]);

  const filtersActive =
    search.trim() !== "" ||
    statusFilter !== "all" ||
    priorityFilter !== "all" ||
    milestoneFilter !== "all";

  // 项目管理和列表可分别滚动。等筛选与展开状态提交后再定位，长详情从标题开始显示。
  useLayoutEffect(() => {
    if ((!focusFeatureId && !milestoneFilterId) || editor || expandedId !== (focusFeatureId ?? null)) return;
    if (search || priorityFilter !== "all" || statusFilter !== "all" || milestoneFilter !== (milestoneFilterId ?? "all")) return;
    const selector = focusFeatureId ? '.planning-card-head[aria-expanded="true"]' : ".planning-feature-toolbar";
    const target = listRef.current?.querySelector<HTMLElement>(selector);
    if (!target) return;
    target.scrollIntoView?.({ block: "start", inline: "nearest", behavior: "instant" });
    // 只清父页的一次性意图。里程碑保持在本地筛选，重复点击同一结果仍能重新定位。
    if (focusFeatureId) onFocusConsumed?.();
    else onClearMilestoneFilter?.();
  });

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setPriorityFilter("all");
    setMilestoneFilter("all");
    onClearMilestoneFilter?.();
  };

  /** 进入编辑态前记住列表滚动位置；返回时一次性恢复（页面级单一滚动容器）。 */
  const openEditor = (feature: PlanningFeature | null) => {
    if (readOnly || !activeProjectId || (feature && feature.project_id !== activeProjectId)) return;
    const sc = findScrollParent(listRef.current);
    if (sc) listScrollTop.current = sc.scrollTop;
    setEditor({ feature, planId: activeProjectId });
    window.requestAnimationFrame(() => {
      const container = findScrollParent(listRef.current);
      if (container) container.scrollTop = 0;
    });
  };

  const closeEditor = () => {
    setEditor(null);
    window.requestAnimationFrame(() => {
      const container = findScrollParent(listRef.current);
      if (container) container.scrollTop = listScrollTop.current;
    });
  };

  const openCreate = () => openEditor(null);

  const requestDelete = (f: PlanningFeature) => { if (!readOnly && f.project_id === activeProjectId) setDeleting(f); };
  const confirmDelete = () => {
    const f = deleting;
    if (!f || readOnly || f.project_id !== activeProjectId) return;
    setDeleting(null);
    setLeavingId(f.id);
    window.setTimeout(() => {
      if (access.current.readOnly || access.current.planId !== f.project_id) {
        setLeavingId((id) => id === f.id ? null : id);
        return;
      }
      deleteFeature(f.id)
        .then(() => showToast(`功能「${f.title}」已删除`, { kind: "success" }))
        .catch((e) => showToast(`删除失败：${String(e)}`, { kind: "error" }))
        .finally(() => setLeavingId((id) => (id === f.id ? null : id)));
    }, 180);
  };

  if (!activeProjectId) {
    return (
      <div className="planning-projects">
        <div className="planning-empty-features">
          <p>请先在项目总览中创建或选择一个项目。</p>
        </div>
      </div>
    );
  }

  // ── 页面内编辑态：整块内容区切换为表单，不叠遮罩 ──
  if (editor) {
    return (
      <div className="planning-projects planning-feature-page planning-editor-page" ref={listRef}>
        <FeatureEditorView
          feature={editor.feature}
          readOnly={readOnly || editor.planId !== activeProjectId}
          initialMilestoneId={
            milestoneFilter !== "all" && milestoneFilter !== "none" ? milestoneFilter : null
          }
          onClose={closeEditor}
          onSaved={(f) => {
            setExpandedId(f.id);
            setSearch("");
            setStatusFilter("all");
            setPriorityFilter("all");
            setMilestoneFilter("all");
            onClearMilestoneFilter?.();
          }}
        />
      </div>
    );
  }

  return (
    <div className="planning-projects planning-feature-page" ref={listRef}>
      {featuresError && (
        <div className="planning-error" role="alert">
          <span>功能列表加载失败：{featuresError}</span>
          <button className="btn sm" onClick={() => void usePlanningStore.getState().selectPlan(activeProjectId)}>
            重试
          </button>
        </div>
      )}

      <div className="planning-toolbar planning-feature-toolbar">
        <SearchField
          className="planning-search"
          size="compact"
          value={search}
          placeholder="搜索功能名称、描述或验收标准"
          ariaLabel="搜索功能"
          clearLabel="清空搜索"
          onChange={setSearch}
        />
        <div className="planning-filter-row">
          <span className="planning-filter-label">
            <SlidersHorizontal size={12} aria-hidden="true" /> 筛选
          </span>
          <Select
            size="sm"
            value={statusFilter}
            options={STATUS_FILTER_OPTIONS}
            onChange={setStatusFilter}
            ariaLabel="按状态筛选"
          />
          <Select
            size="sm"
            value={priorityFilter}
            options={PRIORITY_FILTER_OPTIONS}
            onChange={setPriorityFilter}
            ariaLabel="按优先级筛选"
          />
          <Select
            size="sm"
            value={milestoneFilter}
            options={milestoneOptions}
            onChange={setMilestoneFilter}
            ariaLabel="按里程碑筛选"
          />
          {filtersActive && (
            <button className="btn sm subtle" onClick={clearFilters}>
              清除筛选
            </button>
          )}
        </div>
        {readOnly ? <span className="planning-section-empty" role="status">归档只读，可查看已有功能</span> :
          <button className="btn sm primary planning-add-feature" onClick={openCreate}>
            <Plus size={13} aria-hidden="true" /> 新增功能
          </button>}
      </div>

      {!featuresError &&
        (featuresLoading && loadedForProject !== activeProjectId ? (
          <div className="planning-loading" role="status">
            <Spinner size={14} aria-hidden="true" /> 加载功能…
          </div>
        ) : features.length === 0 ? (
          <div className="planning-empty-features">
            <h3>尚未添加功能</h3>
            <p>{readOnly ? "当前归档计划没有功能记录。" : "先登记要交付的功能，再拆分开发步骤、关联里程碑并记录进度。"}</p>
            {!readOnly && <div className="planning-empty-actions">
              <button className="btn primary" onClick={openCreate}>
                <Plus size={14} aria-hidden="true" /> 新增功能
              </button>
              <button className="btn" onClick={onOpenMilestones}>
                先建里程碑
              </button>
            </div>}
          </div>
        ) : filtered.length === 0 ? (
          <div className="planning-empty-features">
            <h3>没有匹配的功能</h3>
            <p>当前筛选条件下没有结果，调整或清除筛选后再试。</p>
            <button className="btn" onClick={clearFilters}>
              清除筛选
            </button>
          </div>
        ) : (
          <div className="planning-groups">
            {grouped.map((g) => (
              <section className="planning-group" key={g.key} aria-label={g.name}>
                <div className="planning-group-head">
                  <h4>{g.name}</h4>
                  <span className="planning-group-count">{g.items.length}</span>
                  {g.targetDate && <span className="planning-group-date">目标 {g.targetDate}</span>}
                </div>
                {g.items.map((f) => (
                  <PlanningFeatureCard
                    key={f.id}
                    feature={f}
                    readOnly={readOnly}
                    expanded={expandedId === f.id}
                    leaving={leavingId === f.id}
                    onToggle={() => setExpandedId((id) => (id === f.id ? null : f.id))}
                    onEdit={() => openEditor(f)}
                    onDelete={() => requestDelete(f)}
                  />
                ))}
              </section>
            ))}
            <div className="planning-list-summary">
              共 {features.length} 个功能
              {filtered.length !== features.length && ` · 当前显示 ${filtered.length} 个`}
            </div>
          </div>
        ))}

      <ConfirmDialog
        open={deleting !== null && !readOnly && deleting.project_id === activeProjectId}
        title="删除功能"
        detail={
          deleting
            ? `确定删除「${deleting.title}」？其 ${deleting.step_total} 个开发步骤与进度历史将一并删除，且无法恢复。`
            : ""
        }
        danger
        confirmLabel="删除功能"
        onConfirm={confirmDelete}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
