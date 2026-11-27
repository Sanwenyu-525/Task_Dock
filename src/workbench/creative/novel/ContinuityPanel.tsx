//! 小说 Phase 5「连续性检查」模块。
//!
//! 规则只产生带证据的 Finding，不修改正文、时间线、人物、世界观或线索。
//! 运行范围与规则由作者显式选择；接受/驳回/修复必须填写原因，已修复是终态。
//! AI 建议通过独立来源标签展示，本面板没有「让 AI 直接改事实」的入口。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, Play, ShieldCheck } from "lucide-react";
import { EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import {
  novelChapterList,
  novelContinuityFindingUpdate,
  novelContinuityRun,
  novelContinuitySnapshot,
  novelScenePlanningSnapshot,
} from "./ipc";
import {
  CONTINUITY_FILTERS,
  CONTINUITY_SCOPE_LABELS,
  CONTINUITY_SCOPES,
  CONTINUITY_STATUS_LABELS,
  CONTINUITY_STATUS_TONES,
  confidenceText,
  continuityActions,
  continuitySeverityLabel,
  continuitySourceLabel,
  continuityStatusLabel,
  evidenceTypeLabel,
  filterFindings,
  locationLabel,
  stampText,
  type ContinuityFilter,
  type ContinuityScope,
  type ContinuityStatus,
  type NovelContinuityFinding,
  type NovelContinuitySnapshot,
} from "./continuity";
import { Field, LoadError, errorText } from "./shared";

const SCOPE_OPTIONS: SelectOption<ContinuityScope>[] = CONTINUITY_SCOPES.map((scope) => ({
  value: scope,
  label: CONTINUITY_SCOPE_LABELS[scope],
}));

const FILTERS = CONTINUITY_FILTERS.filter((item) => item.id !== "new");

function statusClass(status: ContinuityStatus): string {
  return CONTINUITY_STATUS_TONES[status] ?? "";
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
      className={`novel-continuity-row${selected ? " is-selected" : ""}`}
      aria-label={`连续性问题 ${finding.title}`}
      onClick={onSelect}
    >
      <span className={`novel-severity is-${finding.severity}`}>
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

function Detail({
  finding,
  archived,
  busy,
  onAction,
}: {
  finding: NovelContinuityFinding;
  archived: boolean;
  busy: boolean;
  onAction: (status: ContinuityStatus, reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setReason("");
    setError(null);
  }, [finding.id]);

  async function act(status: ContinuityStatus) {
    if (!reason.trim()) {
      setError("请填写处理原因，便于以后复核。");
      return;
    }
    setError(null);
    await onAction(status, reason.trim());
  }

  return (
    <div className="novel-continuity-detail">
      <div className="novel-continuity-detail-head">
        <div>
          <h3>{finding.title}</h3>
          <div className="novel-review-issue-meta">
            <span>{continuitySourceLabel(finding.source)}</span>
            <span>规则：{finding.ruleTitle} v{finding.ruleVersion}</span>
            <span>置信度 {confidenceText(finding.confidence)}</span>
            <span>{locationLabel(finding)}</span>
          </div>
        </div>
        <span className={`novel-badge ${statusClass(finding.status)}`}>
          {continuityStatusLabel(finding.status)}
        </span>
      </div>

      <p className="novel-continuity-explanation">{finding.explanation}</p>

      <div className="novel-continuity-target">
        <span>目标</span>
        <strong>{finding.targetLabel || finding.targetId}</strong>
        <span className="novel-meta">{finding.targetType}</span>
      </div>

      <section className="novel-continuity-evidence" aria-label="证据">
        <h4>证据（{finding.evidence.length}）</h4>
        {finding.evidence.length === 0 ? (
          <p className="novel-meta">暂无可展示的证据。</p>
        ) : (
          <ul>
            {finding.evidence.map((item) => (
              <li key={item.id}>
                <span className="novel-badge">{evidenceTypeLabel(item.refType)}</span>
                <span>{item.label || item.refId}</span>
                {item.excerpt ? <em>{item.excerpt}</em> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {finding.history.length > 0 && (
        <section className="novel-review-history" aria-label="状态历史">
          <h4>状态历史</h4>
          <ol>
            {finding.history.map((item) => (
              <li key={item.id}>
                <span>
                  {item.fromStatus
                    ? `${continuityStatusLabel(item.fromStatus)} → `
                    : ""}
                  {continuityStatusLabel(item.toStatus)}
                </span>
                <span className="novel-meta">
                  {stampText(item.changedAt)} · {item.reason}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      {finding.status === "fixed" ? (
        <div className="novel-continuity-terminal" role="status">
          <CheckCircle2 size={14} /> 已修复为终态；如再次检出，只刷新最近检出时间，状态不会自动回退。
        </div>
      ) : archived ? (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档，连续性 Finding 只读；恢复为进行中后才能处理。
        </div>
      ) : (
        <div className="novel-continuity-actions">
          <Field label="处理原因" htmlFor="continuity-reason" hint="必填，写入状态历史">
            <textarea
              id="continuity-reason"
              className="novel-input novel-continuity-reason"
              rows={2}
              value={reason}
              maxLength={500}
              placeholder="例如：确认是场景有意跨地点；或已补充实际回收位置。"
              onChange={(event) => setReason(event.target.value)}
            />
          </Field>
          {error ? (
            <p className="novel-review-error" role="alert">
              <AlertTriangle size={14} /> {error}
            </p>
          ) : null}
          <div className="novel-continuity-action-buttons">
            {continuityActions(finding.status).map((action) => (
              <button
                key={action.to}
                type="button"
                className={`novel-btn ${
                  action.to === "dismissed" ? "" : "novel-btn-primary"
                }`}
                disabled={busy}
                onClick={() => void act(action.to)}
              >
                {action.label}
              </button>
            ))}
          </div>
        </div>
      )}

      <p className="novel-meta">
        首次检出 {stampText(finding.firstSeenAt)} · 最近一次 {stampText(finding.lastSeenAt)}
        {finding.statusReason ? ` · ${finding.statusReason}` : ""}
      </p>
    </div>
  );
}

export function ContinuityPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [snapshot, setSnapshot] = useState<NovelContinuitySnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState<ContinuityScope>("book");
  const [scopeId, setScopeId] = useState("");
  const [selectedRules, setSelectedRules] = useState<string[]>([]);
  const [filter, setFilter] = useState<ContinuityFilter>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const rulesInitializedRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    rulesInitializedRef.current = false;
    Promise.all([
      novelContinuitySnapshot(projectId),
      novelChapterList(projectId),
      novelScenePlanningSnapshot(projectId),
    ])
      .then(([nextSnapshot, chapterResult, sceneResult]) => {
        if (cancelled || !mountedRef.current) return;
        setSnapshot(nextSnapshot);
        setChapters(chapterResult.chapters);
        setScenes(sceneResult.scenes);
        setScopeId((current) => {
          if (current && chapterResult.chapters.some((chapter) => chapter.id === current)) {
            return current;
          }
          return chapterResult.chapters[0]?.id ?? "";
        });
        setSelectedRules(nextSnapshot.rules.map((rule) => rule.id));
        rulesInitializedRef.current = true;
        setSelectedId(nextSnapshot.findings[0]?.id ?? null);
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current) setLoadError(errorText(error));
      })
      .finally(() => {
        if (!cancelled && mountedRef.current) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const filtered = useMemo(
    () => filterFindings(snapshot?.findings ?? [], filter),
    [snapshot, filter],
  );
  const selected = snapshot?.findings.find((finding) => finding.id === selectedId) ?? null;

  useEffect(() => {
    if (filtered.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (!filtered.some((finding) => finding.id === selectedId)) {
      setSelectedId(filtered[0].id);
    }
  }, [filtered, selectedId]);

  const scopeOptions: SelectOption<string>[] =
    scopeKind === "chapter"
      ? chapters.map((chapter) => ({ value: chapter.id, label: chapter.title }))
      : scopeKind === "scene"
        ? scenes.map((scene) => ({
            value: scene.id,
            label: `${scene.title} · ${
              chapters.find((chapter) => chapter.id === scene.chapterId)?.title ?? "未分章"
            }`,
          }))
        : [];

  async function reloadSnapshot(keepSelection: string | null = selectedId) {
    const next = await novelContinuitySnapshot(projectId);
    if (!mountedRef.current) return;
    setSnapshot(next);
    setSelectedId((current) =>
      next.findings.some((finding) => finding.id === (keepSelection ?? current))
        ? (keepSelection ?? current)
        : (next.findings[0]?.id ?? null),
    );
    if (!rulesInitializedRef.current) {
      setSelectedRules(next.rules.map((rule) => rule.id));
      rulesInitializedRef.current = true;
    }
  }

  async function runCheck() {
    if (!snapshot) return;
    if (selectedRules.length === 0) {
      setActionError("至少选择一条检查规则。");
      return;
    }
    if (scopeKind !== "book" && !scopeId) {
      setActionError(`请选择要检查的${CONTINUITY_SCOPE_LABELS[scopeKind]}。`);
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const result = await novelContinuityRun(
        projectId,
        scopeKind,
        scopeKind === "book" ? null : scopeId,
        selectedRules,
      );
      await reloadSnapshot(null);
      onNotice(
        "ok",
        `检查完成：新增 ${result.createdCount}，刷新 ${result.refreshedCount}，转待复核 ${result.staleCount}。`,
      );
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function updateFinding(status: ContinuityStatus, reason: string) {
    if (!selected) return;
    setBusy(true);
    setActionError(null);
    try {
      await novelContinuityFindingUpdate(projectId, selected.id, status, reason);
      await reloadSnapshot(selected.id);
      onNotice("ok", `已更新为「${CONTINUITY_STATUS_LABELS[status]}」。`);
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (loading) {
    return (
      <section className="novel-review-shell novel-continuity">
        <p className="novel-meta">正在加载连续性检查…</p>
      </section>
    );
  }

  if (loadError && !snapshot) {
    return (
      <section className="novel-review-shell novel-continuity">
        <LoadError message={loadError} onRetry={() => window.location.reload()} />
      </section>
    );
  }

  return (
    <section className="novel-review-shell novel-continuity" aria-label="连续性检查">
      <header className="novel-review-head">
        <div>
          <h2>连续性检查</h2>
          <p className="novel-meta">
            规则只生成带证据的问题，不修改正文、时间线、人物、设定或线索；结论始终由作者确认。
          </p>
        </div>
        <span className="novel-badge">
          <ShieldCheck size={12} /> 不自动改事实
        </span>
      </header>

      {archived && (
        <div className="novel-banner novel-banner-archived" role="status">
          项目已归档；可以查看历史 Finding，但不能运行检查或改变状态。
        </div>
      )}

      {loadError && snapshot && <p className="novel-review-error">{loadError}</p>}

      <div className="novel-continuity-run">
        <div className="novel-continuity-run-row">
          <Field label="检查范围" htmlFor="continuity-scope">
            <Select
              id="continuity-scope"
              ariaLabel="检查范围"
              value={scopeKind}
              options={SCOPE_OPTIONS}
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
                onChange={setScopeId}
              />
            </Field>
          )}
          <button
            type="button"
            className="novel-btn novel-btn-primary"
            disabled={archived || busy || selectedRules.length === 0}
            onClick={() => void runCheck()}
          >
            <Play size={13} /> {busy ? "检查中…" : "运行检查"}
          </button>
        </div>

        <div className="novel-continuity-rules" aria-label="检查规则">
          <span className="novel-meta">规则</span>
          {(snapshot?.rules ?? []).map((rule) => (
            <label key={rule.id} className="novel-continuity-rule">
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
              <span>{rule.title}</span>
              <span className="novel-badge">{continuitySourceLabel(rule.source)}</span>
            </label>
          ))}
        </div>

        {actionError && (
          <p className="novel-review-error" role="alert">
            <AlertTriangle size={14} /> {actionError}
          </p>
        )}

        <p className="novel-meta" role="status">
          最近运行：{snapshot?.summary.lastRunAt
            ? `${stampText(snapshot.summary.lastRunAt)} · ${snapshot.summary.lastRunScope}`
            : "尚未运行"}
        </p>
      </div>

      {snapshot && (
        <div className="novel-review-summary" aria-label="连续性摘要">
          <span>总计 {snapshot.summary.total}</span>
          <span>待处理 {snapshot.summary.newCount}</span>
          <span>已接受 {snapshot.summary.accepted}</span>
          <span>需复核 {snapshot.summary.stale}</span>
          <span className="is-high">高风险 {snapshot.summary.high}</span>
          <span>中 {snapshot.summary.medium}</span>
          <span>低 {snapshot.summary.low}</span>
        </div>
      )}

      <div className="novel-continuity-grid">
        <div className="novel-continuity-list">
          <div className="novel-review-filters" role="group" aria-label="Finding 筛选">
            {FILTERS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`novel-filter-chip${filter === item.id ? " is-active" : ""}`}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          {filtered.length === 0 ? (
            <EmptyState
              title={snapshot?.findings.length ? "当前筛选没有结果" : "还没有检查结果"}
              hint={
                snapshot?.findings.length
                  ? "切换筛选查看其他状态，或重新运行检查。"
                  : "选择范围与规则后运行检查；规则只生成带证据的建议。"
              }
            />
          ) : (
            <ul className="novel-continuity-rows">
              {filtered.map((finding) => (
                <li key={finding.id}>
                  <FindingRow
                    finding={finding}
                    selected={finding.id === selectedId}
                    onSelect={() => setSelectedId(finding.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="novel-continuity-detail-wrap">
          {selected ? (
            <Detail
              finding={selected}
              archived={archived}
              busy={busy}
              onAction={updateFinding}
            />
          ) : (
            <EmptyState title="未选择 Finding" hint="从左侧列表选择一条问题查看证据。" />
          )}
        </div>
      </div>
    </section>
  );
}
