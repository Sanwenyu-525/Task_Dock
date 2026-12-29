import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Bug, CalendarRange, Columns3, FileText, GitFork, List, RefreshCw, Upload } from "lucide-react";
import { Dialog, Select, WorkspaceState } from "../../../../components/ui";
import { fetchTask } from "../../../../lib/bridge";
import { lifecycleRefKey, queryLifecycleObject, type EntityRef, type WorkItem } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { useWorkbenchPageActive } from "../../../../lib/windowHost";
import { useUiStore } from "../../../../store/useUiStore";
import { WorkbenchPageDetail, useWorkbenchDetailHost } from "../../../pageDetail";
import { LifecycleIssueDialog } from "./LifecycleIssueDialog";
import { IssuePool } from "./IssuePool";
import { LifecycleObjectDetail, LifecycleObjectSummary, type LifecycleActionId } from "./LifecycleObjectDetail";
import type { ItemMove } from "./LifecyclePlanningTask";
import {
  LifecycleBoard, LifecycleList, LifecycleToolbar, getLifecycleFilterOptions, getLifecycleStatusColumns,
  workItemTitleFor, type LifecycleFilters,
} from "./LifecycleViews";
import { useLifecycleItems, useLifecycleObject } from "./useLifecycleQuery";
import { LifecycleRelationDialog } from "./LifecycleRelationDialog";
import { usePendingFeatureCreation } from "./featureCreationPending";
import { matchesScopedLifecycleRef } from "../../../../lib/developmentLifecycleTrace";
import { DEFAULT_FILTERS, readViewFilters, restoreViewScroll, saveViewPreference } from "./lifecyclePreferences";

const LifecycleGraphView = lazy(() => import("./LifecycleGraphView"));
const LifecycleRoadmapView = lazy(() => import("./LifecycleRoadmapView"));
const LifecycleImportDialog = lazy(() => import("./LifecycleImportDialog"));

const WORK_ITEM_MODES = [
  { id: "list", label: "列表", icon: List }, { id: "triage", label: "待分诊", icon: List },
  { id: "board", label: "看板", icon: Columns3 },
  { id: "graph", label: "关系图", icon: GitFork }, { id: "roadmap", label: "路线图", icon: CalendarRange },
] as const;
type Mode = typeof WORK_ITEM_MODES[number]["id"];

function isWorkItemMode(mode: string | null): mode is Mode {
  return WORK_ITEM_MODES.some(value => value.id === mode);
}

function readModePreference(key: string): Mode {
  try {
    const saved = localStorage.getItem(key);
    if (isWorkItemMode(saved)) return saved;
    const previous = localStorage.getItem(key + ":lastWorkItemMode");
    return isWorkItemMode(previous) ? previous : "list";
  } catch { return "list"; }
}
function filtersFor(mode: Mode, filters: LifecycleFilters): LifecycleFilters {
  if (mode === "triage") return { ...filters, type: "triage", status: "all", priority: "all" };
  return filters.type === "triage" ? { ...filters, type: "all" } : filters;
}
const COUNT_LABEL: Record<string, string> = { requirement: "需求", bug: "Bug", feature: "功能", task: "任务", collab_plan: "方案" };

interface LifecycleWorkspaceProps {
  workspaceProjectId: string;
  workspaceProjectTitle?: string;
  active: boolean;
  archived: boolean;
  onPlans: (planningProjectId?: string, milestoneId?: string) => void;
  onOpenFeature: (ref: EntityRef, source?: EntityRef) => void;
  onOpenVisual?: (ref: EntityRef) => void;
  focusRequest?: { token: number; ref: EntityRef; fullDetail?: boolean } | null;
  onFocusConsumed?: (token: number) => void;
  onInspectQuality?: (ref: EntityRef) => void;
  onOpenOriginRelease?: (releaseId: string) => void;
  returnFromRelease?: { token: number } | null;
  onReleaseReturnConsumed?: (token: number) => void;
  onNotice: (kind: "ok" | "error" | "info", message: string) => void;
}

export function LifecycleWorkspace({ workspaceProjectId, workspaceProjectTitle, active, archived, onPlans, onOpenFeature, onOpenVisual, focusRequest, onFocusConsumed, onInspectQuality, onOpenOriginRelease, returnFromRelease, onReleaseReturnConsumed, onNotice }: LifecycleWorkspaceProps) {
  const pageActive = useWorkbenchPageActive();
  const visible = active && pageActive !== false;
  const host = useWorkbenchDetailHost();
  const modeKey = `task-dock:lifecycle:${workspaceProjectId}:view`;
  const [mode, setMode] = useState<Mode>(() => readModePreference(modeKey));
  const [preferredFilters, setPreferredFilters] = useState(() => filtersFor(mode, readViewFilters(modeKey + ":" + mode + ":filters", DEFAULT_FILTERS)));
  // 深链历史范围与日常偏好分开；即使深链 token 已消费，也不沉淀临时筛选。
  const [focusFilters, setFocusFilters] = useState<LifecycleFilters | null>(null);
  const filters = focusFilters ?? preferredFilters;
  const [query, setQuery] = useState(() => filters.query.trim());
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<EntityRef | null>(null);
  const [expandedListKey, setExpandedListKey] = useState<string | null>(null);
  const [origins, setOrigins] = useState<EntityRef[]>([]);
  const [fromPool, setFromPool] = useState(false);
  const [fullDetail, setFullDetail] = useState(false);
  const [initialAction, setInitialAction] = useState<LifecycleActionId | ItemMove>();
  const [createIntent, setCreateIntent] = useState<{ projectId: string; kind: "requirement" | "bug" } | null>(null);
  const create = createIntent?.projectId === workspaceProjectId ? createIntent.kind : null;
  useEffect(() => { setCreateIntent(null); }, [workspaceProjectId]);
  const [importing, setImporting] = useState(false);
  const [relating, setRelating] = useState<WorkItem | null>(null);
  const versionReturn = useRef<{ ref: EntityRef; mode: Mode; fullDetail: boolean; expanded: string | null;
    ancestors: EntityRef[]; temporary: LifecycleFilters | null; preferred: LifecycleFilters } | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const restoreInlineListFocus = useRef(false);
  const listDetailHeading = useRef<HTMLHeadingElement>(null);
  const anchors = useRef<HTMLElement>(null);
  const intent = useRef(0);
  const request = {
    workspaceProjectId, planScope: filters.planScope, planningProjectId: filters.planningProjectId, query,
    typeFilter: filters.type === "all" ? undefined : filters.type,
    statusFilter: filters.status === "all" ? undefined : filters.status,
    priorityFilter: filters.priority === "all" ? undefined : filters.priority,
  };
  const list = useLifecycleItems(request, visible, refresh);
  const selected = visible && selection?.workspaceProjectId === workspaceProjectId ? selection : null;
  const detail = useLifecycleObject(selected, refresh);
  const { pending: pendingCreation } = usePendingFeatureCreation(selected);
  const relatingSource = relating && selected && matchesScopedLifecycleRef(relating.ref, selected) ? relating : null;
  const liveRelationSource = relatingSource && detail.data && matchesScopedLifecycleRef(detail.data.item.ref, relatingSource.ref)
    ? detail.data.item : null;
  const rowExpanded = Boolean(selected && mode === "list" && expandedListKey);
  const listDetail = Boolean(selected && !fromPool && !host && mode === "list" && !rowExpanded);
  const data = list.data;
  const items = data?.items ?? [];
  const plans = data?.plans ?? [];
  const detailTitle = detail.data ? workItemTitleFor(items)(detail.data.item) : "工作项详情";
  const readOnly = archived || data?.readOnly !== false;
  const selectedPlan = plans.find((plan) => plan.id === filters.planningProjectId);
  const hasWritablePlan = plans.some((plan) => !plan.archived);
  const canCreate = !readOnly && !selectedPlan?.archived && hasWritablePlan;
  // Mirror the backend selection: an explicit plan wins; otherwise "current"
  // includes only the active non-archived plan. Import keeps its separate scope.
  const currentOnly = !filters.planningProjectId && filters.planScope === "current";
  const issuePlans = readOnly ? []
    : filters.planningProjectId ? (selectedPlan ? [selectedPlan] : [])
    : currentOnly ? plans.filter((plan) => plan.active && !plan.archived) : plans;
  const canCreateIssue = canCreate && issuePlans.some((plan) => !plan.archived);
  const showPlanPrerequisite = !readOnly && !hasWritablePlan;
  const showListOrBoard = data && (!showPlanPrerequisite || items.length > 0);
  const options = getLifecycleFilterOptions(items, filters.type);
  const hasScrollableView = Boolean(data && (items.length || mode === "board"));
  const requestKey = JSON.stringify(request);

  useEffect(() => {
    if (!focusFilters) saveViewPreference(`${modeKey}:${mode}:filters`, JSON.stringify(preferredFilters));
  }, [modeKey, mode, focusFilters, preferredFilters]);

  useLayoutEffect(() => {
    if (!visible || !hasScrollableView || (mode !== "list" && mode !== "triage" && mode !== "board")) return;
    const area = anchors.current?.querySelector<HTMLElement>(mode === "board" ? ".dwl-board-scroll" : ".dwl-list-scroll");
    if (area) return restoreViewScroll(area, `${modeKey}:${mode}:scroll`, requestKey);
  }, [visible, hasScrollableView, modeKey, mode, requestKey]);

  useEffect(() => {
    if (!visible || !focusRequest || focusRequest.ref.workspaceProjectId !== workspaceProjectId) return;
    setFromPool(false);
    setMode(focusRequest.fullDetail ? "list" : "graph");
    setFocusFilters({ ...DEFAULT_FILTERS, planScope: "history" });
    setExpandedListKey(null);
    setOrigins([]);
    setQuery("");
    setSelection(focusRequest.ref);
    setFullDetail(focusRequest.fullDetail ?? false);
    setInitialAction(undefined);
    setOpenError(null);
    onFocusConsumed?.(focusRequest.token);
  }, [visible, focusRequest, onFocusConsumed, workspaceProjectId]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setQuery(filters.query.trim()), 200);
    return () => window.clearTimeout(timeout);
  }, [filters.query]);

  useEffect(() => {
    if (!visible) {
      setFromPool(false);
      setCreateIntent(null);
      setFullDetail(false);
      setInitialAction(undefined);
      setImporting(false);
      setRelating(null);
      return;
    }
    return () => { intent.current += 1; };
  }, [visible]);

  function changeMode(next: Mode) {
    if (next === mode) return;
    const restored = filtersFor(next, readViewFilters(`${modeKey}:${next}:filters`, preferredFilters));
    setFocusFilters(null);
    setPreferredFilters(restored);
    setQuery(restored.query.trim());
    if (expandedListKey || next === "roadmap" || next === "triage") clearSelection(false);
    else setOrigins([]);
    setMode(next);
    saveViewPreference(modeKey, next);
    saveViewPreference(modeKey + ":lastWorkItemMode", next);
  }

  useEffect(() => {
    if (!visible || !returnFromRelease) return;
    const saved = versionReturn.current;
    versionReturn.current = null;
    if (saved?.ref.workspaceProjectId === workspaceProjectId) {
      setMode(saved.mode);
      setPreferredFilters(saved.preferred);
      setFocusFilters(saved.temporary);
      setQuery((saved.temporary ?? saved.preferred).query.trim());
      setSelection(saved.ref);
      setExpandedListKey(saved.expanded);
      setOrigins(saved.ancestors);
      setInitialAction(undefined);
      setOpenError(null);
      setFullDetail(saved.fullDetail);
    }
    onReleaseReturnConsumed?.(returnFromRelease.token);
  }, [visible, returnFromRelease, onReleaseReturnConsumed, workspaceProjectId]);

  useLayoutEffect(() => {
    if (!visible || mode !== "list") return;
    if (listDetail) {
      listDetailHeading.current?.focus({ preventScroll: true });
    } else if (restoreInlineListFocus.current) {
      restoreInlineListFocus.current = false;
      const target = trigger.current?.isConnected ? trigger.current : anchors.current;
      target?.focus({ preventScroll: true });
    }
  }, [listDetail, mode, visible]);

  function clearSelection(restoreFocus: boolean) {
    intent.current += 1;
    setFromPool(false);
    setSelection(null);
    setExpandedListKey(null);
    setOrigins([]);
    setFullDetail(false);
    setInitialAction(undefined);
    setOpenError(null);
    if (restoreFocus && listDetail) {
      restoreInlineListFocus.current = true;
    } else if (restoreFocus) {
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      else anchors.current?.focus({ preventScroll: true });
    }
  }

  function updateFilters(next: LifecycleFilters) {
    if (mode !== "graph") clearSelection(false);
    if (focusFilters) setFocusFilters(next);
    else setPreferredFilters(next);
  }
  const hasFilters = filters.planScope !== "project" || Boolean(filters.query)
    || (mode !== "triage" && filters.type !== "all") || filters.status !== "all" || filters.priority !== "all";
  // 空项目与筛选无结果分开提示：零工作项时「可调整筛选条件」会让用户找不到下一步。
  const emptyWorkItemsMessage = hasFilters
    ? "没有匹配的工作项，可调整筛选条件。"
    : "还没有工作项。点击上方「新建需求」或「新建 Bug」登记第一条。";

  function select(ref: EntityRef, source?: HTMLElement, related = false) {
    if (ref.workspaceProjectId !== workspaceProjectId) return;
    if (ref.kind === "visual") { onOpenVisual?.(ref); return; }
    if (!related) setExpandedListKey(null);
    if (related && selected && lifecycleRefKey(ref) !== lifecycleRefKey(selected)) {
      setOrigins(previous => [...previous, selected]);
    } else if (!related && (!selected || lifecycleRefKey(ref) !== lifecycleRefKey(selected))) setOrigins([]);
    intent.current += 1;
    if (source && !fullDetail && !related) trigger.current = source;
    setSelection(ref);
    setOpenError(null);
    setInitialAction(undefined);
  }

  const selectRelated = (ref: EntityRef, source?: HTMLElement) => select(ref, source, true);
  function returnToOrigin() {
    const origin = origins[origins.length - 1];
    if (!origin) return;
    intent.current += 1;
    setOrigins(previous => previous.slice(0, -1));
    setSelection(origin);
    setInitialAction(undefined);
    setOpenError(null);
  }

  function open(ref: EntityRef, source?: HTMLElement) {
    if (ref.workspaceProjectId !== workspaceProjectId) return;
    if (ref.kind === "visual") { onOpenVisual?.(ref); return; }
    select(ref, source);
    setFullDetail(true);
  }

  async function queryTask(ref: EntityRef, request: number) {
    try {
      const current = await queryLifecycleObject(ref);
      if (intent.current !== request) return;
      if (lifecycleRefKey(current.item.ref) !== lifecycleRefKey(ref)) throw new Error("任务已经离开工作项范围");
      const task = await fetchTask(ref.id);
      if (intent.current === request) {
        setFullDetail(false);
        useUiStore.getState().openContext(task, workspaceProjectId);
      }
    } catch (cause) { if (intent.current === request) setOpenError(errorMessage(cause)); }
  }

  const reload = () => setRefresh((value) => value + 1);
  const afterAction = () => { setInitialAction(undefined); reload(); };
  const closeDetail = () => {
    if (fromPool) return clearSelection(false);
    intent.current += 1;
    setInitialAction(undefined);
    setFullDetail(false);
  };
  function openOriginVersion(releaseId: string) {
    if (!selected || !onOpenOriginRelease) return;
    versionReturn.current = { ref: selected, mode, fullDetail, expanded: expandedListKey,
      ancestors: origins, temporary: focusFilters, preferred: preferredFilters };
    onOpenOriginRelease(releaseId);
  }

  function requestAction(ref: EntityRef, actionId: string, source?: HTMLElement) {
    if (archived || ref.workspaceProjectId !== workspaceProjectId) return;
    const actions = ["triage", "start", "resolve", "verify", "submit", "reopen", "close",
      "planned", "in_progress", "review", "completed", "blocked", "paused", "pending"] as const;
    const action = actions.find((id) => id === actionId);
    if (!action) return;
    select(ref, source);
    setInitialAction(action);
    setFullDetail(true);
  }
  const retry = <button type="button" className="btn small" onClick={reload}>重试</button>;
  const loadMoreFailed = list.errorAction === "load-more";
  const listRetry = loadMoreFailed
    ? <button type="button" className="btn small" onClick={list.loadMore}>重试加载更多</button>
    : retry;
  const detailFailure = detail.error && <WorkspaceState kind="error" density="inline" title="工作项详情读取失败" hint={detail.error} action={retry} />;
  const summary = selected ? <>
    {detail.busy && <WorkspaceState kind="loading" density="inline" title="正在读取详情" />}
    {detailFailure}
    {openError && <p role="alert">{openError}</p>}
    {origins.length > 0 && <button type="button" className="btn ghost small" onClick={returnToOrigin}>返回来源对象</button>}
    {detail.data && <LifecycleObjectSummary detail={detail.data} plans={plans} onOpen={host && !rowExpanded ? () => open(selected) : undefined} onSelect={selectRelated} onVersion={onOpenOriginRelease ? openOriginVersion : undefined} />}
    {detail.data?.item.ref.kind === "feature" && onInspectQuality && <button className="btn" type="button" onClick={() => onInspectQuality(detail.data!.item.ref)}>查看质量与验收</button>}
    {detail.data && ["issue", "feature", "task"].includes(detail.data.item.ref.kind)
      && (pendingCreation || !readOnly && !detail.data.item.archived) && <button className="btn" type="button"
      onClick={() => setRelating(detail.data!.item)}>{pendingCreation ? "核对功能创建回执" : "添加追溯关系"}</button>}
  </> : null;
  function inspectRelation(source: EntityRef, target: EntityRef, element: HTMLElement) {
    if (source.workspaceProjectId !== workspaceProjectId || target.workspaceProjectId !== workspaceProjectId) return;
    select(target, element);
    setOrigins([source]);
    setFullDetail(true);
  }
  const viewProps = { items, selectedRef: selected, onSelect: select, onOpen: open, onInspectRelation: inspectRelation };
  const toggleListRow = (ref: EntityRef, source: HTMLElement) => {
    const key = lifecycleRefKey(ref);
    if (expandedListKey === key) { clearSelection(false); return; }
    select(ref, source);
    setFullDetail(false);
    setExpandedListKey(key);
  };
  const rowContent = rowExpanded ? <section className="lifecycle-detail-body dwl-inline-detail dwl-list-detail" aria-label="行内工作项详情">
    {summary}
    {detail.data && <button type="button" className="btn small" onClick={() => setFullDetail(true)}>打开完整详情</button>}
  </section> : null;

  const listReceipt = data && !listDetail && (mode === "list" || mode === "triage" || mode === "board") ? <footer className="lifecycle-meta">
    <span role="status">已加载 {items.length} 项{data.coverage.total !== null ? `，共 ${data.coverage.total} 项` : "，总数不可用"}
      {data.coverage.truncated ? " · 当前仅显示已加载页" : ""}</span>
    {data.counts.length > 0 && <span>{data.counts.map(({ kind, total }) => `${COUNT_LABEL[kind] ?? kind} ${total ?? "不可用"}`).join(" · ")}</span>}
    <time dateTime={data.coverage.observedAt}>读取于 {new Date(data.coverage.observedAt).toLocaleString()}</time>
    {data.nextCursor && <button type="button" className="btn small" onClick={list.loadMore}
      disabled={list.busy || list.errorAction === "reload-invalid-cursor"}>加载更多</button>}
    {!data.nextCursor && data.coverage.total !== null && items.length !== data.coverage.total &&
      <span>分页期间结果有变化，请刷新。</span>}
  </footer> : null;

  return <section className="dwl-workspace" aria-label="研发工作项" tabIndex={-1} ref={anchors} onKeyDown={(event) => {
    if (event.key === "Escape" && selected && !fullDetail && !create && !event.defaultPrevented) {
      event.preventDefault();
      clearSelection(true);
    }
  }}>
    <div className="dwl-view-bar">
      <div className="dwl-work-view-picker">
        <span className="dwl-work-view-picker-label"><List size={14} aria-hidden="true" /><span>视图</span></span>
        <Select ariaLabel="工作项视图" value={mode} size="sm" className="dwl-work-view-select"
          options={WORK_ITEM_MODES.map(({ id, label }) => ({ value: id, label }))}
          onChange={(next) => changeMode(next as Mode)} />
      </div>
      {visible && !listDetail && <IssuePool key={JSON.stringify([workspaceProjectId, filters.planScope, filters.planningProjectId])}
        root={workspaceProjectId} planScope={filters.planScope} planningProjectId={filters.planningProjectId}
        readOnly={readOnly || !!selectedPlan?.archived} inspecting={fromPool && fullDetail}
        open={(ref, source) => { setFromPool(true); open(ref, source); }} reload={reload} />}
      <button type="button" className="icon-btn dwl-refresh" aria-label="刷新工作项"
        data-tip="刷新工作项" onClick={reload} disabled={list.busy}><RefreshCw size={15} aria-hidden="true" /></button>
    </div>
    <div hidden={listDetail}><LifecycleToolbar key={mode} preferenceKey={`${modeKey}:${mode}:disclosure`}
      filters={filters} onFiltersChange={updateFilters} plans={plans} typeLocked={mode === "triage"}
      statusOptions={options.statusOptions} priorityOptions={options.priorityOptions}
      onClear={hasFilters ? () => { setQuery(""); updateFilters(filtersFor(mode, DEFAULT_FILTERS)); } : undefined}
      actions={canCreate && <div className="dwl-proto-actions">
        {canCreateIssue && <>
          <button type="button" className="btn primary small dwl-proto-action dwl-proto-action-primary" onClick={() => setCreateIntent({ projectId: workspaceProjectId, kind: "requirement" })}><FileText size={14} aria-hidden="true" />新建需求</button>
          <button type="button" className="btn small dwl-proto-action" onClick={() => setCreateIntent({ projectId: workspaceProjectId, kind: "bug" })}><Bug size={14} aria-hidden="true" />新建 Bug</button>
        </>}
        <button type="button" className="btn small dwl-proto-action" onClick={() => setImporting(true)}><Upload size={14} aria-hidden="true" />导入清单</button>
      </div>} /></div>
    {mode === "triage" && <p className="lifecycle-meta">待分诊包含尚未处置的需求与 Bug。采纳、拒绝或标记重复后会移出队列，重复目标保持原状。历史范围也不包含归档计划或工作项。</p>}
    {selectedPlan?.archived && <p className="lifecycle-meta">这个计划已归档，仅可查看。</p>}
    {currentOnly && canCreate && !canCreateIssue && <p className="lifecycle-meta">没有可写的当前计划</p>}
    {showPlanPrerequisite && <WorkspaceState kind="prerequisite" density="inline"
      title="先建立计划" hint="新建需求和 Bug 需要归属计划。"
      action={<button type="button" className="btn small" onClick={() => onPlans()}>前往目标与计划</button>} />}
    {list.error && <WorkspaceState kind={data ? "stale-error" : "error"} density="inline"
      title={loadMoreFailed ? "加载更多工作项失败" : data ? "工作项更新失败，正在显示上次数据" : "工作项读取失败"}
      hint={list.error} action={listRetry} />}
    {data?.coverage.state === "partial" && <p role="status" className="lifecycle-meta">
      当前只显示能确认归属的工作项，统计以可读取范围为准。
      {data.unavailableSources?.map((source) => <span key={source.kind}> {source.kind === "issue" ? "需求与 Bug" : COUNT_LABEL[source.kind] ?? "工作项"}（{source.domain === "collab" ? "协作来源" : source.domain === "planning" ? "规划来源" : "任务来源"}）读取失败：{source.message}。</span>)}
      {Boolean(data.unavailableSources?.length) && " 其余来源仍可使用；请刷新重试，缺失来源的数量未知。"}
    </p>}
    {selected && !host && mode !== "list" && <section className={`lifecycle-detail-body dwl-inline-detail${mode === "graph" ? " is-compact" : ""}`} aria-label="工作项详情" aria-live="polite">
      {detail.data && <h3>{detailTitle}</h3>}
      {mode === "graph" ? <>{detail.busy && <p role="status">正在读取详情…</p>}
        {detailFailure}
        {detail.data && <p className="lifecycle-meta">{detail.data.item.nativeStatus.label} · {detail.data.item.planningProjectTitle ?? "项目工作项"}</p>}</> : summary}
      <div className="lifecycle-actions">
        {detail.data && <button type="button" className="btn small" onClick={() => open(selected)}>打开完整详情</button>}
        <button type="button" className="btn ghost small" onClick={() => clearSelection(true)}>返回工作项</button>
      </div>
    </section>}
    {selected && host && !rowExpanded && <WorkbenchPageDetail title={detailTitle}
      actions={<button type="button" className="btn ghost small" onClick={() => clearSelection(true)}>返回工作项</button>}>
      {summary}
    </WorkbenchPageDetail>}
    <div className={mode === "board" ? "dwl-board-panel" : "dwl-content-panel"} aria-busy={visible && list.busy}>
      {listDetail && selected && <section className="lifecycle-detail-body dwl-inline-detail dwl-list-detail" aria-label="工作项详情">
        <header className="dwl-list-detail-header">
          <h3 ref={listDetailHeading} tabIndex={-1}>{detailTitle}</h3>
          <div className="lifecycle-actions">
            <button type="button" className="btn ghost small" onClick={() => clearSelection(true)}>返回工作项</button>
            {detail.data && <button type="button" className="btn small" onClick={() => open(selected)}>打开完整详情</button>}
          </div>
        </header>
        {summary}
      </section>}
      {showListOrBoard && mode === "list" && <div hidden={listDetail}>
        <LifecycleList {...viewProps} prototypeColumns emptyMessage={emptyWorkItemsMessage} expandedKey={expandedListKey}
          expandedContent={rowContent} onToggleExpanded={toggleListRow} listFooter={listReceipt} />
      </div>}
      {data && mode === "triage" && (items.length > 0 || (!list.error && !list.busy && data.coverage.state === "complete")) &&
        <div className="dwl-list-card"><LifecycleList {...viewProps} variant="triage" emptyMessage={query
          ? "当前搜索条件下没有待分诊工作项，可调整搜索或计划范围。"
          : "当前范围暂无待分诊工作项。"} />{listReceipt}</div>}
      {showListOrBoard && mode === "board" && <LifecycleBoard {...viewProps}
        emptyMessage={emptyWorkItemsMessage}
        typeFilter={filters.type} statusColumns={getLifecycleStatusColumns(items, filters.type)}
        onRequestAction={!readOnly && !selectedPlan?.archived ? requestAction : undefined} />}
      {!data && list.busy && <WorkspaceState kind="loading" title="正在读取研发工作项" />}
      <Suspense fallback={<WorkspaceState kind="loading" title="正在加载工作项视图" />}>
        {mode === "graph" && <LifecycleGraphView request={request} center={selected} items={items} active={visible}
          revision={refresh} readOnly={readOnly} plans={plans} onSelect={select} onOpen={open} onList={() => changeMode("list")} onChanged={reload}
          onVersion={onOpenOriginRelease ? openOriginVersion : undefined} />}
        {mode === "roadmap" && <LifecycleRoadmapView request={request} active={visible} revision={refresh}
          onSelect={select} onOpen={open} onPlans={onPlans} />}
      </Suspense>
      {mode === "board" && listReceipt}
    </div>
    {/* Keep an open draft mounted if its plan disappears from scope. The dialog
        invalidates its preview and requires an explicit choice of a usable plan. */}
    {visible && create && <LifecycleIssueDialog workspaceProjectId={workspaceProjectId} plans={issuePlans} allPlans={plans}
      preferredPlanId={filters.planningProjectId} bug={create === "bug"} open={!fullDetail} readOnly={readOnly || Boolean(selectedPlan?.archived)}
      onClose={() => setCreateIntent(null)}
      onOpenExisting={open}
      onCreated={(ref, duplicates) => {
        setCreateIntent(null);
        select(ref);
        setFullDetail(true);
        reload();
        onNotice(duplicates ? "info" : "ok", duplicates ? `工作项已创建，发现 ${duplicates} 条相似记录` : "工作项已创建");
      }} />}
    <Suspense fallback={<p role="status">正在加载清单预览…</p>}>
      {visible && importing && canCreate && <LifecycleImportDialog workspaceProjectId={workspaceProjectId}
        plans={selectedPlan ? [selectedPlan] : plans} allPlans={plans} open={!fullDetail} onOpenExisting={open} onClose={() => setImporting(false)} onChanged={reload} />}
    </Suspense>
    {visible && relatingSource && <LifecycleRelationDialog
      source={liveRelationSource ?? relatingSource} plans={plans}
      readOnly={readOnly || detail.busy || !liveRelationSource || liveRelationSource.archived
        || plans.some(plan => plan.id === relatingSource.ref.planningProjectId && plan.archived)}
      onClose={() => setRelating(null)} onChanged={reload} />}
    {selected && fullDetail && (detail.data ? <LifecycleObjectDetail key={`${lifecycleRefKey(selected)}:${initialAction ?? "detail"}`}
      detail={detail.data} workspaceProjectTitle={workspaceProjectTitle}
      onInspectQuality={onInspectQuality}
      initialAction={selected.kind === "issue" || selected.kind === "collab_plan" ? initialAction as LifecycleActionId : undefined}
      initialMove={selected.kind === "feature" || selected.kind === "task" ? initialAction as ItemMove : undefined}
      readOnly={archived || Boolean(selectedPlan?.archived) || detail.data.item.archived}
      featureCreationReadOnly={readOnly}
      onSource={selected.kind === "feature" ? () => { closeDetail(); onOpenFeature(detail.data!.item.ref); }
        : selected.kind === "task" ? () => { void queryTask(selected, ++intent.current); } : undefined}
      plans={plans} onOpenFeature={onOpenFeature}
      onSelect={selectRelated} onReturn={origins.length ? returnToOrigin : fromPool || create || importing ? closeDetail : undefined}
      returnLabel={origins.length ? "返回来源对象" : fromPool ? "返回需求池与 Bug" : create ? "返回查重预览" : importing ? "返回导入预览" : undefined}
      onClose={closeDetail} onChanged={afterAction} onVersion={onOpenOriginRelease ? openOriginVersion : undefined} /> :
      <Dialog open title="工作项详情" onClose={closeDetail}>{summary}</Dialog>)}
  </section>;
}
