//! 小说 Phase 5「连续性检查」模块。
//!
//! 规则只产生带证据的 Finding，不修改正文、时间线、人物、世界观或线索。
//! 运行范围与规则由作者显式选择；接受/驳回/修复必须填写原因，已修复是终态。
//! AI 建议通过独立来源标签展示，本面板没有「让 AI 直接改事实」的入口。
//!
//! 2026-11-29 布局收口：左检查配置（范围 + 规则 + 运行）→ 中结果统计/问题列表
//! → 右问题详情与证据定位。状态分层：未运行 / 运行中 / 通过 / 有问题 / 读取失败
//! 各自独立呈现；核心快照失败与辅助（章节/场景）失败分开处理，辅助失败只降级
//! 范围选择器。证据保持「章节/场景/版本/对象」粒度，不伪造行内锚点。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Play,
  ScrollText,
  ShieldCheck,
} from "lucide-react";
import {
  ConfirmDialog,
  DataCard,
  EmptyState,
  PageHeader,
  Select,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import { useContinuityData } from "./useContinuityData";
import { useContinuityActions } from "./useContinuityActions";
import type { ContinuityFindingDeletePreview } from "./continuityIpc";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import {
  CONTINUITY_FILTERS,
  CONTINUITY_SCOPE_LABELS,
  CONTINUITY_SCOPES,
  CONTINUITY_STATUS_TONES,
  continuitySeverityLabel,
  continuitySourceLabel,
  continuityStatusLabel,
  filterFindings,
  locationLabel,
  stampText,
  type ContinuityFilter,
  type ContinuityScope,
  type ContinuitySeverity,
  type ContinuityStatus,
  type NovelContinuityFinding,
} from "./continuity";
import { Field, LoadError } from "./shared";
import { ContinuityFindingDetail } from "./ContinuityFindingDetail";
import "./continuityDetail.css";

const CONTINUITY_OPERATION_KINDS = ["novel.continuity", "novel.continuity_finding", "novel.chapter", "novel.volume", "novel.scene"] as const;

const SCOPE_OPTIONS: SelectOption<ContinuityScope>[] = CONTINUITY_SCOPES.map((scope) => ({
  value: scope,
  label: CONTINUITY_SCOPE_LABELS[scope],
}));

const FILTERS = CONTINUITY_FILTERS.filter((item) => item.id !== "new");

const SEVERITY_TONE: Record<ContinuitySeverity, string> = {
  high: "is-danger",
  medium: "is-warn",
  low: "is-muted",
};

const SEVERITY_ORDER: Record<ContinuitySeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** 结果分组顺序：待处理 → 需复核 → 已接受 → 已驳回 → 已修复。 */
const STATUS_GROUP_ORDER: ContinuityStatus[] = ["new", "stale", "accepted", "dismissed", "fixed"];

function statusClass(status: ContinuityStatus): string {
  return CONTINUITY_STATUS_TONES[status] ?? "";
}

/** 按状态分组；组内先按严重度、再按最近检出排序，避免建议与严重问题混排。 */
function groupFindings(findings: NovelContinuityFinding[]) {
  const buckets = new Map<ContinuityStatus, NovelContinuityFinding[]>();
  for (const finding of findings) {
    const bucket = buckets.get(finding.status);
    if (bucket) bucket.push(finding);
    else buckets.set(finding.status, [finding]);
  }
  return STATUS_GROUP_ORDER.filter((status) => buckets.has(status)).map((status) => ({
    status,
    items: [...(buckets.get(status) ?? [])].sort((a, b) => {
      const severityDelta = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
      if (severityDelta !== 0) return severityDelta;
      return b.lastSeenAt.localeCompare(a.lastSeenAt);
    }),
  }));
}

function FindingRow({
  finding,
  selected,
  onSelect,
}: {
  finding: NovelContinuityFinding;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className={`novel-continuity-row is-sev-${finding.severity}${selected ? " is-selected" : ""}`}
      aria-label={`连续性问题 ${finding.title}`}
      aria-current={selected ? "true" : undefined}
      onClick={onSelect}
    >
      <span className={`novel-severity ${SEVERITY_TONE[finding.severity]}`}>
        {continuitySeverityLabel(finding.severity)}
      </span>
      <span className="novel-continuity-row-main">
        <strong>{finding.title}</strong>
        <span className="novel-continuity-row-meta">
          {continuitySourceLabel(finding.source)} · {finding.ruleTitle} ·{" "}
          {locationLabel(finding)}
        </span>
      </span>
      <span className={`novel-badge ${statusClass(finding.status)}`}>
        {continuityStatusLabel(finding.status)}
      </span>
    </button>
  );
}

export function ContinuityPanel({ projectId, archived, onNotice, navigateTo, navigationRequest, onNavigationConsumed }: CreativeModuleProps) {
  const data = useContinuityData(projectId);
  const { snapshot, chapters, scenes, loading, loadError, auxError, loadAll } = data;
  const [refreshing, setRefreshing] = useState(false);
  /** 后台刷新包裹层：保留旧数据可见，仅追加刷新中指示；不卸载列表。 */
  async function refreshAll(showSpinner = false) {
    setRefreshing(true);
    try {
      await loadAll(showSpinner);
    } finally {
      setRefreshing(false);
    }
  }
  const [reasonDraft, setReasonDraft] = useState<{ target: NovelContinuityFinding; value: string; epoch: number } | null>(null);
  const reasonView = reasonDraft?.epoch === data.epoch ? reasonDraft : null;
  const reasonDirty = Boolean(reasonView?.value.length);
  const [scopeKind, setScopeKind] = useState<ContinuityScope>("book");
  const [scopeId, setScopeId] = useState("");
  const [selectedRules, setSelectedRules] = useState<string[]>([]);
  const [filter, setFilter] = useState<ContinuityFilter>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [pendingReveal, setPendingReveal] = useState<string | null>(null);
  const consumedNavigationRef = useRef<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ContinuityFindingDeletePreview | null>(null);
  const rulesInitializedRef = useRef(false);
  useEffect(() => {
    setSelectedId(null); setScopeKind("book"); setScopeId(""); setSelectedRules([]); setFilter("open");
    setDeleteTarget(null); setReasonDraft(null); rulesInitializedRef.current = false;
    setPendingReveal(null);
  }, [projectId, data.epoch]);
  useEffect(() => {
    if (snapshot && !rulesInitializedRef.current) {
      setSelectedRules(snapshot.rules.map(rule => rule.id)); rulesInitializedRef.current = true;
    }
  }, [snapshot]);

  const filtered = useMemo(
    () => filterFindings(snapshot?.findings ?? [], filter),
    [snapshot, filter],
  );
  const liveSelected = snapshot?.findings.find((finding) => finding.id === selectedId) ?? null;
  const selected = liveSelected ?? reasonView?.target ?? null;
  const missing = Boolean(reasonView && !snapshot?.findings.some(row => row.id === reasonView.target.id));
  const groups = useMemo(() => groupFindings(filtered), [filtered]);
  const lastCompletedRun = snapshot?.runs.find(run => run.status === "completed" && run.source !== "ai_suggestion" && run.ruleIds.length > 0);
  const hasRun = Boolean(lastCompletedRun) || (snapshot?.findings.length ?? 0) > 0;

  useEffect(() => {
    if (reasonView) return;
    if (liveSelected && !filtered.some(finding => finding.id === liveSelected.id)) {
      setFilter("all");
      return;
    }
    if (filtered.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!filtered.some((finding) => finding.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId, reasonView, liveSelected]);

  const scopeOptions: SelectOption<string>[] = useMemo(() =>
    scopeKind === "chapter"
      ? chapters.map((chapter) => ({ value: chapter.id, label: chapter.title }))
      : scopeKind === "scene"
        ? scenes.map((scene) => ({
            value: scene.id,
            label: `${scene.title} · ${
              chapters.find((chapter) => chapter.id === scene.chapterId)?.title ?? "未分章"
            }`,
          }))
        : [], [scopeKind, chapters, scenes]);
  useEffect(() => {
    setScopeId(current => scopeKind === "book" ? "" : scopeOptions.some(option => option.value === current) ? current : scopeOptions[0]?.value ?? "");
  }, [scopeKind, scopeOptions]);

  const scopeText =
    scopeKind === "book"
      ? CONTINUITY_SCOPE_LABELS.book
      : scopeOptions.find((option) => option.value === scopeId)?.label ??
        CONTINUITY_SCOPE_LABELS[scopeKind];
  const { busy, running, actionError, setActionError, runCheck, updateFinding, previewDelete, deleteFinding } = useContinuityActions({
    projectId, archived, onNotice, data, scopeKind, scopeId, selectedRules, reasonTarget: reasonView?.target ?? null, deleteTarget,
    onDeletePreview: setDeleteTarget, onUpdated: id => { setReasonDraft(null); setSelectedId(id); },
    onDeleted: id => { setDeleteTarget(null); setSelectedId(null); setReasonDraft(current => current?.target.id === id ? null : current); },
  });
  useEffect(() => {
    const request = navigationRequest;
    if (!request || request.target.moduleId !== "continuity" || consumedNavigationRef.current === request.id) return;
    const consume = () => { consumedNavigationRef.current = request.id; onNavigationConsumed?.(request.id); };
    if (Date.now() - request.createdAt >= 20_000) {
      onNotice("info", "连续性问题定位请求已过期，请重新打开该问题。"); consume(); return;
    }
    if (loading || !snapshot || loadError || !data.current()) return;
    if (reasonDirty || busy) {
      onNotice("info", "当前连续性处理原因已保留，请先处理或放弃草稿，再重新打开目标问题。"); consume(); return;
    }
    const findingId = request.target.findingId;
    const finding = snapshot.findings.find(row => row.id === findingId && row.projectId === projectId);
    if (!finding) onNotice("info", "目标连续性问题已不存在，无法定位。");
    else {
      if (!filtered.some(row => row.id === finding.id)) setFilter("all");
      setSelectedId(finding.id); setPendingReveal(finding.id); setActionError(null);
      const scene = finding.scopeValid !== false && scenes.find(row => row.id === finding.scopeSceneId && row.projectId === projectId);
      const chapter = finding.scopeValid !== false && chapters.find(row => row.id === finding.scopeChapterId && row.projectId === projectId);
      const restoredKind: ContinuityScope = scene ? "scene" : chapter ? "chapter" : "book";
      const restoredId = scene ? scene.id : chapter ? chapter.id : null;
      setScopeKind(restoredKind); setScopeId(restoredId ?? "");
      const previousRun = snapshot.runs.find(run => run.status === "completed" && run.source !== "ai_suggestion" &&
        run.scopeKind === restoredKind && run.scopeId === restoredId && run.ruleIds.includes(finding.ruleId));
      const previousRules = previousRun?.ruleIds.filter(id => snapshot.rules.some(rule => rule.id === id));
      setSelectedRules(previousRules ?? snapshot.rules.filter(rule => rule.id === finding.ruleId).map(rule => rule.id));
    }
    consume();
  }, [navigationRequest, onNavigationConsumed, onNotice, loading, snapshot, loadError, data.current, projectId,
    reasonDirty, busy, filtered, scenes, chapters, lastCompletedRun, setActionError]);
  function openChapter(chapterId: string) {
    if (busy || !data.current() || !selected || missing || auxError || loadError) return;
    navigateTo?.({ moduleId: "manuscript", chapterId, returnTo: { moduleId: "continuity", findingId: selected.id } });
  }
  function changeReason(value: string) {
    if (busy || !data.current() || !selected) return;
    setReasonDraft(value ? { target: reasonView?.target ?? selected, value, epoch: data.epoch } : null);
  }
  function selectFinding(id: string) {
    if (busy || !data.current()) return;
    if (reasonDirty) { setActionError("请先处理或放弃当前原因草稿。"); return; }
    setSelectedId(id); setActionError(null);
  }
  function selectFilter(value: ContinuityFilter) {
    if (busy || !data.current()) return;
    if (reasonDirty) { setActionError("请先处理或放弃当前原因草稿。"); return; }
    setSelectedId(null); setFilter(value);
  }
  useProjectOperationRefresh(projectId, CONTINUITY_OPERATION_KINDS, () => { void refreshAll(false); }, busy || loading);
  useModuleGuard({ id: `novel-continuity:${projectId}`, label: "连续性处理原因", dirty: reasonDirty || busy,
    discard: () => { if (!busy) { setReasonDraft(null); setDeleteTarget(null); } },
  });

  return (
    <section className="novel-review-shell novel-continuity novel-cnt-root" aria-label="连续性检查">
      <PageHeader
        title="连续性检查"
        subtitle="规则只生成带证据的问题，不修改正文、时间线、人物、设定或线索；结论始终由作者确认。"
        context={
          <span className="novel-badge">
            <ShieldCheck size={12} aria-hidden="true" /> 不自动改事实
          </span>
        }
        testId="continuity-header"
      />

      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档；可以查看历史 Finding，但不能运行检查或改变状态。
        </div>
      )}

      {missing && <p className="novel-review-error" role="alert">Finding 已删除，原因草稿已保留，请复制后放弃草稿。</p>}

      {loading && !snapshot ? (
        <WorkspaceState
          kind="loading"
          title="正在加载连续性检查…"
          hint="读取规则、Finding、证据与最近运行记录。"
        />
      ) : loadError && !snapshot ? (
        <LoadError message={loadError} onRetry={() => void refreshAll(true)} />
      ) : snapshot ? (
        <>
          {/* 后台刷新中：旧数据保留，仅追加刷新指示，不替换成空白。 */}
          {refreshing && !loading && (
            <WorkspaceState
              kind="refreshing"
              density="inline"
              title="正在更新连续性数据…"
            />
          )}

          {/* 刷新失败：保留旧数据，明确说明展示的是上次结果。 */}
          {loadError && (
            <WorkspaceState
              kind="stale-error"
              title="连续性数据刷新失败，正在显示上次加载的结果"
              hint={loadError}
              action={
                <button type="button" className="novel-btn" onClick={() => void refreshAll()}>
                  重试
                </button>
              }
            />
          )}

          {actionError && (
            <p className="novel-review-error" role="alert">
              <AlertTriangle size={14} /> {actionError}
            </p>
          )}

          <div className="novel-cnt-grid">
            <WorkspacePanel
              className="novel-cnt-config"
              title="检查配置"
              subtitle="范围 + 规则；运行只生成本地 Finding"
              bodyClassName="novel-cnt-config-body"
            >
              <div className="novel-cnt-scope">
                <Field label="检查范围" htmlFor="continuity-scope">
                  <Select
                    id="continuity-scope"
                    ariaLabel="检查范围"
                    value={scopeKind}
                    options={SCOPE_OPTIONS}
                    disabled={archived || busy}
                    onChange={(value) => {
                      setScopeKind(value);
                      setScopeId(
                        value === "chapter"
                          ? (chapters[0]?.id ?? "")
                          : value === "scene"
                            ? (scenes[0]?.id ?? "")
                            : "",
                      );
                    }}
                  />
                </Field>
                {scopeKind !== "book" && (
                  <Field
                    label={scopeKind === "chapter" ? "章节" : "场景"}
                    htmlFor="continuity-scope-target"
                  >
                    <Select
                      id="continuity-scope-target"
                      ariaLabel={scopeKind === "chapter" ? "检查章节" : "检查场景"}
                      value={scopeId}
                      options={scopeOptions}
                      placeholder={scopeOptions.length === 0 ? "暂无可检查对象" : "请选择"}
                      disabled={archived || busy}
                      onChange={setScopeId}
                    />
                  </Field>
                )}
              </div>

              <p className="novel-meta">
                当前范围：{scopeText}。全书会检查所有章节；章节 / 场景只检查所选对象。
              </p>

              <section className="novel-cnt-rule-picker" aria-label="检查规则">
                <header className="novel-cnt-section-head">
                  <h4>规则（{snapshot.rules.length}）</h4>
                  <span className="novel-meta">取消勾选可缩小本次检查</span>
                </header>
                {snapshot.rules.length === 0 ? (
                  <WorkspaceState
                    kind="error"
                    density="inline"
                    title="检查规则未加载"
                    hint="规则元数据为空，暂时无法运行检查；请重试。"
                    action={
                      <button type="button" className="novel-btn" onClick={() => void refreshAll()}>
                        重新读取
                      </button>
                    }
                  />
                ) : (
                  <ul className="novel-cnt-rule-list">
                    {snapshot.rules.map((rule) => (
                      <li className="novel-cnt-rule-row" key={rule.id}>
                        <ScrollText className="novel-cnt-rule-icon" />
                        <div className="novel-cnt-rule-body">
                          <label className="novel-continuity-rule">
                            <input
                              type="checkbox"
                              checked={selectedRules.includes(rule.id)}
                              disabled={archived || busy}
                              onChange={(event) => {
                                setSelectedRules((current) =>
                                  event.target.checked
                                    ? [...current, rule.id]
                                    : current.filter((id) => id !== rule.id),
                                );
                              }}
                            />
                            <span className="novel-cnt-rule-title">{rule.title}</span>
                          </label>
                          <span className="novel-cnt-rule-badges">
                            <span className={`novel-badge ${SEVERITY_TONE[rule.severity]}`}>
                              {continuitySeverityLabel(rule.severity)}
                            </span>
                            <span className="novel-badge">
                              {continuitySourceLabel(rule.source)}
                            </span>
                          </span>
                          <span className="novel-cnt-rule-desc">{rule.description}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              {auxError && (
                <WorkspaceState
                  kind="error"
                  density="inline"
                  title="范围选择器已降级"
                  hint={auxError}
                  action={
                    <button type="button" className="novel-btn" onClick={() => void refreshAll()}>
                      重新读取
                    </button>
                  }
                />
              )}

              <div className="novel-cnt-run-actions">
                {/* 首次运行只在中间「检查结果」引导里给一个主按钮，避免同屏两个同名主操作；
                    已有结果后回到配置区重跑。 */}
                {hasRun ? (
                  <button
                    type="button"
                    className="novel-btn novel-btn-primary"
                    disabled={archived || busy || reasonDirty || selectedRules.length === 0}
                    onClick={() => void runCheck()}
                  >
                    <Play size={13} /> {running ? "检查中…" : "运行检查"}
                  </button>
                ) : (
                  <span className="novel-meta">尚未运行：在「检查结果」中运行第一次检查。</span>
                )}
                <span className="novel-meta" role="status">
                  最近运行：
                  {snapshot.summary.lastRunAt
                    ? `${stampText(snapshot.summary.lastRunAt)} · ${snapshot.summary.lastRunScope}`
                    : "尚未运行"}
                </span>
              </div>
            </WorkspacePanel>

            <WorkspacePanel
              className="novel-cnt-results"
              title="检查结果"
              subtitle={
                snapshot.summary.lastRunAt
                  ? `上次运行 ${stampText(snapshot.summary.lastRunAt)} · ${snapshot.summary.lastRunScope}`
                  : "尚未运行"
              }
              toolbar={
                snapshot.findings.length > 0 && !running ? (
                  <div className="novel-review-filters" role="group" aria-label="Finding 筛选">
                    {FILTERS.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`novel-filter-chip${filter === item.id ? " is-active" : ""}`}
                        aria-pressed={filter === item.id}
                        onClick={() => selectFilter(item.id)}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                ) : undefined
              }
              bodyClassName="novel-cnt-results-body"
            >
              {running ? (
                <WorkspaceState
                  kind="loading"
                  title="正在运行连续性检查…"
                  hint={`范围：${scopeText} · 规则 ${selectedRules.length} 条；只读取正文与设定，不写库。`}
                />
              ) : !hasRun ? (
                <EmptyState
                  size="lg"
                  title="还没有检查结果"
                  hint={`尚未运行检查。左侧共 ${snapshot.rules.length} 条规则（严重度与来源见规则列表），范围可选全书、单章或场景；运行只生成带证据的问题，不改正文。`}
                  action={
                    <button
                      type="button"
                      className="novel-btn novel-btn-primary"
                      disabled={archived || busy || reasonDirty || selectedRules.length === 0}
                      onClick={() => void runCheck()}
                    >
                      <Play size={13} /> 运行检查
                    </button>
                  }
                />
              ) : snapshot.findings.length === 0 ? (
                <EmptyState
                  size="lg"
                  className="novel-cnt-passed"
                  icon={<CheckCircle2 size={26} />}
                  title={lastCompletedRun?.findingsTotal === 0 ? "本次所选规则未检出问题" : "暂无保留的检查问题"}
                  hint={lastCompletedRun
                    ? `范围：${CONTINUITY_SCOPE_LABELS[lastCompletedRun.scopeKind]}${lastCompletedRun.scopeKind === "book" ? "" : ` · ${lastCompletedRun.scopeName}`}；本次运行所选 ${lastCompletedRun.ruleIds.length} 条规则。${lastCompletedRun.findingsTotal === 0 ? "结论仅覆盖此次运行的范围与规则。" : "历史结果已不在当前列表，不代表当时未检出问题。"}`
                    : "尚无可核实的完成记录，请选择范围与规则后运行检查。"}
                />
              ) : (
                <>
                  <div className="novel-cnt-stats">
                    <DataCard
                      label="严重问题"
                      value={snapshot.summary.high}
                      description="高风险规则检出，优先处理"
                      tone="danger"
                    />
                    <DataCard
                      label="一般问题"
                      value={snapshot.summary.medium}
                      description="需要确认的一致性问题"
                      tone="warning"
                    />
                    <DataCard
                      label="建议优化"
                      value={snapshot.summary.low}
                      description="低风险建议，不阻断定稿"
                      tone="muted"
                    />
                  </div>

                  <div className="novel-review-summary novel-cnt-summary-strip" aria-label="连续性摘要">
                    <span>总计 {snapshot.summary.total}</span>
                    <span>待处理 {snapshot.summary.newCount}</span>
                    <span>已接受 {snapshot.summary.accepted}</span>
                    <span>需复核 {snapshot.summary.stale}</span>
                    <span>已驳回 {snapshot.summary.dismissed}</span>
                    <span>已修复 {snapshot.summary.fixed}</span>
                  </div>

                  {groups.length === 0 ? (
                    <WorkspaceState
                      kind="no-results"
                      title="当前筛选没有问题"
                      hint={`已按「${FILTERS.find((item) => item.id === filter)?.label ?? filter}」筛选；清除筛选可查看全部问题。`}
                      action={
                        <button
                          type="button"
                          className="novel-btn"
                          onClick={() => selectFilter("all")}
                        >
                          显示全部
                        </button>
                      }
                    />
                  ) : (
                    groups.map((group) => {
                      const issues = group.items.filter((item) => item.severity !== "low");
                      const suggestions = group.items.filter((item) => item.severity === "low");
                      const split = issues.length > 0 && suggestions.length > 0;
                      const renderRow = (finding: NovelContinuityFinding) => (
                        <li key={finding.id}>
                          <FindingRow
                            finding={finding}
                            selected={finding.id === selectedId}
                            onSelect={() => selectFinding(finding.id)}
                          />
                        </li>
                      );
                      return (
                        <section
                          className="novel-cnt-group"
                          key={group.status}
                          aria-label={`${continuityStatusLabel(group.status)}问题`}
                        >
                          <header className="novel-cnt-group-head">
                            <span className={`novel-badge ${statusClass(group.status)}`}>
                              {continuityStatusLabel(group.status)}
                            </span>
                            <span className="novel-meta">{group.items.length} 条</span>
                          </header>
                          {split ? (
                            <>
                              <ul className="novel-continuity-rows">
                                {issues.map(renderRow)}
                              </ul>
                              <p className="novel-cnt-tier-label">建议优化（低风险，不阻断）</p>
                              <ul className="novel-continuity-rows">
                                {suggestions.map(renderRow)}
                              </ul>
                            </>
                          ) : (
                            <ul className="novel-continuity-rows">
                              {group.items.map(renderRow)}
                            </ul>
                          )}
                        </section>
                      );
                    })
                  )}
                </>
              )}
            </WorkspacePanel>

            <WorkspacePanel
              className="novel-cnt-detail-panel"
              title="问题详情"
              subtitle={selected ? locationLabel(selected) : "选择中间列表的一条问题"}
              bodyClassName="novel-cnt-detail-body"
            >
              {selected ? (
                <ContinuityFindingDetail
                  finding={selected}
                  filtered={filtered}
                  archived={archived}
                  busy={busy}
                  onSelect={selectFinding}
                  reason={reasonView?.value ?? ""}
                  onReasonChange={changeReason}
                  onDiscardReason={() => setReasonDraft(null)}
                  writeBlocked={missing}
                  onAction={updateFinding}
                  onDelete={(finding) => void previewDelete(finding)}
                  chapters={chapters}
                  scenes={scenes}
                  onOpenChapter={navigateTo && !auxError && !loadError ? openChapter : undefined}
                  navigationUnavailable={auxError || loadError ? "关联资料读取失败，刷新核实当前章节与场景后再打开正文。" : undefined}
                  reveal={pendingReveal === selected.id}
                  onRevealed={() => setPendingReveal(null)}
                />
              ) : (
                <WorkspaceState
                  kind="no-selection"
                  title="未选择 Finding"
                  hint={
                    snapshot.findings.length === 0
                      ? "运行检查后，带证据的问题会显示在这里。"
                      : "从中间列表选择一条问题查看证据、影响范围与处理记录。"
                  }
                />
              )}
            </WorkspacePanel>
          </div>
        </>
      ) : null}

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        danger
        title="删除这条连续性问题？"
        confirmLabel="删除问题"
        detail={
          deleteTarget
            ? `“${deleteTarget.target.title}”及其 ${deleteTarget.impact.evidenceDeleted} 条证据、${deleteTarget.impact.historyEntriesDeleted} 条状态历史会删除。正文、时间线、人物与设定保留。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteFinding()}
      />
    </section>
  );
}
