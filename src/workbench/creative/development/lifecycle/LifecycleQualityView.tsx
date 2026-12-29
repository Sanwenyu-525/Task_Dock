import { useEffect, useMemo, useState } from "react";
import { ClipboardCheck, Info, RefreshCw, SearchX, ShieldCheck } from "lucide-react";
import { DataCard, EmptyState, Select, StatusBadge, WorkspaceState } from "../../../../components/ui";
import type { EntityRef, LifecycleRequest } from "../../../../lib/developmentLifecycle";
import { queryLifecycleQualityQueue } from "../../../../lib/developmentLifecycleDelivery";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import LifecycleItemQualityPanel from "./LifecycleItemQualityPanel";
import CapabilityGapsHint from "./CapabilityGapsHint";
import { useLifecycleResource } from "./useLifecycleResource";
import "./lifecycleQualityRelease.css";

/** 人工验收状态：只描述「记录与当前读取快照的关系」，不表示功能已通过。 */
const QUALITY_STATES: Record<string, { label: string; tone: "neutral" | "info" | "warning" }> = {
  unrecorded: { label: "未登记人工验收", tone: "neutral" },
  current: { label: "对应当前读取快照", tone: "info" },
  stale: { label: "范围有变化，待复验", tone: "warning" },
  unverified: { label: "制品待核验", tone: "neutral" },
};
const STATE_FILTERS = [
  { value: "all", label: "全部人工验收状态" },
  { value: "unrecorded", label: "未登记人工验收" },
  { value: "current", label: "对应当前读取快照" },
  { value: "stale", label: "范围有变化，待复验" },
  { value: "unverified", label: "制品待核验" },
];

/** 尚未核实完整数据范围的指标：如实列出，不给 0 值也不画图。 */
const UNMEASURED = "任务阻塞、Bug 修复与回归、版本通过率、构建失败趋势";

const hours = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} 小时`);

export default function LifecycleQualityView({ request, selected, active, revision, readOnly, onSelect, onClear, onFeature, onEvidence, onPlans, onCapability, onChanged, onDetailChange }: {
  request: LifecycleRequest; selected: EntityRef | null; active: boolean; revision: number; readOnly: boolean;
  onSelect: (ref: EntityRef) => void; onClear: () => void; onFeature: (ref: EntityRef) => void; onEvidence: () => void;
  onPlans: () => void; onCapability?: () => void; onChanged: () => void; onDetailChange?: (open: boolean) => void;
}) {
  const [qualityFilter, setQualityFilter] = useState("all");
  const [nativeFilter, setNativeFilter] = useState("all");
  const [detailNavigationLocked, setDetailNavigationLocked] = useState(false);
  const feature = selected?.kind === "feature" ? selected : null;
  const item = selected?.kind === "item" ? selected : null;
  const [refresh, setRefresh] = useState(0);
  const queue = useLifecycleResource(JSON.stringify(request), () => queryLifecycleQualityQueue(request), active, revision + refresh);
  const data = queue.data;
  const features = data?.features ?? [];
  const items = data?.items ?? [];
  const itemsTotal = data?.itemsTotal ?? items.length;
  const nativeOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of features) if (!seen.has(row.nativeStatus.value)) seen.set(row.nativeStatus.value, row.nativeStatus.label);
    return [{ value: "all", label: "全部原生状态" }, ...[...seen].map(([value, label]) => ({ value, label }))];
  }, [features]);
  const rows = features.filter((row) =>
    (nativeFilter === "all" || row.nativeStatus.value === nativeFilter)
    && (qualityFilter === "all" || row.qualityState === qualityFilter));
  const counts = features.reduce((total, row) => ({ ...total, [row.qualityState]: (total[row.qualityState] ?? 0) + 1 }), {} as Record<string, number>);
  const currentCount = counts.current ?? 0;
  const filtered = qualityFilter !== "all" || nativeFilter !== "all";
  const statistics = data?.statistics;
  const emptyProject = Boolean(data) && data!.total === 0;
  const showingPrevious = data !== null && (queue.busy || Boolean(queue.error));
  const detailOpen = active && Boolean(feature || item);
  useEffect(() => { onDetailChange?.(detailOpen); }, [detailOpen, onDetailChange]);
  if (active && (item || feature)) {
    return <div className="lq-detail-layout">
      <aside className="lq-detail-queue" aria-label="当前验收队列">
        <header className="lq-section-head"><h4>验收队列</h4>
          {data && <span className="lq-section-note">{rows.length} 项功能 · {items.length} 项事项</span>}
        </header>
        {showingPrevious && <p className="lq-section-note">仍显示上次读取的队列。</p>}
        {data && (data.truncated || data.itemsTruncated) && <p className="lq-section-note">
          当前只读取到部分功能或事项；此队列不是全项目范围。
        </p>}
        {detailNavigationLocked && <p className="lq-section-note" role="status">完成或取消当前验收操作后可切换。</p>}
        {!data && <p className="lq-section-note">{queue.error ? "队列读取失败，可返回待办后重试。" : "正在读取验收队列…"}</p>}
        <ul className="lq-detail-queue-list" aria-label="功能与事项验收">
          {[...rows, ...items].map((row) => {
            const isSelected = selected !== null && selected.kind === row.ref.kind && selected.id === row.ref.id;
            const state = QUALITY_STATES[row.qualityState];
            return <li key={`${row.ref.kind}:${row.ref.id}`}>
              <button type="button" className="lq-queue-card" aria-pressed={isSelected}
                disabled={detailNavigationLocked && !isSelected}
                onClick={() => { if (!isSelected && !detailNavigationLocked) onSelect(row.ref); }}>
                <span className="lq-queue-title">{row.title}</span>
                <span className="lq-queue-meta">
                  <span>{row.ref.kind === "item" ? "事项" : "功能"}</span>
                  <StatusBadge tone={state?.tone ?? "neutral"} size="sm">{state?.label ?? row.qualityState}</StatusBadge>
                </span>
              </button>
            </li>;
          })}
        </ul>
        {data && !rows.length && !items.length && <p className="lq-section-note">当前范围暂无其他可查看的记录。</p>}
      </aside>
      {item ? <LifecycleItemQualityPanel key={item.id} workspaceProjectId={request.workspaceProjectId} itemId={item.id}
        readOnly={readOnly} onClose={onClear} onNavigationLockChange={setDetailNavigationLocked}
        onChanged={() => { setRefresh((value) => value + 1); onChanged(); }} />
        : feature && <LifecycleQualityPanel key={feature.id} workspaceProjectId={request.workspaceProjectId} featureId={feature.id}
          readOnly={readOnly} onClose={onClear} onFeature={() => onFeature(feature)} onEvidence={onEvidence}
          onNavigationLockChange={setDetailNavigationLocked}
          onChanged={() => { setRefresh((value) => value + 1); onChanged(); }} />}
    </div>;
  }

  const scope = data && data.total > 0
    ? data.truncated
      ? `仅读取到 ${features.length} / ${data.total} 项功能，统计与列表均不完整。`
      : `统计与列表覆盖当前查询读取的 ${features.length} 项功能。`
    : "";
  return <section className="lifecycle-detail-body lifecycle-delivery-view lq-view" aria-label="质量与验收">
    <header className="lq-head">
      <div className="lq-head-copy">
        <h3>质量与验收</h3>
        <p className="lq-lead">{emptyProject ? (showingPrevious ? "上次读取时，当前范围内没有可验收的功能；是否仍为空尚未确认。"
          : readOnly ? "当前范围内没有可验收的功能。项目已归档，只能查看记录。"
          : "当前范围内还没有功能；先在目标与计划中创建功能并填写验收标准。")
          : `人工验收独立留痕，不会自动完成功能或任务。记录覆盖不等于通过，制品结论仅限所选制品。${scope || "人工结论只对应保存时的读取快照，不代表当前代码通过。"}`}</p>
      </div>
      <div className="lq-head-actions">
        {readOnly ? <StatusBadge tone="neutral" size="sm" icon={<ShieldCheck size={13} aria-hidden="true" />}>只读</StatusBadge> : null}
        <button className="btn small" type="button" disabled={queue.busy} onClick={() => setRefresh((value) => value + 1)}>
          <RefreshCw size={14} aria-hidden="true" />{queue.busy ? "正在刷新…" : "刷新"}</button>
      </div>
    </header>
    {readOnly ? <WorkspaceState kind="archived" density="inline" title="项目已归档：本页只读"
      hint="仍可查看验收待办、历史记录与证据正文；登记人工验收与更新代码快照已停用。" /> : null}
    <CapabilityGapsHint workspaceProjectId={request.workspaceProjectId} active={active} revision={revision + refresh}
      readOnly={readOnly} onCapability={onCapability} />
    {active && queue.busy && !data && <WorkspaceState kind="loading" title="正在读取功能与人工验收记录" hint="同时核对验收记录对应的读取快照。" />}
    {active && queue.busy && data && <p className="lq-banner" role="status"><Info size={14} aria-hidden="true" />
      正在刷新，仍显示上次读取结果。</p>}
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
        <DataCard label="当前快照记录覆盖" value={`${currentCount} / ${features.length} 项`}
            description={`未登记 ${counts.unrecorded ?? 0} · 待复验 ${counts.stale ?? 0}${counts.unverified ? ` · 待核验 ${counts.unverified}` : ""} · 已有当前快照记录 ${currentCount}。按本次读取范围计数，表示记录覆盖，不是通过率。`} />
      </section>
      <p className="lq-scope-note"><Info size={14} aria-hidden="true" />
        {UNMEASURED}尚未核实完整数据范围，本页不展示这些指标，也不以 0 值代替。</p>
      <div className="lq-filter-bar" role="group" aria-label="质量筛选">
        <label className="lq-field"><span>原生状态</span>
          <Select ariaLabel="原生状态筛选" value={nativeFilter} onChange={(value) => { setNativeFilter(value); onClear(); }} options={nativeOptions} /></label>
        <label className="lq-field"><span>人工验收</span>
          <Select ariaLabel="人工验收状态筛选" value={qualityFilter} onChange={(value) => { setQualityFilter(value); onClear(); }} options={STATE_FILTERS} /></label>
        <span className="lq-filter-sum" role="status">显示 {rows.length} / {features.length} 项</span>
        {filtered && <button className="btn ghost small" type="button" onClick={() => { setQualityFilter("all"); setNativeFilter("all"); onClear(); }}>清除质量筛选</button>}
      </div>
      </>}
      {!features.length && data.total === 0
        ? <EmptyState size="lg" icon={<ClipboardCheck size={22} aria-hidden="true" />} title={showingPrevious ? "上次读取未发现可验收的功能" : "当前范围内没有可验收的功能"}
            hint={showingPrevious ? "刷新成功后再确认当前范围是否为空。" : readOnly ? "当前项目只读。若要查看历史或已归档计划的功能，可将查询范围切换为历史计划。"
              : "已按当前计划范围查询；功能若在历史或已归档计划中，可将查询范围切换为历史计划。确实还没有功能时，先在目标与计划中创建功能并填写验收标准。"}
            action={readOnly || showingPrevious ? undefined : <button className="btn" type="button" onClick={onPlans}>前往规划创建功能与标准</button>} />
        : !rows.length
          ? <EmptyState size="md" icon={<SearchX size={20} aria-hidden="true" />} title={showingPrevious ? "上次读取结果中没有符合当前筛选的功能" : "当前筛选没有匹配的功能"}
              hint={showingPrevious ? "可以清除筛选查看上次读取的功能；刷新成功后再确认当前结果。"
                : "功能与验收记录都已读取，只是没有符合当前原生状态或人工验收状态的项目。"}
              action={<button className="btn" type="button" onClick={() => { setQualityFilter("all"); setNativeFilter("all"); onClear(); }}>清除质量筛选</button>} />
          : <ul className="lq-rows" aria-label="验收待办">
            <li className="lq-row lq-row-head" aria-hidden="true"><span>功能</span><span>原生状态</span><span>人工验收</span><span>最近记录</span><span /></li>
            {rows.map((row) => <li className="lq-row" key={row.ref.id} data-state={row.qualityState}>
              <div className="lq-row-main">
                <button className="dwl-item-title" type="button" onClick={() => onSelect(row.ref)}>{row.title}</button>
                {row.revision != null && <p className="lq-section-note">功能修订 {row.revision}
                  {row.reviewedRevision != null && ` · 验收修订 ${row.reviewedRevision}`}
                  {row.artifactName ? ` · 仅限 ${row.artifactName}` : row.reviewedRevision != null && " · 仅人工记录"}</p>}
                {row.staleReason && <p className="lq-section-note lq-stale">{row.staleReason}</p>}
              </div>
              <span className="lq-row-native"><StatusBadge tone="neutral" size="sm">{row.nativeStatus.label}</StatusBadge></span>
              <span className="lq-row-state"><StatusBadge tone={QUALITY_STATES[row.qualityState].tone} size="sm">{QUALITY_STATES[row.qualityState].label}</StatusBadge></span>
              <span className="lq-row-time">{row.lastAt ? formatLocalizedDateTime(row.lastAt) : "尚无记录"}</span>
              <button className="btn ghost small lq-row-open" type="button" aria-label={`进入功能验收：${row.title}`} onClick={() => onSelect(row.ref)}>查看验收</button>
            </li>)}</ul>}
      <section className="lq-section" aria-label="开发事项验收">
        <header className="lq-section-head"><h4>开发事项验收</h4>
          <p className="lq-section-note">项目级，不随计划范围变化：共 {itemsTotal} 项{data.itemsTruncated ? `，当前只读取前 ${items.length} 项` : ""}。事项验收记录独立留存，不替代功能验收或制品结论。</p></header>
        {!items.length
          ? <div className="lq-section-empty"><p>当前项目还没有可验收的开发事项；在「开发事项」新建后可在这里登记逐条验收。</p></div>
          : <ul className="lq-rows" aria-label="事项验收待办">
            <li className="lq-row lq-row-head" aria-hidden="true"><span>事项</span><span>原生状态</span><span>人工验收</span><span>最近记录</span><span /></li>
            {items.map((row) => <li className="lq-row" key={row.ref.id} data-state={row.qualityState}>
              <div className="lq-row-main">
                <button className="dwl-item-title" type="button" onClick={() => onSelect(row.ref)}>{row.title}</button>
                <p className="lq-section-note">事项更新 {formatLocalizedDateTime(row.revision)}
                  {row.reviewedRevision && ` · 上次验收更新 ${formatLocalizedDateTime(row.reviewedRevision)}`}</p>
                {row.staleReason && <p className="lq-section-note lq-stale">{row.staleReason}</p>}
              </div>
              <span className="lq-row-native"><StatusBadge tone="neutral" size="sm">{row.nativeStatus.label}</StatusBadge></span>
              <span className="lq-row-state"><StatusBadge tone={QUALITY_STATES[row.qualityState]?.tone ?? "neutral"} size="sm">{QUALITY_STATES[row.qualityState]?.label ?? row.qualityState}</StatusBadge></span>
              <span className="lq-row-time">{row.lastAt ? formatLocalizedDateTime(row.lastAt) : "尚无记录"}</span>
              <button className="btn ghost small lq-row-open" type="button" aria-label={`进入事项验收：${row.title}`} onClick={() => onSelect(row.ref)}>查看验收</button>
            </li>)}</ul>}
      </section>
    </>}
  </section>;
}
