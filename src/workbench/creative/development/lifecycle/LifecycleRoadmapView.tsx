import { useEffect, useState } from "react";
import { ScheduleEditor } from "./ScheduleEditor";
import { ScheduleImpactDialog } from "./ScheduleImpactDialog";
import { ChevronRight } from "lucide-react";
import { queryLifecycleRoadmap, type LifecycleRoadmapRow } from "../../../../lib/developmentLifecycleDelivery";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDate } from "../../../../i18n/format";
import { duplicateTaskTitles, taskLabel } from "../../../../lib/taskDisplay";
import { WorkspaceState } from "../../../../components/ui";
import { useLifecycleResource } from "./useLifecycleResource";
import "./lifecycle-visual-views.css";

const KINDS = { phase: "阶段", milestone: "里程碑", feature: "功能", task: "任务" };
const DAY_MS = 86_400_000;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RFC3339_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const DATE_FORMAT: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "2-digit", timeZone: "UTC" };

// Date-only Planning values are calendar dates. Task instants are observed in
// the local calendar, then both are placed on the same evenly spaced day axis.
function roadmapDay(value: string | null): number | null {
  if (!value || (!CALENDAR_DATE.test(value) && !RFC3339_TIME.test(value))) return null;
  const prefix = value.slice(0, 10);
  const midnight = new Date(prefix + "T00:00:00Z");
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== prefix) return null;
  if (value === prefix) return midnight.getTime();
  const instant = new Date(value);
  if (!Number.isFinite(instant.getTime())) return null;
  const day = new Date(0);
  return day.setUTCFullYear(instant.getFullYear(), instant.getMonth(), instant.getDate());
}

const formatDay = (day: number) => formatLocalizedDate(day, DATE_FORMAT);

export default function LifecycleRoadmapView({ request, active, revision, onSelect, onOpen, onPlans }: {
  request: LifecycleRequest; active: boolean; revision: number; onSelect: (ref: EntityRef, source?: HTMLElement) => void;
  onOpen: (ref: EntityRef, source?: HTMLElement) => void; onPlans: (planningProjectId?: string, milestoneId?: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const [editing, setEditing] = useState<LifecycleRoadmapRow | null>(null);
  const [impact, setImpact] = useState<LifecycleRoadmapRow | null>(null);
  const requestKey = JSON.stringify(request);
  useEffect(() => { setEditing(null); setImpact(null); }, [requestKey, active]);
  const result = useLifecycleResource(JSON.stringify(request), () => queryLifecycleRoadmap(request), active, revision + refresh);
  const rows = result.data?.rows ?? [];
  const repeated = duplicateTaskTitles(rows.filter(row => row.kind === "task").map(row => row.title));
  const titleFor = (row: LifecycleRoadmapRow) => taskLabel(row.title, row.id, row.kind === "task" && repeated.has(row.title));
  const entries = rows.map((row) => ({ row, start: roadmapDay(row.startAt), due: roadmapDay(row.dueAt) }));
  const scheduled = entries.flatMap(({ row, start, due }) => {
    // Reverse ranges are drawn as a single point on their target day.
    const firstDay = start !== null && due !== null && start > due ? due : start ?? due;
    return firstDay === null ? [] : [{ row, start, due, firstDay, lastDay: due ?? firstDay }];
  }).sort((left, right) => left.firstDay - right.firstDay);
  const unscheduled = entries.filter(({ start, due }) => start === null && due === null).map(({ row }) => row);
  const dates = scheduled.flatMap(({ firstDay, lastDay }) => [firstDay, lastDay]);
  const min = dates.length ? Math.min(...dates) : 0; const max = dates.length ? Math.max(...dates) : 0;
  const span = Math.max(max - min, DAY_MS);
  const withDependencies = rows.filter((row) => row.dependsOn.length > 0).length;
  const edit = (row: LifecycleRoadmapRow) => <>
    {row.scheduleRevision != null &&
    <button type="button" className="ws-btn ws-btn-quiet dwl-row-open" aria-label={`排期：${titleFor(row)}`}
      disabled={result.busy || !!result.error} onClick={() => setEditing(row)}>排期</button>}
    {row.kind !== "milestone" && <button type="button" className="ws-btn ws-btn-quiet dwl-row-open"
      aria-label={`影响分析：${titleFor(row)}`} disabled={result.busy || !!result.error}
      onClick={() => setImpact(row)}>影响分析</button>}
  </>;
  const dependencies = (row: LifecycleRoadmapRow) => <ul className="dwl-roadmap-dependencies">
    {row.dependsOn.map((entry) => <li key={entry.id}><span>{entry.title}</span>
      {entry.warning && <p className="dwl-roadmap-date-warning">{entry.warning}</p>}</li>)}
  </ul>;
  function select(row: LifecycleRoadmapRow, source: HTMLButtonElement, open = false) {
    if (row.kind === "phase" || row.kind === "milestone") { onPlans(row.planningProjectId ?? undefined, row.id); return; }
    const ref: EntityRef = { workspaceProjectId: request.workspaceProjectId, kind: row.kind, id: row.id, planningProjectId: row.planningProjectId };
    if (open) onOpen(ref, source); else onSelect(ref, source);
  }
  return <section className="lifecycle-detail-body dwl-roadmap-view" aria-label="研发路线图">
    <h3 className="dwl-sr-only">路线图</h3>
    {active && impact && impact.kind !== "milestone" && rows.includes(impact) &&
      <ScheduleImpactDialog root={request.workspaceProjectId} id={impact.id} kind={impact.kind}
        close={() => setImpact(null)} open={(node, trigger) => {
          setImpact(null);
          if (impact.kind === "phase") onPlans(node.planId ?? undefined, node.id);
          else if (impact.kind === "task" || impact.kind === "feature") {
            onOpen({workspaceProjectId: request.workspaceProjectId, kind: impact.kind, id: node.id, planningProjectId: node.planId}, trigger);
          }
        }} />}
    {active && editing && rows.includes(editing) && <ScheduleEditor row={editing} root={request.workspaceProjectId}
      onClose={() => setEditing(null)} onSaved={() => { setEditing(null); setRefresh(v => v + 1); }} />}
    <div className="dwl-roadmap-head">
      <p className="dwl-roadmap-lead">从实际排期与前置依赖，查看阶段、里程碑和工作项的推进顺序。</p>
      <div className="lifecycle-actions"><button className="btn small" type="button" onClick={() => onPlans()}>管理目标与计划</button>
        <button className="btn ghost small" type="button" disabled={result.busy}
          onClick={() => setRefresh((value) => value + 1)}>刷新路线图</button></div>
    </div>
    {result.busy && <p role="status">正在读取阶段、里程碑与实际排期…</p>}
    {result.error && <WorkspaceState kind="error" title="路线图读取失败" hint={errorMessage(result.error)}
      action={<button className="btn small" type="button" disabled={result.busy} onClick={() => setRefresh((value) => value + 1)}>重试路线图</button>} />}
    {result.data && <>
      <div className="dwl-roadmap-summary" role="status"><span><strong>{scheduled.length}</strong> 项已排期</span>
        <span><strong>{unscheduled.length}</strong> 项待排程</span><span><strong>{withDependencies}</strong> 项有前置依赖</span>
        <span className="dwl-visual-hint">已加载 {rows.length} / {result.data.total} 项</span></div>
      {result.data.truncated && <p className="dwl-visual-hint">当前范围已截断，请缩小筛选后查看剩余排期。</p>}
      {!rows.length && <WorkspaceState kind="no-data" title="当前范围没有可展示的排期对象"
        hint="可调整上方范围与筛选，或在目标与计划中安排阶段和里程碑。"
        action={<button className="btn small" type="button" onClick={() => onPlans()}>前往目标与计划</button>} />}
      {scheduled.length === 0 && rows.length > 0 && <p className="dwl-roadmap-empty-schedule" role="note">
        时间轴为空：可在待排程列表为功能或任务设置开始时间，也可在「目标与计划」安排阶段和里程碑。</p>}
      {scheduled.length > 0 && <>
        <div className="dwl-roadmap-section-heading"><h4>已排期</h4>
          <div className="dwl-visual-legend" role="group" aria-label="排期图例">
            <span><i className="dwl-legend-range" aria-hidden="true" />起止日期区间</span>
            <span><i className="dwl-legend-point" aria-hidden="true" />单一日期标记</span>
          </div>
        </div>
        <p className="dwl-visual-hint">时间范围：{formatDay(min)} — {formatDay(max)}。仅按已有日期绘制，单一日期不代表持续时间。</p>
        <div className="dwl-list-scroll" role="region" aria-label="路线图时间表，可横向滚动" tabIndex={0}>
          <table className="dwl-table dwl-roadmap-table"><caption className="dwl-sr-only">按开始或目标日期排序的真实排期与前置依赖</caption>
            <thead><tr><th scope="col">工作项 / 计划</th><th scope="col">日期</th><th scope="col">排期
              <div className="dwl-roadmap-axis" aria-hidden="true"><span>{formatDay(min)}</span>{max !== min && <span>{formatDay(max)}</span>}</div>
            </th><th scope="col">前置依赖</th></tr></thead>
            <tbody>{scheduled.map(({ row, start, due, firstDay, lastDay }) => {
              const range = firstDay < lastDay;
              const reversed = start !== null && due !== null && (start > due ||
                (row.kind === "task" && row.startAt && row.dueAt && Date.parse(row.startAt) > Date.parse(row.dueAt)));
              return <tr key={`${row.kind}:${row.id}`}>
                <th scope="row"><button className="dwl-item-title" type="button" onClick={(event) => select(row, event.currentTarget)}
                  onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); select(row, event.currentTarget, true); } }}>{titleFor(row)}</button>
                  <div className="dwl-roadmap-row-meta"><span>{KINDS[row.kind]}</span>{edit(row)}
                    <button className="ws-btn ws-btn-quiet dwl-row-open" type="button" aria-label={`${row.kind === "phase" || row.kind === "milestone" ? "查看计划" : "打开详情"}：${titleFor(row)}`}
                      onClick={(event) => select(row, event.currentTarget, true)}>{row.kind === "phase" || row.kind === "milestone" ? "查看计划" : "打开详情"}</button></div></th>
                <td className="dwl-roadmap-dates">{start !== null && <span><span className="dwl-visual-hint">开始</span> {formatDay(start)}</span>}
                  {due !== null && <span><span className="dwl-visual-hint">目标</span> {formatDay(due)}</span>}</td>
                <td><div className="lifecycle-date-track" aria-label={range ? "已有起止日期区间" : "单一日期标记"}>
                  {range ? <span className="lifecycle-date-range" style={{ left: `${(firstDay - min) / span * 100}%`, width: `${(lastDay - firstDay) / span * 100}%` }} />
                    : <span className="lifecycle-date-point" style={{ left: `${(firstDay - min) / span * 100}%` }} />}
                </div>{reversed && <p className="dwl-roadmap-date-warning">开始晚于目标，请在来源编辑器核对。</p>}</td>
                <td>{row.dependsOn.length ? dependencies(row)
                  : <span className="dwl-visual-hint">未记录依赖</span>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </>}
      {rows.length > 0 && <section className="dwl-roadmap-unscheduled" aria-label="待排程">
        <div className="dwl-roadmap-section-heading"><h4>待排程 <span>{unscheduled.length} 项</span></h4></div>
        <p className="dwl-visual-hint">尚无有效日期的对象保留在这里，打开详情或来源计划后安排日期。</p>
        {unscheduled.length ? <ul className="dwl-roadmap-unscheduled-list">{unscheduled.map((row) => {
          const actionLabel = row.kind === "phase" || row.kind === "milestone" ? "查看计划" : "打开详情";
          return <li key={`${row.kind}:${row.id}`}>
          <div className="dwl-roadmap-pending-main">
            <button className="dwl-item-title" type="button" onClick={(event) => select(row, event.currentTarget, true)}>{titleFor(row)}</button>
            <span className="dwl-roadmap-pending-meta">{KINDS[row.kind]} · 尚无有效日期</span>{edit(row)}</div>
          <div className="dwl-roadmap-pending-dependencies"><span className="dwl-roadmap-dep-label">前置依赖{row.dependsOn.length ? ` · ${row.dependsOn.length} 项` : " · 未记录"}</span>
            {row.dependsOn.length > 0 && dependencies(row)}</div>
          <button className="ws-btn ws-btn-quiet dwl-open" type="button" aria-label={`${actionLabel}：${titleFor(row)}`} data-tip={actionLabel}
            onClick={(event) => select(row, event.currentTarget, true)}><ChevronRight size={16} aria-hidden="true" /></button>
        </li>;
        })}</ul> : <p className="dwl-visual-hint">当前读取范围内的对象均已设置日期。</p>}
      </section>}
    </>}
  </section>;
}
