import { useState } from "react";
import { queryLifecycleRoadmap, type LifecycleRoadmapRow } from "../../../../lib/developmentLifecycleDelivery";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDate } from "../../../../i18n/format";
import { WorkspaceState } from "../../../../components/ui";
import { useLifecycleResource } from "./useLifecycleResource";
import "./lifecycle-visual-views.css";

const KINDS = { phase: "阶段", milestone: "里程碑", feature: "功能", task: "任务" };
const timestamp = (value: string | null) => { const parsed = value ? Date.parse(value) : NaN; return Number.isFinite(parsed) ? parsed : null; };

export default function LifecycleRoadmapView({ request, active, revision, onSelect, onOpen, onPlans }: {
  request: LifecycleRequest; active: boolean; revision: number; onSelect: (ref: EntityRef) => void;
  onOpen: (ref: EntityRef) => void; onPlans: (planningProjectId?: string, milestoneId?: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const result = useLifecycleResource(JSON.stringify(request), () => queryLifecycleRoadmap(request), active, revision + refresh);
  const rows = result.data?.rows ?? [];
  const scheduled = rows.filter((row) => timestamp(row.startAt) !== null || timestamp(row.dueAt) !== null)
    .sort((a, b) => (timestamp(a.startAt) ?? timestamp(a.dueAt)!) - (timestamp(b.startAt) ?? timestamp(b.dueAt)!));
  const unscheduled = rows.filter((row) => timestamp(row.startAt) === null && timestamp(row.dueAt) === null);
  const dates = scheduled.flatMap((row) => [timestamp(row.startAt), timestamp(row.dueAt)]).filter((value): value is number => value !== null);
  const min = dates.length ? Math.min(...dates) : 0; const max = dates.length ? Math.max(...dates) : 0;
  const span = Math.max(max - min, 86400000);
  const withDependencies = rows.filter((row) => row.dependsOn.length > 0).length;
  function select(row: LifecycleRoadmapRow, open = false) {
    if (row.kind === "phase" || row.kind === "milestone") { onPlans(row.planningProjectId ?? undefined, row.id); return; }
    const ref: EntityRef = { workspaceProjectId: request.workspaceProjectId, kind: row.kind, id: row.id, planningProjectId: row.planningProjectId };
    if (open) onOpen(ref); else onSelect(ref);
  }
  return <section className="lifecycle-detail-body dwl-roadmap-view" aria-label="研发路线图">
    <header className="dwl-visual-heading">
      <div><h3>路线图</h3><p>从实际排期与前置依赖，查看阶段、里程碑和工作项的推进顺序。</p></div>
      <div className="lifecycle-actions"><button className="btn small" type="button" onClick={() => onPlans()}>管理目标与计划</button>
        <button className="btn ghost small" type="button" disabled={result.busy}
          onClick={() => setRefresh((value) => value + 1)}>刷新路线图</button></div>
    </header>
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
      {scheduled.length > 0 && <>
        <div className="dwl-roadmap-section-heading"><h4>已排期</h4>
          <div className="dwl-visual-legend" role="group" aria-label="排期图例">
            <span><i className="dwl-legend-range" aria-hidden="true" />起止日期区间</span>
            <span><i className="dwl-legend-point" aria-hidden="true" />单一日期标记</span>
          </div>
        </div>
        <p className="dwl-visual-hint">时间范围：{formatLocalizedDate(min)} — {formatLocalizedDate(max)}。仅按已有日期绘制，单一日期不代表持续时间。</p>
        <div className="dwl-list-scroll" role="region" aria-label="路线图时间表，可横向滚动" tabIndex={0}>
          <table className="dwl-table dwl-roadmap-table"><caption className="dwl-sr-only">按开始或目标日期排序的真实排期与前置依赖</caption>
            <thead><tr><th scope="col">工作项 / 计划</th><th scope="col">日期</th><th scope="col">排期
              <div className="dwl-roadmap-axis" aria-hidden="true"><span>{formatLocalizedDate(min)}</span>{max !== min && <span>{formatLocalizedDate(max)}</span>}</div>
            </th><th scope="col">前置依赖</th></tr></thead>
            <tbody>{scheduled.map((row) => {
              const start = timestamp(row.startAt); const due = timestamp(row.dueAt);
              const range = start !== null && due !== null && start <= due;
              const point = due ?? start!;
              return <tr key={`${row.kind}:${row.id}`}>
                <th scope="row"><button className="dwl-item-title" type="button" onClick={() => select(row)}
                  onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); select(row, true); } }}>{row.title}</button>
                  <div className="dwl-roadmap-row-meta"><span>{KINDS[row.kind]}</span>
                    <button className="btn ghost small" type="button" aria-label={`${row.kind === "phase" || row.kind === "milestone" ? "查看计划" : "打开详情"}：${row.title}`}
                      onClick={() => select(row, true)}>{row.kind === "phase" || row.kind === "milestone" ? "查看计划" : "打开详情"}</button></div></th>
                <td className="dwl-roadmap-dates">{start !== null && <span><span className="dwl-visual-hint">开始</span> {formatLocalizedDate(start)}</span>}
                  {due !== null && <span><span className="dwl-visual-hint">目标</span> {formatLocalizedDate(due)}</span>}</td>
                <td><div className="lifecycle-date-track" aria-label={range ? "已有起止日期区间" : "单一日期标记"}>
                  {range ? <span className="lifecycle-date-range" style={{ left: `${(start - min) / span * 100}%`, width: `${Math.max(0.5, (due - start) / span * 100)}%` }} />
                    : <span className="lifecycle-date-point" style={{ left: `${(point - min) / span * 100}%` }} />}
                </div>{start !== null && due !== null && start > due && <p className="dwl-roadmap-date-warning">开始晚于目标，请在来源编辑器核对。</p>}</td>
                <td>{row.dependsOn.length ? <ul className="dwl-roadmap-dependencies">{row.dependsOn.map((entry, index) => <li key={`${entry.id}:${index}`}>{entry.title}</li>)}</ul>
                  : <span className="dwl-visual-hint">未记录依赖</span>}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </>}
      {rows.length > 0 && <section className="dwl-roadmap-unscheduled" aria-label="待排程">
        <div className="dwl-roadmap-section-heading"><h4>待排程 <span>{unscheduled.length} 项</span></h4></div>
        <p className="dwl-visual-hint">尚无有效日期的对象保留在这里，打开详情或来源计划后安排日期。</p>
        {unscheduled.length ? <ul className="dwl-roadmap-unscheduled-list">{unscheduled.map((row) => <li key={`${row.kind}:${row.id}`}>
          <div><button className="dwl-item-title" type="button" onClick={() => select(row, true)}>{row.title}</button>
            <span className="dwl-visual-hint">{KINDS[row.kind]} · 尚无有效日期</span></div>
          <div className="dwl-roadmap-pending-dependencies"><span className="dwl-visual-hint">前置依赖{row.dependsOn.length ? ` · ${row.dependsOn.length} 项` : " · 未记录"}</span>
            {row.dependsOn.length > 0 && <ul className="dwl-roadmap-dependencies">{row.dependsOn.map((entry, index) => <li key={`${entry.id}:${index}`}>{entry.title}</li>)}</ul>}</div>
        </li>)}</ul> : <p className="dwl-visual-hint">当前读取范围内的对象均已设置日期。</p>}
      </section>}
    </>}
  </section>;
}
