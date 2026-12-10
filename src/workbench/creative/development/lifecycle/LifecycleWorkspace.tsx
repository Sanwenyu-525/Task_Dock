import { lazy, Suspense, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Bug, CalendarRange, ClipboardCheck, Columns3, GitFork, List, ListPlus, Package, Plus, RefreshCw } from "lucide-react";
import { Dialog, SectionTabs, WorkspaceState } from "../../../../components/ui";
import { fetchTask } from "../../../../lib/bridge";
import { lifecycleRefKey, queryLifecycleObject, type EntityRef } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { useWorkbenchPageActive } from "../../../../lib/windowHost";
import { useUiStore } from "../../../../store/useUiStore";
import { WorkbenchPageDetail, useWorkbenchDetailHost } from "../../../pageDetail";
import { LifecycleIssueDialog } from "./LifecycleIssueDialog";
import { LifecycleObjectDetail, LifecycleObjectSummary, type LifecycleActionId } from "./LifecycleObjectDetail";
import {
  LifecycleBoard, LifecycleList, LifecycleToolbar, getLifecycleFilterOptions, getLifecycleStatusColumns,
  type LifecycleFilters,
} from "./LifecycleViews";
import { useLifecycleItems, useLifecycleObject } from "./useLifecycleQuery";
import { LifecycleRelationDialog } from "./LifecycleRelationDialog";
import { DEFAULT_FILTERS, readViewFilters, restoreViewScroll, saveViewPreference } from "./lifecyclePreferences";

const LifecycleGraphView = lazy(() => import("./LifecycleGraphView"));
const LifecycleRoadmapView = lazy(() => import("./LifecycleRoadmapView"));
const LifecycleQualityView = lazy(() => import("./LifecycleQualityView"));
const LifecycleReleasesView = lazy(() => import("./LifecycleReleasesView"));
const LifecycleImportDialog = lazy(() => import("./LifecycleImportDialog"));

const MODES = [
  { id: "list", label: "列表", icon: List }, { id: "board", label: "看板", icon: Columns3 },
  { id: "graph", label: "关系图", icon: GitFork }, { id: "roadmap", label: "路线图", icon: CalendarRange },
  { id: "quality", label: "质量", icon: ClipboardCheck }, { id: "releases", label: "版本", icon: Package },
] as const;
type Mode = typeof MODES[number]["id"];
function filtersFor(mode: Mode, filters: LifecycleFilters): LifecycleFilters {
  return mode === "quality" && filters.type !== "feature"
    ? { ...filters, type: "feature", status: "all", priority: "all" } : filters;
}
const COUNT_LABEL: Record<string, string> = { requirement: "需求", bug: "Bug", feature: "功能", task: "任务", collab_plan: "方案" };

interface LifecycleWorkspaceProps {
  workspaceProjectId: string;
  active: boolean;
  archived: boolean;
  onPlans: (planningProjectId?: string, milestoneId?: string) => void;
  onOpenFeature: (ref: EntityRef) => void;
  onOpenVisual?: (ref: EntityRef) => void;
  focusRequest?: { token: number; ref: EntityRef } | null;
  onFocusConsumed?: (token: number) => void;
  onEvidence?: () => void;
  onNotice: (kind: "ok" | "error" | "info", message: string) => void;
}

export function LifecycleWorkspace({ workspaceProjectId, active, archived, onPlans, onOpenFeature, onOpenVisual, focusRequest, onFocusConsumed, onEvidence, onNotice }: LifecycleWorkspaceProps) {
  const pageActive = useWorkbenchPageActive();
  const visible = active && pageActive !== false;
  const host = useWorkbenchDetailHost();
  const radioId = useId();
  const modeKey = `task-dock:lifecycle:${workspaceProjectId}:view`;
  const [mode, setMode] = useState<Mode>(() => {
    try { const saved = localStorage.getItem(modeKey); return MODES.find((value) => value.id === saved)?.id ?? "list"; }
    catch { return "list"; }
  });
  const [filters, setFilters] = useState(() => filtersFor(mode, readViewFilters(`${modeKey}:${mode}:filters`, DEFAULT_FILTERS)));
  const [query, setQuery] = useState(() => filters.query.trim());
  const [refresh, setRefresh] = useState(0);
  const [selection, setSelection] = useState<EntityRef | null>(null);
  const [origins, setOrigins] = useState<EntityRef[]>([]);
  const [fullDetail, setFullDetail] = useState(false);
  const [initialAction, setInitialAction] = useState<LifecycleActionId>();
  const [create, setCreate] = useState<"requirement" | "bug" | null>(null);
  const [importing, setImporting] = useState(false);
  const [relating, setRelating] = useState(false);
  const [versionTarget, setVersionTarget] = useState<string>();
  const [versionReturn, setVersionReturn] = useState<{ ref: EntityRef; mode: Mode; fullDetail: boolean } | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const anchors = useRef<HTMLElement>(null);
  const intent = useRef(0);
  const request = {
    workspaceProjectId, planScope: filters.planScope, planningProjectId: filters.planningProjectId, query,
    typeFilter: filters.type === "all" ? undefined : filters.type,
    statusFilter: filters.status === "all" ? undefined : filters.status,
    priorityFilter: filters.priority === "all" ? undefined : filters.priority,
  };
  const list = useLifecycleItems(request, visible, refresh);
  const [qualityDetail, setQualityDetail] = useState(false);
  useEffect(() => { setQualityDetail(false); }, [workspaceProjectId]);
  const selected = visible && selection?.workspaceProjectId === workspaceProjectId ? selection : null;
  const detail = useLifecycleObject(selected, refresh);
  const data = list.data;
  const items = data?.items ?? [];
  const plans = data?.plans ?? [];
  const readOnly = archived || data?.readOnly !== false;
  const selectedPlan = plans.find((plan) => plan.id === filters.planningProjectId);
  const hasWritablePlan = plans.some((plan) => !plan.archived);
  const canCreate = !readOnly && !selectedPlan?.archived && hasWritablePlan;
  const options = getLifecycleFilterOptions(items, filters.type);
  const hasScrollableView = Boolean(data && (items.length || mode === "board"));
  const requestKey = JSON.stringify(request);

  useEffect(() => {
    saveViewPreference(`${modeKey}:${mode}:filters`, JSON.stringify(filters));
  }, [modeKey, mode, filters]);

  useLayoutEffect(() => {
    if (!visible || !hasScrollableView || (mode !== "list" && mode !== "board")) return;
    const area = anchors.current?.querySelector<HTMLElement>(mode === "list" ? ".dwl-list-scroll" : ".dwl-board-scroll");
    if (area) return restoreViewScroll(area, `${modeKey}:${mode}:scroll`, requestKey);
  }, [visible, hasScrollableView, modeKey, mode, requestKey]);

  useEffect(() => {
    if (!visible || !focusRequest || focusRequest.ref.workspaceProjectId !== workspaceProjectId) return;
    setMode("graph");
    setFilters({ ...DEFAULT_FILTERS, planScope: "history" });
    setQuery("");
    setSelection(focusRequest.ref);
    setFullDetail(false);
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
      setCreate(null);
      setFullDetail(false);
      setInitialAction(undefined);
      setImporting(false);
      setRelating(false);
      return;
    }
    return () => { intent.current += 1; };
  }, [visible]);

  function changeMode(next: Mode) {
    if (next === mode) return;
    const restored = filtersFor(next, readViewFilters(`${modeKey}:${next}:filters`, filters));
    setFilters(restored);
    setQuery(restored.query.trim());
    setOrigins([]);
    setMode(next);
    saveViewPreference(modeKey, next);
  }

  function clearSelection(restoreFocus: boolean) {
    intent.current += 1;
    setSelection(null);
    setOrigins([]);
    setFullDetail(false);
    setInitialAction(undefined);
    setOpenError(null);
    if (restoreFocus) {
      if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true });
      else anchors.current?.focus({ preventScroll: true });
    }
  }

  function updateFilters(next: LifecycleFilters) {
    if (mode !== "graph") clearSelection(false);
    setFilters(next);
  }
  const hasFilters = filters.planScope !== "project" || Boolean(filters.query)
    || (mode !== "quality" && filters.type !== "all") || filters.status !== "all" || filters.priority !== "all";

  function select(ref: EntityRef, source?: HTMLElement, related = false) {
    if (ref.workspaceProjectId !== workspaceProjectId) return;
    if (ref.kind === "visual") { onOpenVisual?.(ref); return; }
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
    const key = lifecycleRefKey(ref);
    const projected = items.find((item) => lifecycleRefKey(item.ref) === key)
      ?? (detail.data && lifecycleRefKey(detail.data.item.ref) === key ? detail.data.item : null);
    const readOnlyObject = archived || selectedPlan?.archived || projected?.archived;
    if (ref.kind === "feature" && !readOnlyObject) {
      onOpenFeature(ref);
    } else if (ref.kind === "task" && !readOnlyObject) {
      const request = ++intent.current;
      void queryTask(ref, request);
    } else {
      setFullDetail(true);
    }
  }

  async function queryTask(ref: EntityRef, request: number) {
    try {
      const current = await queryLifecycleObject(ref);
      if (intent.current !== request) return;
      if (lifecycleRefKey(current.item.ref) !== lifecycleRefKey(ref)) throw new Error("任务已经离开工作项范围");
      const task = await fetchTask(ref.id);
      if (intent.current === request) useUiStore.getState().openContext(task, workspaceProjectId);
    } catch (cause) { if (intent.current === request) setOpenError(errorMessage(cause)); }
  }

  const reload = () => setRefresh((value) => value + 1);
  const afterAction = () => { setInitialAction(undefined); reload(); };
  const closeDetail = () => { setInitialAction(undefined); setFullDetail(false); };
  function openOriginVersion(releaseId: string) {
    if (!selected) return;
    setVersionReturn({ ref: selected, mode, fullDetail });
    setVersionTarget(releaseId);
    clearSelection(false);
    changeMode("releases");
  }

  function requestAction(ref: EntityRef, actionId: string, source?: HTMLElement) {
    if (archived || ref.workspaceProjectId !== workspaceProjectId) return;
    const actions = ["triage", "start", "resolve", "verify", "submit", "reopen", "close"] as const;
    const action = actions.find((id) => id === actionId);
    if (!action) return;
    select(ref, source);
    setInitialAction(action);
    setFullDetail(true);
  }
  const retry = <button type="button" className="btn small" onClick={reload}>重试</button>;
  const summary = selected ? <>
    {detail.busy && <WorkspaceState kind="loading" density="inline" title="正在读取详情" />}
    {detail.error && <WorkspaceState kind="error" density="inline" title="工作项详情读取失败" hint={detail.error} action={retry} />}
    {openError && <p role="alert">{openError}</p>}
    {origins.length > 0 && <button type="button" className="btn ghost small" onClick={returnToOrigin}>返回来源对象</button>}
    {detail.data && <LifecycleObjectSummary detail={detail.data} onOpen={host ? () => open(selected) : undefined} onSelect={selectRelated} onVersion={openOriginVersion} />}
    {detail.data?.item.ref.kind === "feature" && mode !== "quality" && <button className="btn" type="button" onClick={() => changeMode("quality")}>查看质量与验收</button>}
    {detail.data && ["issue", "feature", "task"].includes(detail.data.item.ref.kind) && !readOnly && !detail.data.item.archived && <button className="btn" type="button"
      onClick={() => setRelating(true)}>添加追溯关系</button>}
  </> : null;
  function inspectRelation(source: EntityRef, target: EntityRef, element: HTMLElement) {
    if (source.workspaceProjectId !== workspaceProjectId || target.workspaceProjectId !== workspaceProjectId) return;
    select(target, element);
    setOrigins([source]);
    setFullDetail(true);
  }
  const viewProps = { items, selectedRef: selected, onSelect: select, onOpen: open, onInspectRelation: inspectRelation };

  return <section className="dwl-workspace" aria-label="研发工作项" tabIndex={-1} ref={anchors} onKeyDown={(event) => {
    if (event.key === "Escape" && selected && !fullDetail && !create && !event.defaultPrevented) {
      event.preventDefault();
      clearSelection(true);
    }
  }}>
    <div className="dwl-view-bar">
      <SectionTabs idPrefix={radioId} items={MODES} activeId={mode} onChange={changeMode} aria-label="工作项视图" size="sm" />
      {mode !== "releases" && mode !== "quality" && <button type="button" className="btn ghost small dwl-refresh" aria-label="刷新工作项"
        data-tip="刷新工作项" onClick={reload} disabled={list.busy}><RefreshCw size={15} aria-hidden="true" /></button>}
    </div>
    {mode !== "releases" && !(mode === "quality" && qualityDetail) && <LifecycleToolbar key={mode} preferenceKey={`${modeKey}:${mode}:disclosure`}
      filters={filters} onFiltersChange={updateFilters} plans={plans} typeLocked={mode === "quality"}
      statusOptions={options.statusOptions} priorityOptions={options.priorityOptions}
      onClear={hasFilters ? () => { setQuery(""); updateFilters(filtersFor(mode, DEFAULT_FILTERS)); } : undefined}
      actions={canCreate && mode !== "quality" && <>
        <button type="button" className="btn primary small" onClick={() => setCreate("requirement")}><Plus size={14} aria-hidden="true" />新建需求</button>
        <button type="button" className="btn small" onClick={() => setCreate("bug")}><Bug size={14} aria-hidden="true" />新建 Bug</button>
        <button type="button" className="btn ghost small" onClick={() => setImporting(true)}><ListPlus size={14} aria-hidden="true" />导入清单</button>
      </>} />}
    {mode === "releases" && versionReturn && <button className="btn ghost small" type="button" onClick={() => {
      changeMode(versionReturn.mode); select(versionReturn.ref); setFullDetail(versionReturn.fullDetail); setVersionTarget(undefined); setVersionReturn(null);
    }}>返回来源需求</button>}
    {selectedPlan?.archived && <p className="lifecycle-meta">这个计划已归档，仅可查看。</p>}
    {data && !data.readOnly && !archived && !hasWritablePlan && <WorkspaceState kind="prerequisite" density="inline"
      title="先建立计划" hint="新建需求和 Bug 需要归属计划。"
      action={<button type="button" className="btn small" onClick={() => onPlans()}>前往目标与计划</button>} />}
    {list.error && <WorkspaceState kind={data ? "stale-error" : "error"} density="inline"
      title={data ? "工作项更新失败，正在显示上次数据" : "工作项读取失败"} hint={list.error} action={retry} />}
    {data?.coverage.state === "partial" && <p role="status" className="lifecycle-meta">
      当前只显示能确认归属的工作项，统计以可读取范围为准。
      {data.unavailableSources?.map((source) => <span key={source.kind}> {source.kind === "issue" ? "需求与 Bug" : COUNT_LABEL[source.kind] ?? "工作项"}（{source.domain === "collab" ? "协作来源" : source.domain === "planning" ? "规划来源" : "任务来源"}）读取失败：{source.message}。</span>)}
      {Boolean(data.unavailableSources?.length) && " 其余来源仍可使用；请刷新重试，缺失来源的数量未知。"}
    </p>}
    {selected && !host && mode !== "quality" && <section className={`lifecycle-detail-body dwl-inline-detail${mode === "graph" ? " is-compact" : ""}`} aria-label="工作项详情" aria-live="polite">
      {detail.data && <h3>{detail.data.item.title}</h3>}
      {mode === "graph" ? <>{detail.busy && <p role="status">正在读取详情…</p>}
        {detail.data && <p className="lifecycle-meta">{detail.data.item.nativeStatus.label} · {detail.data.item.planningProjectTitle ?? "项目工作项"}</p>}</> : summary}
      <div className="lifecycle-actions">
        {detail.data && <button type="button" className="btn small" onClick={() => open(selected)}>打开完整详情</button>}
        <button type="button" className="btn ghost small" onClick={() => clearSelection(true)}>返回工作项</button>
      </div>
    </section>}
    {selected && host && <WorkbenchPageDetail title={detail.data?.item.title ?? "工作项详情"}
      actions={<button type="button" className="btn ghost small" onClick={() => clearSelection(true)}>返回工作项</button>}>
      {summary}
    </WorkbenchPageDetail>}
    <div id={`${radioId}-panel-${mode}`} role="tabpanel" aria-labelledby={`${radioId}-tab-${mode}`} aria-busy={visible && list.busy}>
      {data && mode === "list" && <LifecycleList {...viewProps} />}
      {data && mode === "board" && <LifecycleBoard {...viewProps}
        typeFilter={filters.type} statusColumns={getLifecycleStatusColumns(items, filters.type)}
        onRequestAction={!readOnly && !selectedPlan?.archived ? requestAction : undefined} />}
      {!data && list.busy && <WorkspaceState kind="loading" title="正在读取研发工作项" />}
      <Suspense fallback={<WorkspaceState kind="loading" title="正在加载工作项视图" />}>
        {mode === "graph" && <LifecycleGraphView request={request} center={selected} items={items} active={visible}
          revision={refresh} readOnly={readOnly} onSelect={select} onOpen={open} onList={() => changeMode("list")} onChanged={reload} />}
        {mode === "roadmap" && <LifecycleRoadmapView request={request} active={visible} revision={refresh}
          onSelect={select} onOpen={open} onPlans={onPlans} />}
        {mode === "quality" && <LifecycleQualityView
          request={{ ...request, typeFilter: "feature" }} selected={selected} active={visible} revision={refresh} readOnly={readOnly}
          onSelect={select} onFeature={onOpenFeature} onEvidence={onEvidence ?? (() => onPlans())} onPlans={() => onPlans()} onChanged={reload}
          onDetailChange={setQualityDetail} />}
        {mode === "releases" && <LifecycleReleasesView root={workspaceProjectId} items={items} plans={plans} active={visible}
          revision={refresh} readOnly={readOnly} onSelect={select} onChanged={reload} targetReleaseId={versionTarget} />}
      </Suspense>
    </div>
    {data && (mode === "list" || mode === "board") && <footer className="lifecycle-meta">
      <span role="status">已加载 {items.length} 项{data.coverage.total !== null ? `，共 ${data.coverage.total} 项` : "，总数不可用"}
        {data.coverage.truncated ? " · 当前仅显示已加载页" : ""}</span>
      {data.counts.length > 0 && <span>{data.counts.map(({ kind, total }) => `${COUNT_LABEL[kind] ?? kind} ${total ?? "不可用"}`).join(" · ")}</span>}
      <time dateTime={data.coverage.observedAt}>读取于 {new Date(data.coverage.observedAt).toLocaleString()}</time>
      {data.nextCursor && <button type="button" className="btn small" onClick={list.loadMore} disabled={list.busy}>加载更多</button>}
      {!data.nextCursor && data.coverage.total !== null && items.length !== data.coverage.total &&
        <span>分页期间结果有变化，请刷新。</span>}
    </footer>}
    {visible && create && canCreate && <LifecycleIssueDialog workspaceProjectId={workspaceProjectId} plans={selectedPlan ? [selectedPlan] : plans}
      preferredPlanId={filters.planningProjectId} bug={create === "bug"} onClose={() => setCreate(null)}
      onOpenCandidate={(ref) => open(ref, document.activeElement instanceof HTMLElement ? document.activeElement : undefined)}
      onCreated={(ref) => {
        setCreate(null);
        select(ref);
        setFullDetail(true);
        reload();
        onNotice("ok", "工作项已创建");
      }} />}
    <Suspense fallback={<p role="status">正在加载清单预览…</p>}>
      {visible && importing && canCreate && <LifecycleImportDialog workspaceProjectId={workspaceProjectId}
        plans={selectedPlan ? [selectedPlan] : plans} onClose={() => setImporting(false)} onChanged={reload} />}
    </Suspense>
    {visible && relating && detail.data && !readOnly && <LifecycleRelationDialog source={detail.data.item}
      onClose={() => setRelating(false)} onChanged={reload} />}
    {selected && fullDetail && (detail.data ? <LifecycleObjectDetail key={`${lifecycleRefKey(selected)}:${initialAction ?? "detail"}`}
      detail={detail.data} initialAction={initialAction} readOnly={archived || detail.data.item.archived}
      onSelect={selectRelated} onReturn={origins.length ? returnToOrigin : undefined} onClose={closeDetail} onChanged={afterAction} onVersion={openOriginVersion} /> :
      <Dialog open title="工作项详情" onClose={closeDetail}>{summary}</Dialog>)}
  </section>;
}
