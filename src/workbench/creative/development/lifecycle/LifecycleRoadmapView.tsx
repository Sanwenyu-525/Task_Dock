import { useState } from "react";
import { queryLifecycleRoadmap, type LifecycleRoadmapRow } from "../../../../lib/developmentLifecycleDelivery";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDate } from "../../../../i18n/format";
import { useLifecycleResource } from "./useLifecycleResource";

const KINDS = { phase: "阶段", milestone: "里程碑", feature: "功能", task: "任务" };
const timestamp = (value: string | null) => { const parsed = value ? Date.parse(value) : NaN; return Number.isFinite(parsed) ? parsed : null; };

export default function LifecycleRoadmapView({ request, active, revision, onSelect, onOpen, onPlans }: {
  request: LifecycleRequest; active: boolean; revision: number; onSelect: (ref: EntityRef) => void;
  onOpen: (ref: EntityRef) => void; onPlans: (planningProjectId?: string, milestoneId?: string) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const result = useLifecycleResource(JSON.stringify(request), () => queryLifecycleRoadmap(request), active, revision + refresh);
  const rows = result.data?.rows ?? [];
  const scheduled = rows.filter((row) => timestamp(row.startAt) !== null || timestamp(row.dueAt) !== null);
  const unscheduled = rows.filter((row) => timestamp(row.startAt) === null && timestamp(row.dueAt) === null);
  const dates = scheduled.flatMap((row) => [timestamp(row.startAt), timestamp(row.dueAt)]).filter((value): value is number => value !== null);
  const min = Math.min(...dates); const max = Math.max(...dates); const span = Math.max(max - min, 86400000);
  function select(row: LifecycleRoadmapRow, open = false) {
    if (row.kind === "phase" || row.kind === "milestone") { onPlans(row.planningProjectId ?? undefined, row.id); return; }
    const ref: EntityRef = { workspaceProjectId: request.workspaceProjectId, kind: row.kind, id: row.id, planningProjectId: row.planningProjectId };
    if (open) onOpen(ref); else onSelect(ref);
  }
  return <section className="lifecycle-detail-body" aria-label="研发路线图">
    <div className="lifecycle-actions"><h3>真实排期</h3><button className="btn small" type="button" disabled={result.busy}
      onClick={() => setRefresh((value) => value + 1)}>刷新路线图</button></div>
    <p>仅展示已有日期。没有开始日期的功能和任务使用目标日期标记；没有日期的对象单列为待排程。</p>
    {result.busy && <p role="status">正在读取阶段、里程碑与实际排期…</p>}
    {result.error && <p role="alert">{errorMessage(result.error)}</p>}
    {result.data && <>
      <p className="lifecycle-meta">已加载 {rows.length} 项，共 {result.data.total} 项。{result.data.truncated ? "当前范围已截断，请缩小筛选。" : ""}</p>
      {scheduled.length > 0 && <>
        <p className="lifecycle-meta">时间范围：{formatLocalizedDate(min)} — {formatLocalizedDate(max)}</p>
        <div className="dwl-list-scroll" role="region" aria-label="路线图时间表，可横向滚动" tabIndex={0}>
          <table className="dwl-table"><thead><tr><th scope="col">对象</th><th scope="col">日期</th><th scope="col">排期</th><th scope="col">依赖</th></tr></thead>
            <tbody>{scheduled.map((row) => {
              const start = timestamp(row.startAt); const due = timestamp(row.dueAt);
              const range = start !== null && due !== null && start <= due;
              const point = due ?? start!;
              return <tr key={`${row.kind}:${row.id}`}>
                <th scope="row"><button className="dwl-item-title" type="button" onClick={() => select(row)}
                  onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); select(row, true); } }}>{row.title}</button>
                  <span className="lifecycle-meta">{KINDS[row.kind]}</span></th>
                <td>{row.startAt && <span>开始 {formatLocalizedDate(row.startAt)}<br /></span>}
                  {row.dueAt && <span>目标 {formatLocalizedDate(row.dueAt)}</span>}</td>
                <td><div className="lifecycle-date-track" aria-label={range ? "已有起止日期区间" : "单一日期标记"}>
                  {range ? <span className="lifecycle-date-range" style={{ left: `${(start - min) / span * 100}%`, width: `${Math.max(0.5, (due - start) / span * 100)}%` }} />
                    : <span className="lifecycle-date-point" style={{ left: `${(point - min) / span * 100}%` }} />}
                </div>{start !== null && due !== null && start > due && <p>起止日期需在来源编辑器核对。</p>}</td>
                <td>{row.dependsOn.length ? row.dependsOn.map((entry) => entry.title).join("、") : "未记录依赖"}</td>
              </tr>;
            })}</tbody>
          </table>
        </div>
      </>}
      <section aria-label="待排程"><h4>待排程（已加载 {unscheduled.length} 项）</h4>
        {unscheduled.length ? <ul className="lifecycle-records">{unscheduled.map((row) => <li key={`${row.kind}:${row.id}`}>
          <button className="btn ghost small" type="button" onClick={() => select(row, true)}>{row.title}</button>
          <span>{KINDS[row.kind]} · 未设置合法日期</span>
        </li>)}</ul> : <p>当前读取范围内没有待排程对象。</p>}
        {!rows.length && <button className="btn" type="button" onClick={() => onPlans()}>前往目标与计划</button>}
      </section>
    </>}
  </section>;
}
