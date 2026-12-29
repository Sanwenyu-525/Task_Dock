import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { ChevronRight, ChevronDown, Filter, Folder, GripVertical, ListChecks } from "lucide-react";
import { Checkbox, SearchField, Select, StatusBadge, WorkspaceState, type StatusTone } from "../../../../components/ui";
import { formatLocalizedDate } from "../../../../i18n/format";
import { lifecycleRefKey } from "../../../../lib/developmentLifecycle";
import { taskPriorityLabel } from "../../../projectPanelText";
import { duplicateTaskTitles, taskLabel } from "../../../../lib/taskDisplay";
import { lifecyclePlanLabel } from "./lifecyclePlanLabel";
import { copyText } from "../../../../lib/clipboard";
import type {
  LifecyclePlan,
  LifecyclePlanScope,
  LifecycleTypeFilter,
  WorkItem,
} from "../../../../lib/developmentLifecycle";
import { STATUS_DEFINITIONS } from "./lifecycleStatus";
export { LIFECYCLE_NATIVE_STATUS_LABELS } from "./lifecycleStatus";
import { RequirementImpact } from "./RequirementImpact";
import "./lifecycle.css";
import "./lifecycleTriage.css";
import { saveViewPreference } from "./lifecyclePreferences";

export interface LifecycleViewOption {
  value: string;
  label: string;
}

export interface LifecycleFilters {
  type: "all" | LifecycleTypeFilter | "triage";
  status: string;
  priority: string;
  query: string;
  planScope: LifecyclePlanScope;
  planningProjectId?: string;
}

const TYPE_OPTIONS: LifecycleViewOption[] = [
  { value: "all", label: "全部类型" },
  { value: "requirement", label: "需求" },
  { value: "bug", label: "Bug" },
  { value: "feature", label: "功能" },
  { value: "task", label: "任务" },
  { value: "collab_plan", label: "方案" },
];

const TYPE_LABELS: Record<string, string> = {
  requirement: "功能需求", issue: "需求", bug: "Bug", feature: "功能",
  improvement: "改进需求", architecture: "架构需求", performance: "性能需求",
  security: "安全需求", tech_debt: "技术债务", other: "其他需求",
  feature_request: "功能需求", task: "任务", collab_plan: "方案", visual: "设计文档", trace_artifact: "交付证据",
};

function namespaceFor(type: LifecycleFilters["type"]) {
  return type === "bug" || type === "requirement" ? "issue" : type;
}

/** 事项（item）不是生命周期工作项，但类型联合里保留它，避免为不存在的分支编造过滤器取值。 */
function itemType(item: WorkItem): LifecycleTypeFilter | "visual" | "trace_artifact" | "item" | "capability" {
  return item.ref.kind === "issue" ? item.displayKind === "bug" ? "bug" : "requirement" : item.ref.kind;
}

export function workItemTitleFor(items: readonly WorkItem[]) {
  const repeated = duplicateTaskTitles(items.filter(item => item.ref.kind === "task").map(item => item.title));
  return (item: WorkItem) => taskLabel(item.title, item.ref.id, item.ref.kind === "task" && repeated.has(item.title));
}

export function workItemPriority(namespace: string, value: string) {
  if (namespace !== "task" || !/^\d+$/.test(value)) return value;
  return value === "0" ? "紧急" : /^[123]$/.test(value) ? taskPriorityLabel(Number(value)) : `优先级 ${value}`;
}

export function typeLabel(item: WorkItem) {
  return TYPE_LABELS[item.displayKind] ?? item.displayKind;
}

/** 冻结枚举不依赖已加载对象；未知原生值从已读快照补齐。 */
export function getLifecycleFilterOptions(items: readonly WorkItem[] = [], type: LifecycleFilters["type"] = "all"): {
  statusOptions: LifecycleViewOption[];
  priorityOptions: LifecycleViewOption[];
} {
  const statuses = new Map<string, LifecycleViewOption>();
  const priorities = new Map<string, LifecycleViewOption>();
  const namespaces = type === "all" ? Object.keys(STATUS_DEFINITIONS) : [namespaceFor(type)];
  for (const namespace of namespaces) {
    for (const [value, label] of STATUS_DEFINITIONS[namespace] ?? []) {
      const key = `${namespace}:${value}`;
      statuses.set(key, { value: key, label });
    }
    const values = namespace === "issue" ? ["P0", "P1", "P2", "P3"]
      : namespace === "feature" ? ["P0", "P1", "P2"]
      : namespace === "task" ? ["0", "1", "2", "3"] : [];
    for (const value of values) {
      const key = `${namespace}:${value}`;
      priorities.set(key, { value: key, label: workItemPriority(namespace, value) });
    }
  }
  for (const item of items) {
    if (type !== "all" && itemType(item) !== type) continue;
    const status = item.nativeStatus;
    const statusKey = `${status.namespace}:${status.value}`;
    if (!statuses.has(statusKey)) statuses.set(statusKey, { value: statusKey, label: status.label });
    if (item.priority) {
      const priority = item.priority;
      const key = `${priority.namespace}:${priority.raw}`;
      if (!priorities.has(key)) priorities.set(key, { value: key, label: workItemPriority(priority.namespace, priority.label) });
    }
  }
  const distinguish = (options: Iterable<LifecycleViewOption>) => {
    const all = [...options];
    return all.map((option) => ({ ...option, label: type === "all"
      ? `${option.label}（${TYPE_LABELS[option.value.split(":")[0]] ?? "其他"}）` : option.label }));
  };
  return { statusOptions: distinguish(statuses.values()), priorityOptions: distinguish(priorities.values()) };
}

export function getLifecycleStatusColumns(items: readonly WorkItem[] = [], type: LifecycleFilters["type"] = "all"): LifecycleViewOption[] {
  return getLifecycleFilterOptions(items, type).statusOptions;
}

export interface LifecycleToolbarProps {
  filters: LifecycleFilters;
  onFiltersChange: (next: LifecycleFilters) => void;
  plans: readonly LifecyclePlan[];
  statusOptions: readonly LifecycleViewOption[];
  priorityOptions: readonly LifecycleViewOption[];
  disabled?: boolean;
  typeLocked?: boolean;
  preferenceKey?: string;
  actions?: ReactNode;
  onClear?: () => void;
}

export function LifecycleToolbar({
  filters, onFiltersChange, plans, statusOptions, priorityOptions, disabled = false, typeLocked = false, preferenceKey, actions, onClear,
}: LifecycleToolbarProps) {
  const update = (patch: Partial<LifecycleFilters>) => onFiltersChange({ ...filters, ...patch });
  const fieldsId = useId();
  const [expanded, setExpanded] = useState(() => {
    try { return preferenceKey ? localStorage.getItem(preferenceKey) === "expanded" : false; }
    catch { return false; }
  });
  const activeCount = [filters.planScope !== "project", filters.type !== "all" && !typeLocked,
    filters.status !== "all", filters.priority !== "all"].filter(Boolean).length;
  const scopeOnly = typeLocked && filters.type !== "triage";
  const scopeField = <label className="dwl-filter">
    <span>范围</span>
    <Select value={filters.planScope} ariaLabel="工作项范围" disabled={disabled}
      options={[
        { value: "project", label: "本项目非归档计划" },
        { value: "current", label: "当前计划" },
        { value: "history", label: filters.type === "triage" ? "历史计划（队列不含归档）" : "历史计划（含归档）" },
      ]}
      onChange={(planScope) => update({ planScope, planningProjectId: undefined })} />
  </label>;
  return (
    <div className="dwl-filter-container">
    <div className={`dwl-toolbar${scopeOnly ? " is-locked" : ""}`} role="group" aria-label="工作项筛选">
      <div className="dwl-search">
        <SearchField value={filters.query} onChange={(query) => update({ query })}
          ariaLabel="搜索工作项" placeholder="标题、描述、编号或负责人" disabled={disabled} />
      </div>
      {/* 质量模式只有「范围」一个有效筛选，直接平铺在工具栏里，不再折叠成第二行。 */}
      {scopeOnly && scopeField}
      {!scopeOnly && !typeLocked && <>
        <div className="dwl-filter dwl-filter-inline">
          <Select value={filters.type} options={TYPE_OPTIONS} ariaLabel="工作项类型" disabled={disabled}
            onChange={(type) => update({ type: type as LifecycleFilters["type"], status: "all", priority: "all" })} />
        </div>
        <div className="dwl-filter dwl-filter-inline">
          <Select value={filters.priority} ariaLabel="工作项优先级" disabled={disabled}
            options={[{ value: "all", label: "全部优先级" }, ...priorityOptions]}
            onChange={(priority) => update({ priority })} />
        </div>
      </>}
      {!scopeOnly && <button type="button" className="btn small dwl-filter-toggle" aria-expanded={expanded} aria-controls={fieldsId}
        onClick={() => {
          setExpanded(!expanded);
          if (preferenceKey) saveViewPreference(preferenceKey, expanded ? "collapsed" : "expanded");
        }}><Filter size={14} aria-hidden="true" />{activeCount && !expanded ? `筛选（${activeCount}）` : "筛选"}</button>}
      {onClear && <button type="button" className="btn ghost small dwl-clear-filter" onClick={onClear}>清除筛选</button>}
      {actions && <div className="dwl-create-actions" role="group" aria-label="新建与导入">{actions}</div>}
      {!scopeOnly && <div id={fieldsId} hidden={!expanded} className={`dwl-filter-fields${expanded ? " is-expanded" : ""}`}>
      {scopeField}
      {filters.planScope === "history" ? (
        <label className="dwl-filter">
          <span>历史计划</span>
          <Select value={filters.planningProjectId ?? "all"} ariaLabel="历史计划" disabled={disabled}
            options={[
              { value: "all", label: "全部历史计划" },
              ...plans.map((plan) => {
                const label = lifecyclePlanLabel(plan, plans);
                const state = plan.archived ? "（已归档）" : plan.active ? "（当前）" : "";
                return { value: plan.id, label: label === plan.title ? label + state : label };
              }),
            ]}
            onChange={(value) => update({ planningProjectId: value === "all" ? undefined : value })} />
        </label>
      ) : null}
      {!typeLocked && <label className="dwl-filter">
        <span>状态</span>
        <Select value={filters.status} ariaLabel="工作项状态" disabled={disabled}
          options={[{ value: "all", label: "全部状态" }, ...statusOptions]}
          onChange={(status) => update({ status })} />
      </label>}
      </div>}
    </div>
    </div>
  );
}

export interface LifecycleViewProps {
  items: readonly WorkItem[];
  selectedRef: WorkItem["ref"] | null;
  onSelect: (ref: WorkItem["ref"], trigger?: HTMLElement) => void;
  onOpen: (ref: WorkItem["ref"], trigger?: HTMLElement) => void;
  onInspectRelation?: (source: WorkItem["ref"], target: WorkItem["ref"], trigger: HTMLElement) => void;
  emptyMessage?: string;
}

function ItemTitle({ item, title, onSelect, onOpen }: Pick<LifecycleViewProps, "onSelect" | "onOpen"> & {
  item: WorkItem; title: string;
}) {
  const select = (event: MouseEvent<HTMLButtonElement>) => onSelect(item.ref, event.currentTarget);
  const key = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onOpen(item.ref, event.currentTarget);
  };
  return <button type="button" className="dwl-item-title" onClick={select} onKeyDown={key}
    aria-label={`选择${typeLabel(item)}：${title}`} data-tip={title}>{title}</button>;
}

function OpenButton({ item, title, onOpen }: { item: WorkItem; title: string; onOpen: LifecycleViewProps["onOpen"] }) {
  return <button type="button" className="dwl-open"
    aria-label={`打开详情：${title}`} data-tip="打开详情" onClick={(event) => onOpen(item.ref, event.currentTarget)}>
    <ChevronRight size={16} aria-hidden="true" />
  </button>;
}

const STATUS_TONES: Record<string, StatusTone> = {
  triaged: "info", in_progress: "info", developing: "info", in_review: "warning", review: "warning",
  accepting: "warning", resolved: "warning", changes_requested: "warning", blocked: "danger",
  verified: "success", completed: "success", approved: "success",
};

function ItemStatus({ item }: { item: WorkItem }) {
  return <StatusBadge size="sm" tone={STATUS_TONES[item.nativeStatus.value] ?? "neutral"}>
    {item.nativeStatus.label}
  </StatusBadge>;
}

function DateValue({ value }: { value: string }) {
  const formatted = formatLocalizedDate(value);
  return formatted ? <time dateTime={value}>{formatted}</time> : <span>日期待确认</span>;
}

export function LifecycleList({ items, selectedRef, onSelect, onOpen, onInspectRelation,
  emptyMessage = "没有匹配的工作项，可调整筛选条件。",
  variant = "default", expandedKey, expandedContent, onToggleExpanded,
  prototypeColumns = false, listFooter,
}: LifecycleViewProps & {
  variant?: "default" | "triage";
  expandedKey?: string | null;
  expandedContent?: ReactNode;
  onToggleExpanded?: (ref: WorkItem["ref"], trigger: HTMLElement) => void;
  prototypeColumns?: boolean;
  listFooter?: ReactNode;
}) {
  const expansionId = useId();
  const tableRef = useRef<HTMLTableElement>(null);
  const [compactColumns, setCompactColumns] = useState(false);
  useLayoutEffect(() => {
    const table = tableRef.current;
    const container = table?.parentElement;
    if (!table || !container) return;
    const sync = () => setCompactColumns(getComputedStyle(table).getPropertyValue("--dwl-compact-columns").trim() === "1");
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(container);
    return () => observer.disconnect();
  }, [items.length]);
  const [checked, setChecked] = useState<Set<string> | null>(null);
  const [copyResult, setCopyResult] = useState("");
  const batch = checked?.size ? items.filter(item => checked.has(lifecycleRefKey(item.ref))) : [];
  function toggleItem(key: string) {
    setCopyResult("");
    setChecked(current => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  function exportSelected() {
    const records = batch.map(({ ref, title, nativeStatus, planningProjectTitle }) => ({ ref, title, nativeStatus, planningProjectTitle }));
    const url = URL.createObjectURL(new Blob([JSON.stringify(records, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "研发工作项.json";
    link.click();
    URL.revokeObjectURL(url);
  }
  if (!items.length) {
    const emptyState = <WorkspaceState kind="no-data" title={emptyMessage} density="block" />;
    return prototypeColumns && listFooter ? <div className="dwl-list-card">{emptyState}{listFooter}</div> : emptyState;
  }
  const hasAssignee = items.some((item) => item.assignee);
  const hasDate = items.some((item) => item.dueAt);
  const titleFor = workItemTitleFor(items);
  const selectedKey = selectedRef ? lifecycleRefKey(selectedRef) : null;
  if (prototypeColumns) {
    const renderRowAction = (item: WorkItem, controlId: string, expanded: boolean) => (
      onToggleExpanded && item.ref.kind !== "visual" ? (
        <button type="button" className="dwl-open" aria-expanded={expanded}
          aria-controls={expanded ? controlId : undefined} aria-label={`${expanded ? "收起" : "展开"}详情：${titleFor(item)}`}
          data-tip={expanded ? "收起详情" : "展开详情"} onClick={event => onToggleExpanded(item.ref, event.currentTarget)}>
          {expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
        </button>
      ) : <OpenButton item={item} title={titleFor(item)} onOpen={onOpen} />
    );
    return (
      <div className="dwl-list-card">
        {checked && <div className="lifecycle-actions dwl-batch-bar" role="group" aria-label="已选工作项操作">
          <span role="status">已选 {batch.length} 项</span>
          <button className="btn small" type="button" onClick={() => {
            setChecked(batch.length === items.length ? new Set() : new Set(items.map(item => lifecycleRefKey(item.ref))));
            setCopyResult("");
          }}>{batch.length === items.length ? "取消全选" : "选择全部已加载项"}</button>
          <button className="btn small" type="button" disabled={!batch.length} onClick={async () => {
            const ok = await copyText(JSON.stringify(batch.map(item => item.ref), null, 2));
            setCopyResult(ok ? `已复制 ${batch.length} 个工作项引用` : "复制失败，可重试或导出已选项");
          }}>复制引用</button>
          <button className="btn small" type="button" disabled={!batch.length} onClick={exportSelected}>导出已选项</button>
          {copyResult && <span role="status">{copyResult}</span>}
        </div>}
        <div className="dwl-list-scroll" role="region" aria-label="工作项列表，可横向滚动" tabIndex={0}>
          <table ref={tableRef} className={`dwl-table dwl-table-proto${variant === "triage" ? " dwl-table--triage" : ""}`}>
            <caption className="dwl-sr-only">当前筛选的工作项</caption>
            <colgroup>
              <col className="dwl-proto-col-type" /><col className="dwl-proto-col-title" />
              <col className="dwl-proto-col-status" /><col className="dwl-proto-col-priority" />
              <col className="dwl-proto-col-plan" /><col className="dwl-proto-col-owner" />
              <col className="dwl-proto-col-date" /><col className="dwl-proto-col-relation" />
            </colgroup>
            <thead><tr>
              <th scope="col">类型</th>
              <th scope="col">标题</th>
              <th scope="col">业务状态</th>
              <th scope="col">优先级</th>
              <th scope="col">所属计划</th>
              <th scope="col">负责人</th>
              <th scope="col">目标日期</th>
              <th scope="col" className="dwl-col-relation">
                <div className="dwl-title-column-head dwl-relation-head">
                  <span>关系摘要</span>
                  <button type="button" className="dwl-select-mode" aria-pressed={checked !== null}
                    onClick={() => { setChecked(checked ? null : new Set()); setCopyResult(""); }}>
                    <ListChecks size={13} aria-hidden="true" />{checked ? "退出多选" : "多选"}
                  </button>
                </div>
              </th>
            </tr></thead>
            <tbody>{items.map((item, index) => {
              const rowKey = lifecycleRefKey(item.ref);
              const selected = rowKey === selectedKey;
              const expanded = rowKey === expandedKey;
              const controlId = `${expansionId}-row-${index}`;
              const hasImpact = item.ref.kind === "issue" && item.displayKind !== "bug";
              return <Fragment key={rowKey}><tr className={selected || expanded ? "is-selected" : undefined}
                onClick={(event) => {
                  if (event.target instanceof Element && event.target.closest("button,input,label,summary")) return;
                  onSelect(item.ref, event.currentTarget.querySelector<HTMLButtonElement>(".dwl-item-title") ?? undefined);
                }}>
                <td className="dwl-col-type">
                  <StatusBadge size="sm" tone="neutral">{typeLabel(item)}</StatusBadge>
                </td>
                <th scope="row" aria-label={titleFor(item)}>{checked && <Checkbox checked={checked.has(lifecycleRefKey(item.ref))}
                  ariaLabel={`加入多选：${titleFor(item)}`} onChange={() => toggleItem(lifecycleRefKey(item.ref))} />}
                  <ItemTitle item={item} title={titleFor(item)} onSelect={onSelect} onOpen={onOpen} />
                  <div className="dwl-row-context">
                    <StatusBadge tone="neutral" size="sm">{typeLabel(item)}</StatusBadge>
                    {item.planningProjectTitle && <span className="dwl-row-plan" data-tip={item.planningProjectTitle}>
                      <Folder size={12} aria-hidden="true" /><span>{item.planningProjectTitle}</span>
                    </span>}
                    {item.assignee && <span>负责人：{item.assignee}</span>}
                    {item.dueAt && <span>到期：<DateValue value={item.dueAt} /></span>}
                  </div>
                  {selected ? <span className="dwl-sr-only">已选中</span> : null}
                </th>
                <td><ItemStatus item={item} />
                  {item.archived ? <span className="dwl-archived">归档只读</span> : null}</td>
                <td><span className="dwl-priority" data-priority={item.priority?.label}>{item.priority ? workItemPriority(item.priority.namespace, item.priority.label) : "未设置"}</span></td>
                <td className="dwl-col-plan"><span className="dwl-cell-clip" data-tip={item.planningProjectTitle || undefined}>{item.planningProjectTitle ?? "未关联计划"}</span></td>
                <td className="dwl-col-owner"><span className="dwl-cell-clip" data-tip={item.assignee || undefined}>{item.assignee || "未分配"}</span></td>
                <td className="dwl-col-date">{item.dueAt ? <DateValue value={item.dueAt} /> : "未排期"}</td>
                <td className="dwl-col-relation">
                  <div className="dwl-relation-cell">
                    {hasImpact
                      ? <div className="dwl-relation-impact"><RequirementImpact item={item} compact onInspect={(ref, trigger) =>
                          onInspectRelation ? onInspectRelation(item.ref, ref, trigger) : onSelect(ref, trigger)} /></div>
                      : <span className="dwl-relation-dash">—</span>}
                    {renderRowAction(item, controlId, expanded)}
                  </div>
                </td>
              </tr>
              {expanded && expandedContent && <tr className="dwl-expanded-table-row"><td id={controlId} colSpan={8}>
                {expandedContent}
              </td></tr>}</Fragment>;
            })}</tbody>
          </table>
        </div>
        {listFooter}
      </div>
    );
  }
  return (<>
    {checked && <div className="lifecycle-actions" role="group" aria-label="已选工作项操作">
      <span role="status">已选 {batch.length} 项</span>
      <button className="btn small" type="button" onClick={() => {
        setChecked(batch.length === items.length ? new Set() : new Set(items.map(item => lifecycleRefKey(item.ref))));
        setCopyResult("");
      }}>{batch.length === items.length ? "取消全选" : "选择全部已加载项"}</button>
      <button className="btn small" type="button" disabled={!batch.length} onClick={async () => {
        const ok = await copyText(JSON.stringify(batch.map(item => item.ref), null, 2));
        setCopyResult(ok ? `已复制 ${batch.length} 个工作项引用` : "复制失败，可重试或导出已选项");
      }}>复制引用</button>
      <button className="btn small" type="button" disabled={!batch.length} onClick={exportSelected}>导出已选项</button>
      {copyResult && <span role="status">{copyResult}</span>}
    </div>}
    <div className="dwl-list-scroll" role="region" aria-label="工作项列表，可横向滚动" tabIndex={0}>
      <table ref={tableRef} className={`dwl-table${variant === "triage" ? " dwl-table--triage" : ""}`}>
        <caption className="dwl-sr-only">当前筛选的工作项</caption>
        <thead><tr>
          <th scope="col"><div className="dwl-title-column-head">
            <span>标题</span>
            <button type="button" className="dwl-select-mode" aria-pressed={checked !== null}
              onClick={() => { setChecked(checked ? null : new Set()); setCopyResult(""); }}>
              <ListChecks size={13} aria-hidden="true" />{checked ? "退出多选" : "多选"}
            </button>
          </div></th>
          <th scope="col" className="dwl-col-type">类型</th><th scope="col" className="dwl-col-status">状态</th>
          <th scope="col" className="dwl-col-priority">优先级</th><th scope="col" className="dwl-col-plan">所属计划</th>
          {hasAssignee ? <th scope="col" className="dwl-col-owner">负责人</th> : null}
          {hasDate ? <th scope="col" className="dwl-col-date">目标日期</th> : null}
          <th scope="col" className="dwl-col-open"><span className="dwl-sr-only">详情</span></th>
        </tr></thead>
        <tbody>{items.map((item, index) => {
          const rowKey = lifecycleRefKey(item.ref);
          const selected = rowKey === selectedKey;
          const expanded = rowKey === expandedKey;
          const controlId = `${expansionId}-row-${index}`;
          return <Fragment key={rowKey}><tr className={selected || expanded ? "is-selected" : undefined}
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest("button,input,label,summary")) return;
              onSelect(item.ref, event.currentTarget.querySelector<HTMLButtonElement>(".dwl-item-title") ?? undefined);
            }}>
            <th scope="row" aria-label={titleFor(item)}>{checked && <Checkbox checked={checked.has(lifecycleRefKey(item.ref))}
              ariaLabel={`加入多选：${titleFor(item)}`} onChange={() => toggleItem(lifecycleRefKey(item.ref))} />}
              <ItemTitle item={item} title={titleFor(item)} onSelect={onSelect} onOpen={onOpen} />
              <div className="dwl-row-context">
                <StatusBadge tone="neutral" size="sm">{typeLabel(item)}</StatusBadge>
                {item.planningProjectTitle && <span className="dwl-row-plan" data-tip={item.planningProjectTitle}>
                  <Folder size={12} aria-hidden="true" /><span>{item.planningProjectTitle}</span>
                </span>}
                {item.assignee && <span>负责人：{item.assignee}</span>}
                {item.dueAt && <span>到期：<DateValue value={item.dueAt} /></span>}
              </div>
              {variant !== "triage" && <RequirementImpact item={item} compact onInspect={(ref, trigger) =>
                onInspectRelation ? onInspectRelation(item.ref, ref, trigger) : onSelect(ref, trigger)} />}
              {selected ? <span className="dwl-sr-only">已选中</span> : null}
            </th>
            <td className="dwl-col-type">{typeLabel(item)}</td>
            <td><ItemStatus item={item} />
              {item.archived ? <span className="dwl-archived">归档只读</span> : null}</td>
            <td><span className="dwl-priority" data-priority={item.priority?.label}>{item.priority ? workItemPriority(item.priority.namespace, item.priority.label) : "未设置"}</span></td>
            <td className="dwl-col-plan"><span className="dwl-cell-clip" data-tip={item.planningProjectTitle || undefined}>{item.planningProjectTitle ?? "未关联计划"}</span></td>
            {hasAssignee ? <td className="dwl-col-owner"><span className="dwl-cell-clip" data-tip={item.assignee || undefined}>{item.assignee || "未分配"}</span></td> : null}
            {hasDate ? <td className="dwl-col-date">{item.dueAt ? <DateValue value={item.dueAt} /> : "未排期"}</td> : null}
            <td>{onToggleExpanded && item.ref.kind !== "visual" ? (
              <button type="button" className="dwl-open" aria-expanded={expanded}
                aria-controls={expanded ? controlId : undefined} aria-label={`${expanded ? "收起" : "展开"}详情：${titleFor(item)}`}
                data-tip={expanded ? "收起详情" : "展开详情"} onClick={event => onToggleExpanded(item.ref, event.currentTarget)}>
                {expanded ? <ChevronDown size={16} aria-hidden="true" /> : <ChevronRight size={16} aria-hidden="true" />}
              </button>
            ) : <OpenButton item={item} title={titleFor(item)} onOpen={onOpen} />}</td>
          </tr>
          {expanded && expandedContent && <tr className="dwl-expanded-table-row"><td id={controlId} colSpan={compactColumns ? 4 : 6 + Number(hasAssignee) + Number(hasDate)}>
            {expandedContent}
          </td></tr>}</Fragment>;
        })}</tbody>
      </table>
    </div></>
  );
}

export interface LifecycleBoardProps extends LifecycleViewProps {
  typeFilter: LifecycleFilters["type"];
  statusColumns?: readonly LifecycleViewOption[];
  onRequestAction?: (ref: WorkItem["ref"], actionId: string, trigger?: HTMLElement) => void;
}

const DRAG_MIME = "application/x-taskdock-lifecycle-item";
const DROP_ACTIONS: Record<string, Record<string, string>> = {
  issue: { open: "reopen", triaged: "triage", in_progress: "start", resolved: "resolve", verified: "verify", closed: "close" },
  collab_plan: { in_review: "submit" },
  feature: { planned: "planned", in_progress: "in_progress", review: "review", completed: "completed", blocked: "blocked", paused: "paused" },
  task: { pending: "pending", completed: "completed" },
};
const ACTION_LABELS: Record<string, string> = {
  triage: "标记已分诊", start: "开始处理", resolve: "记录处理结果", verify: "人工验证", submit: "提交审阅",
  reopen: "重新打开", close: "关闭工作项",
  planned: "移至待开始", pending: "重新打开任务", in_progress: "移至进行中",
  review: "移至评审中", completed: "移至已完成", blocked: "移至受阻", paused: "移至已暂停",
};

function allowedTargets(item: WorkItem, type: LifecycleFilters["type"]) {
  const namespace = item.nativeStatus.namespace;
  if (type === "all" || itemType(item) !== type || item.archived || namespace !== item.ref.kind) return [];
  return (STATUS_DEFINITIONS[namespace] ?? []).flatMap(([value]) => {
    const action = DROP_ACTIONS[namespace]?.[value];
    return value !== item.nativeStatus.value && action && item.actions.some((entry) => entry.id === action && entry.enabled)
      ? [{ column: `${namespace}:${value}`, action }] : [];
  });
}

function readCollapsedColumns(key: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(value) && value.length <= 100
      && value.every((entry) => typeof entry === "string" && entry.length <= 120) ? value : [];
  } catch { return []; }
}

export function LifecycleBoard({ items, selectedRef, onSelect, onOpen, onInspectRelation, typeFilter, statusColumns, onRequestAction,
  emptyMessage = "没有匹配的工作项，可调整筛选条件。",
}: LifecycleBoardProps) {
  const boardId = useId();
  const preferenceKey = `task-dock:lifecycle:${items[0]?.ref.workspaceProjectId ?? ""}:board:columns:${typeFilter}`;
  const [columnState, setColumnState] = useState(() => ({ key: preferenceKey, columns: readCollapsedColumns(preferenceKey) }));
  const collapsedColumns = columnState.key === preferenceKey ? columnState.columns : readCollapsedColumns(preferenceKey);
  const drag = useRef<{ key: string; trigger?: HTMLElement } | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [dropColumn, setDropColumn] = useState<string | null>(null);
  const clearDrag = () => { drag.current = null; setDragKey(null); setDropColumn(null); };
  useEffect(() => {
    clearDrag();
    return () => { drag.current = null; };
  }, [items, typeFilter]);
  useEffect(() => { setColumnState({ key: preferenceKey, columns: readCollapsedColumns(preferenceKey) }); }, [preferenceKey]);
  function toggleColumn(value: string) {
    const columns = collapsedColumns.includes(value) ? collapsedColumns.filter((entry) => entry !== value) : [...collapsedColumns, value];
    setColumnState({ key: preferenceKey, columns });
    saveViewPreference(preferenceKey, JSON.stringify(columns));
    clearDrag();
  }
  function acceptsDrop(event: DragEvent<HTMLElement>, collapsed: boolean) {
    if (event.target instanceof Element && event.target.closest(".dwl-column-heading")) return false;
    return !collapsed || event.target instanceof Element && Boolean(event.target.closest(".dwl-collapsed-dropzone"));
  }
  function dropAction(column: string) {
    const source = items.find((item) => lifecycleRefKey(item.ref) === drag.current?.key);
    const action = source && onRequestAction && allowedTargets(source, typeFilter).find((target) => target.column === column)?.action;
    return source && action ? { source, action } : null;
  }
  function beginDrag(event: DragEvent<HTMLElement>, item: WorkItem) {
    if (!onRequestAction || !allowedTargets(item, typeFilter).length) { event.preventDefault(); return; }
    const key = lifecycleRefKey(item.ref);
    event.dataTransfer.setData(DRAG_MIME, key);
    event.dataTransfer.effectAllowed = "move";
    drag.current = { key, trigger: event.currentTarget.closest(".dwl-card")?.querySelector<HTMLButtonElement>(".dwl-item-title") ?? undefined };
    setDragKey(key);
  }
  function drop(event: DragEvent<HTMLElement>, column: string) {
    if (!drag.current) return;
    event.preventDefault();
    event.stopPropagation();
    const target = dropAction(column);
    if (target && event.dataTransfer.getData(DRAG_MIME) === drag.current.key) {
      onRequestAction?.(target.source.ref, target.action, drag.current.trigger);
    }
    clearDrag();
  }
  if (!items.length) return <WorkspaceState kind="no-data" title={emptyMessage} density="block" />;
  const mixed = typeFilter === "all";
  const columns = mixed
    ? TYPE_OPTIONS.filter((option) => items.some((item) => itemType(item) === option.value))
    : [...new Map([...(statusColumns ?? []), ...getLifecycleStatusColumns(items, typeFilter)]
      .map((column) => [column.value, column])).values()];
  const titleFor = workItemTitleFor(items);
  const selectedKey = selectedRef ? lifecycleRefKey(selectedRef) : null;
  return <div className="dwl-board-view">
    <p className="dwl-board-hint">{mixed
      ? "全部对象按类型分组浏览。选择一种类型可按业务状态查看。"
      : "按业务原生状态分列；状态操作请打开详情。"}</p>
    <div className={`dwl-board-scroll${dragKey ? " is-dragging" : ""}`} role="region" aria-label="工作项看板，可横向滚动" tabIndex={0}
      onDragEnd={clearDrag} onDrop={() => { if (drag.current) clearDrag(); }}
      onDragLeave={(event) => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDropColumn(null); }}
      onKeyDown={(event) => { if (event.key === "Escape" && drag.current) { event.preventDefault(); event.stopPropagation(); clearDrag(); } }}>
      <div className="dwl-board">{columns.map((column, index) => {
        const grouped = items.filter((item) => (mixed ? itemType(item)
          : `${item.nativeStatus.namespace}:${item.nativeStatus.value}`) === column.value);
        const collapsed = collapsedColumns.includes(column.value);
        const contentId = `${boardId}-column-${index}`;
        return <section className={`dwl-board-column${collapsed ? " is-collapsed" : ""}${dragKey && dropAction(column.value) ? " can-drop" : ""}${dropColumn === column.value ? " is-drop-target" : ""}`}
          key={column.value} aria-label={`${column.label}工作项`}
          onDragOver={(event) => {
            if (!drag.current || !Array.from(event.dataTransfer.types).includes(DRAG_MIME)) return;
            if (!acceptsDrop(event, collapsed) || !dropAction(column.value)) { setDropColumn(null); return; }
            event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = "move"; setDropColumn(column.value);
          }} onDrop={(event) => { if (acceptsDrop(event, collapsed)) drop(event, column.value); else clearDrag(); }}>
          <div className="dwl-column-heading"><h3>{column.label}<span className="dwl-column-count"><span className="dwl-sr-only">已加载 </span>{grouped.length}</span></h3>
            <button className="dwl-column-toggle" type="button" aria-expanded={!collapsed} aria-controls={contentId}
              aria-label={`${collapsed ? "展开" : "收起"}${column.label}列`} data-tip={collapsed ? "展开列" : "收起列"}
              onClick={() => toggleColumn(column.value)}>{collapsed ? <ChevronRight size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}</button>
          </div>
          <div className="dwl-drop-line" aria-hidden="true" />
          {collapsed && <div className="dwl-collapsed-dropzone" role="region" aria-label={`${column.label}放置区`}>
            <p>{dragKey ? dropAction(column.value) ? "放到这里，后续操作仍需确认" : "当前工作项不能放到此状态" : "列已收起；展开可查看工作项和状态操作"}</p>
          </div>}
          <div id={contentId} hidden={collapsed}>
          {grouped.length ? <ul className="dwl-board-cards">{grouped.map((item) => (
            <li className={`dwl-card${lifecycleRefKey(item.ref) === selectedKey ? " is-selected" : ""}`}
              key={lifecycleRefKey(item.ref)}>
              <div className="dwl-card-title">{onRequestAction && allowedTargets(item, typeFilter).length > 0 && <button type="button"
                className="dwl-drag-handle" draggable aria-label={`选择或拖动${typeLabel(item)}：${titleFor(item)}`}
                data-tip="拖动到可用状态列，后续操作将在详情中确认" onDragStart={(event) => beginDrag(event, item)}
                onClick={(event) => onSelect(item.ref, event.currentTarget)}><GripVertical size={14} aria-hidden="true" /></button>}
                <ItemTitle item={item} title={titleFor(item)} onSelect={onSelect} onOpen={onOpen} />
                <OpenButton item={item} title={titleFor(item)} onOpen={onOpen} /></div>
              <div className="dwl-card-meta"><span>{typeLabel(item)}</span>
                <ItemStatus item={item} />
                {item.priority ? <span className="dwl-priority" data-priority={item.priority.label}>{workItemPriority(item.priority.namespace, item.priority.label)}</span> : null}
                {item.archived ? <span className="dwl-archived">归档只读</span> : null}</div>
              <RequirementImpact item={item} compact onInspect={(ref, trigger) =>
                onInspectRelation ? onInspectRelation(item.ref, ref, trigger) : onSelect(ref, trigger)} />
              {item.planningProjectTitle ? <p className="dwl-card-plan">{item.planningProjectTitle}</p> : null}
              {(item.assignee || item.dueAt) && <div className="dwl-card-meta">
                {item.assignee ? <span>负责人：{item.assignee}</span> : null}
                {item.dueAt ? <DateValue value={item.dueAt} /> : null}
              </div>}
              {onRequestAction && allowedTargets(item, typeFilter).length > 0 && <div className="dwl-state-actions" role="group" aria-label={`${titleFor(item)}的可用状态操作`}>
                {allowedTargets(item, typeFilter).map(({ action }) => <button type="button" className="ws-btn ws-btn-quiet"
                  key={action} onClick={(event) => onRequestAction(item.ref, action, event.currentTarget)}>
                  {action === "resolve" && item.displayKind === "bug" ? "记录修复" : ACTION_LABELS[action]}</button>)}
              </div>}
            </li>
          ))}</ul> : <p className="dwl-empty-column">暂无工作项</p>}
          </div>
        </section>;
      })}</div>
    </div>
  </div>;
}
