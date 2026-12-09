import { useEffect, useMemo, useState } from "react";
import { ClipboardCheck, Info, RefreshCw, SearchX, ShieldCheck } from "lucide-react";
import { DataCard, EmptyState, Select, StatusBadge, WorkspaceState } from "../../../../components/ui";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { queryLifecycleQualityQueue } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import { useLifecycleResource } from "./useLifecycleResource";
import "./lifecycleQualityRelease.css";

/** 人工验收状态：只描述「记录与当前读取快照的关系」，不表示功能已通过。 */
const QUALITY_STATES: Record<string, { label: string; tone: "neutral" | "info" | "warning" }> = {
  unrecorded: { label: "未登记人工验收", tone: "neutral" },
  current: { label: "对应当前读取快照", tone: "info" },
  stale: { label: "范围有变化，待复验", tone: "warning" },
};
const STATE_FILTERS = [
  { value: "all", label: "全部人工验收状态" },
  { value: "unrecorded", label: "未登记人工验收" },
  { value: "current", label: "对应当前读取快照" },
  { value: "stale", label: "范围有变化，待复验" },
];

/** 尚未核实完整数据范围的指标：如实列出，不给 0 值也不画图。 */
const UNMEASURED = "任务阻塞、Bug 修复与回归、版本通过率、构建失败趋势";

const hours = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} 小时`);

export default function LifecycleQualityView({ request, selected, active, revision, readOnly, onSelect, onFeature, onEvidence, onPlans, onChanged, onDetailChange }: {
  request: LifecycleRequest; selected: EntityRef | null; active: boolean; revision: number; readOnly: boolean;
  onSelect: (ref: EntityRef) => void; onFeature: (ref: EntityRef) => void; onEvidence: () => void;
  onPlans: () => void; onChanged: () => void; onDetailChange?: (open: boolean) => void;
}) {
  const [qualityFilter, setQualityFilter] = useState("all");
  const [nativeFilter, setNativeFilter] = useState("all");
  const [feature, setFeature] = useState<EntityRef | null>(selected?.kind === "feature" ? selected : null);
  useEffect(() => { setFeature(selected?.kind === "feature" ? selected : null); }, [selected?.id, selected?.kind]);
  const [refresh, setRefresh] = useState(0);
  const queue = useLifecycleResource(JSON.stringify(request), () => queryLifecycleQualityQueue(request), active, revision + refresh);
  const data = queue.data;
  const features = data?.features ?? [];
  const nativeOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of features) if (!seen.has(row.nativeStatus.value)) seen.set(row.nativeStatus.value, row.nativeStatus.label);
    return [{ value: "all", label: "全部原生状态" }, ...[...seen].map(([value, label]) => ({ value, label }))];
  }, [features]);
  const rows = features.filter((row) =>
    (nativeFilter === "all" || row.nativeStatus.value === nativeFilter)
    && (qualityFilter === "all" || row.qualityState === qualityFilter));
  const counts = features.reduce((total, row) => ({ ...total, [row.qualityState]: (total[row.qualityState] ?? 0) + 1 }), {} as Record<string, number>);
  const pending = (counts.unrecorded ?? 0) + (counts.stale ?? 0);
  const filtered = qualityFilter !== "all" || nativeFilter !== "all";
  const statistics = data?.statistics;
  const emptyProject = Boolean(data) && data!.total === 0;
  function select(ref: EntityRef) { setFeature(ref); onSelect(ref); onDetailChange?.(true); }
  if (active && feature) return <LifecycleQualityPanel key={feature.id} workspaceProjectId={request.workspaceProjectId} featureId={feature.id}
    readOnly={readOnly} onClose={() => { setFeature(null); onDetailChange?.(false); }} onFeature={() => onFeature(feature)} onEvidence={onEvidence}
    onChanged={() => { setRefresh((value) => value + 1); onChanged(); }} />;

  const scope = data && data.total > 0
    ? data.truncated
      ? `仅读取到 ${features.length} / ${data.total} 项功能，统计与列表均不完整。`
      : `统计与列表覆盖当前查询读取的 ${features.length} 项功能。`
    : "";
  return <section className="lifecycle-detail-body lifecycle-delivery-view lq-view" aria-label="质量与验收">
    <header className="lq-head">
      <div className="lq-head-copy">
        <h3>质量与验收</h3>
        <p className="lq-lead">{emptyProject ? "当前范围内还没有功能；先在目标与计划中创建功能并填写验收标准。"
          : `人工验收独立留痕，不会自动完成功能或任务。${scope || "人工结论只对应保存时的读取快照，不代表当前代码通过。"}`}</p>
      </div>
      <div className="lq-head-actions">
        {readOnly ? <StatusBadge tone="neutral" size="sm" icon={<ShieldCheck size={13} aria-hidden="true" />}>只读</StatusBadge> : null}
        <button className="btn small" type="button" disabled={queue.busy} onClick={() => setRefresh((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" />{queue.busy ? "正在刷新…" : "刷新"}</button>
      </div>
    </header>
    {readOnly ? <WorkspaceState kind="archived" density="inline" title="项目已归档：本页只读"
      hint="仍可查看验收待办、历史记录与证据正文；登记人工验收与更新代码快照已停用。" /> : null}
    {active && queue.busy && !data && <WorkspaceState kind="loading" title="正在读取功能与人工验收记录" hint="同时核对验收记录对应的读取快照。" />}
    {queue.error && <WorkspaceState kind={data ? "stale-error" : "error"} density={data ? "inline" : "block"}
      title={data ? "刷新失败，正在显示上次读取结果" : "质量与验收读取失败"}
      hint={<>{errorMessage(queue.error)}{data ? " 当前数值与待办可能已过期。" : ""}</>}
      action={<button className="btn small" type="button" onClick={() => setRefresh((value) => value + 1)}>重试</button>} />}
    {data && <>
      {data.truncated && <p className="lq-banner" role="status"><Info size={14} aria-hidden="true" />
        <span><strong>当前结果已截断：</strong>只读取到 {features.length} / {data.total} 项功能，以下统计与待办不代表全项目，需先缩小查询范围再下结论。</span></p>}
      {!emptyProject && <>
      <section className="lq-stats" aria-label="质量概览">
        <DataCard label="平均功能交付周期" loading={queue.busy && !statistics}
          value={statistics ? hours(statistics.averageDeliveryHours) : "—"}
          description={statistics
            ? `来源：规划状态历史 · 样本 ${statistics.deliverySample} / ${features.length} 项${statistics.averageDeliveryHours === null ? " · 样本不足，暂不给出均值" : ""}`
            : "统计尚未读取"} />
        <DataCard label="记录的功能返工" loading={queue.busy && !statistics}
          value={statistics ? (statistics.reworkCount === null ? "—" : `${statistics.reworkCount} 次`) : "—"}
          description={statistics
            ? `口径：评审中或完成后回退到待开始 / 进行中 · 有状态历史 ${statistics.reworkSample} / ${features.length} 项`
            : "统计尚未读取"} />
        <DataCard label="待人工处理" value={`${pending} 项`}
          description={`未登记 ${counts.unrecorded ?? 0} · 待复验 ${counts.stale ?? 0} · 已有记录 ${counts.current ?? 0}；按本次读取范围计数`} />
      </section>
      <p className="lq-scope-note"><Info size={14} aria-hidden="true" />
        {UNMEASURED}尚未核实完整数据范围，本页不展示这些指标，也不以 0 值代替。</p>
      <div className="lq-filter-bar" role="group" aria-label="质量筛选">
        <label className="lq-field"><span>原生状态</span>
          <Select ariaLabel="原生状态筛选" value={nativeFilter} onChange={setNativeFilter} options={nativeOptions} /></label>
        <label className="lq-field"><span>人工验收</span>
          <Select ariaLabel="人工验收状态筛选" value={qualityFilter} onChange={setQualityFilter} options={STATE_FILTERS} /></label>
        <span className="lq-filter-sum" role="status">显示 {rows.length} / {features.length} 项</span>
        {filtered && <button className="btn ghost small" type="button" onClick={() => { setQualityFilter("all"); setNativeFilter("all"); }}>清除质量筛选</button>}
      </div>
      </>}
      {!features.length && data.total === 0
        ? <EmptyState size="lg" icon={<ClipboardCheck size={22} aria-hidden="true" />} title="当前范围内没有可验收的功能"
            hint="已按当前计划范围查询；功能若在历史或已归档计划中，把「筛选 → 范围」切换为历史计划即可。确实还没有功能时，先在目标与计划中创建功能并填写验收标准。"
            action={<button className="btn" type="button" onClick={onPlans}>前往规划创建功能与标准</button>} />
        : !rows.length
          ? <EmptyState size="md" icon={<SearchX size={20} aria-hidden="true" />} title="当前筛选没有匹配的功能"
              hint="功能与验收记录都已读取，只是没有符合当前原生状态或人工验收状态的项目。"
              action={<button className="btn" type="button" onClick={() => { setQualityFilter("all"); setNativeFilter("all"); }}>清除质量筛选</button>} />
          : <ul className="lq-rows" aria-label="验收待办">
            <li className="lq-row lq-row-head" aria-hidden="true"><span>功能</span><span>原生状态</span><span>人工验收</span><span>最近记录</span><span /></li>
            {rows.map((row) => <li className="lq-row" key={row.ref.id} data-state={row.qualityState}>
              <div className="lq-row-main">
                <button className="dwl-item-title" type="button" aria-pressed={feature?.id === row.ref.id} onClick={() => select(row.ref)}>{row.title}</button>
              </div>
              <span className="lq-row-native"><StatusBadge tone="neutral" size="sm">{row.nativeStatus.label}</StatusBadge></span>
              <span className="lq-row-state"><StatusBadge tone={QUALITY_STATES[row.qualityState].tone} size="sm">{QUALITY_STATES[row.qualityState].label}</StatusBadge></span>
              <span className="lq-row-time">{row.lastAt ? formatLocalizedDateTime(row.lastAt) : "尚无记录"}</span>
              <button className="btn ghost small lq-row-open" type="button" aria-label={`进入功能验收：${row.title}`} onClick={() => select(row.ref)}>查看验收</button>
            </li>)}</ul>}
    </>}
  </section>;
}
