import { useEffect, useState } from "react";
import { Select } from "../../../../components/ui";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { queryLifecycleQualityQueue } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import { useLifecycleResource } from "./useLifecycleResource";

const STATES = { unrecorded: "未登记人工验收", current: "对应读取快照已有记录", stale: "范围有变化，待复验" };

export default function LifecycleQualityView({ request, selected, active, revision, readOnly, onSelect, onFeature, onEvidence, onPlans, onChanged }: {
  request: LifecycleRequest; selected: EntityRef | null; active: boolean; revision: number; readOnly: boolean;
  onSelect: (ref: EntityRef) => void; onFeature: (ref: EntityRef) => void; onEvidence: () => void;
  onPlans: () => void; onChanged: () => void;
}) {
  const [filter, setFilter] = useState("all");
  const [feature, setFeature] = useState<EntityRef | null>(selected?.kind === "feature" ? selected : null);
  useEffect(() => { setFeature(selected?.kind === "feature" ? selected : null); }, [selected?.id, selected?.kind]);
  const [refresh, setRefresh] = useState(0);
  const queue = useLifecycleResource(JSON.stringify(request), () => queryLifecycleQualityQueue(request), active, revision + refresh);
  const rows = (queue.data?.features ?? []).filter((row) => filter === "all" || (filter === "review" ? row.nativeStatus.value === "review" : row.qualityState === filter));
  function select(ref: EntityRef) { setFeature(ref); onSelect(ref); }
  if (active && feature) return <LifecycleQualityPanel key={feature.id} workspaceProjectId={request.workspaceProjectId} featureId={feature.id}
    readOnly={readOnly} onClose={() => setFeature(null)} onFeature={() => onFeature(feature)} onEvidence={onEvidence}
    onChanged={() => { setRefresh((value) => value + 1); onChanged(); }} />;
  return <section className="lifecycle-detail-body" aria-label="质量与验收待办">
    <div className="lifecycle-actions"><h3>质量与验收待办</h3>
      <Select ariaLabel="验收待办筛选" value={filter} onChange={setFilter} options={[
        { value: "all", label: "全部功能" }, { value: "review", label: "原生状态待评审" },
        ...Object.entries(STATES).map(([value, label]) => ({ value, label })),
      ]} />
      <button className="btn small" type="button" disabled={queue.busy} onClick={() => setRefresh((value) => value + 1)}>刷新待办</button></div>
    {queue.busy && <p role="status">正在核对功能与验收记录范围…</p>}
    {queue.error && <p role="alert">{errorMessage(queue.error)}</p>}
    {queue.data && <>
      <p className="lifecycle-meta">已读取 {queue.data.features.length} 项功能，共 {queue.data.total} 项。{queue.data.truncated ? "当前范围已截断，请使用项目搜索缩小范围。" : ""}
        人工结论对应提交时的快照，记录存在不代表当前代码已通过。</p>
      <ul className="lifecycle-records">{rows.map((row) => <li key={row.ref.id}>
        <button className="btn ghost small" type="button" aria-pressed={feature?.id === row.ref.id} onClick={() => select(row.ref)}>{row.title}</button>
        <span>{row.nativeStatus.label} · {STATES[row.qualityState]}{row.lastAt ? ` · ${formatLocalizedDateTime(row.lastAt)}` : ""}</span>
      </li>)}</ul>
      {!rows.length && <p>当前范围没有符合筛选的功能。</p>}
      {!queue.data.features.length && !readOnly && <button className="btn" type="button" onClick={onPlans}>前往规划创建功能与标准</button>}
    </>}
  </section>;
}
