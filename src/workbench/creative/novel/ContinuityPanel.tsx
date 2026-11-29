//! 小说 Phase 5「连续性检查」模块。
//!
//! 规则只产生带证据的 Finding，不修改正文、时间线、人物、世界观或线索。
//! 运行范围与规则由作者显式选择；接受/驳回/修复必须填写原因，已修复是终态。
//! AI 建议通过独立来源标签展示，本面板没有「让 AI 直接改事实」的入口。
//!
//! 视觉结构对应原型「故事连续性 · 检查详情」三栏：
//! 左栏结果总览 / 检查维度 / 问题列表，中栏证据对比与时间状态，右栏影响范围 /
//! 关联资料 / 处理记录。原型中没有数据源的板块（通过项计数、潜在影响条目、
//! 处理人、修复建议一键应用等）一律标注「暂未提供」，不编造证据或时间戳。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  History,
  Link2,
  MapPin,
  Play,
  ScrollText,
  ShieldCheck,
  Users,
} from "lucide-react";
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
  type ContinuitySeverity,
  type ContinuityStatus,
  type NovelContinuityEvidence,
  type NovelContinuityFinding,
  type NovelContinuitySnapshot,
} from "./continuity";
import { Field, LoadError, errorText } from "./shared";
import "./continuityDetail.css";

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

function statusClass(status: ContinuityStatus): string {
  return CONTINUITY_STATUS_TONES[status] ?? "";
}

/** 章节 / 场景引用：优先 Finding 自身定位，其次证据里的章节、场景条目。 */
function refsOf(finding: NovelContinuityFinding, refTypes: string[], ownTitle: string): string[] {
  const own = ownTitle ? [ownTitle] : [];
  const fromEvidence = finding.evidence
    .filter((item) => refTypes.includes(item.refType))
    .map((item) => item.label || item.refId)
    .filter(Boolean);
  return Array.from(new Set([...own, ...fromEvidence]));
}

function EvidenceIcon({ item }: { item: NovelContinuityEvidence }) {
  if (item.refType === "chapter" || item.refType === "scene") return <MapPin size={15} />;
  if (item.refType === "thread" || item.refType === "thread_link") return <Link2 size={15} />;
  if (item.refType === "timeline_event" || item.refType === "timeline_relation") {
    return <History size={15} />;
  }
  return <Users size={15} />;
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

interface DetailProps {
  finding: NovelContinuityFinding;
  filtered: NovelContinuityFinding[];
  archived: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onBack: () => void;
  onAction: (status: ContinuityStatus, reason: string) => Promise<void>;
}

function Detail({ finding, filtered, archived, busy, onSelect, onBack, onAction }: DetailProps) {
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

  const index = filtered.findIndex((item) => item.id === finding.id);
  const prev = index > 0 ? filtered[index - 1] : null;
  const next = index >= 0 && index < filtered.length - 1 ? filtered[index + 1] : null;

  const chapterRefs = refsOf(finding, ["chapter"], finding.scopeChapterTitle);
  const sceneRefs = refsOf(finding, ["scene"], finding.scopeSceneTitle);
  const timelineEvidence = finding.evidence.filter(
    (item) => item.refType === "timeline_event" || item.refType === "timeline_relation",
  );
  const referenceEvidence = finding.evidence.filter(
    (item) => item.refType !== "chapter" && item.refType !== "scene",
  );

  return (
    <>
      {/* 中栏：详情 */}
      <main className="novel-cnt-main">
        <div className="novel-cnt-toolbar">
          <button
            type="button"
            className="novel-btn novel-btn-ghost"
            onClick={onBack}
            aria-label="返回问题列表"
          >
            <ArrowLeft size={13} /> 返回列表
          </button>
          <span className="novel-cnt-index" role="status">
            问题 {index + 1} / {filtered.length}
          </span>
          <div className="novel-cnt-nav">
            <button
              type="button"
              className="novel-btn novel-btn-ghost novel-btn-icon"
              disabled={!prev}
              aria-label="上一条问题"
              onClick={() => prev && onSelect(prev.id)}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              className="novel-btn novel-btn-ghost novel-btn-icon"
              disabled={!next}
              aria-label="下一条问题"
              onClick={() => next && onSelect(next.id)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
          <span className="novel-cnt-pills">
            <span className={`novel-badge ${SEVERITY_TONE[finding.severity]}`}>
              {continuitySeverityLabel(finding.severity)}风险
            </span>
            <span className="novel-badge is-accent">
              {continuitySourceLabel(finding.source)}
            </span>
          </span>
        </div>

        <div className="novel-cnt-title-row">
          {finding.severity === "high" ? (
            <AlertTriangle className="novel-cnt-title-icon" size={18} />
          ) : null}
          <div className="novel-cnt-title-body">
            <h3>{finding.title}</h3>
            <div className="novel-review-issue-meta">
              <span>规则：{finding.ruleTitle} v{finding.ruleVersion}</span>
              <span>置信度 {confidenceText(finding.confidence)}</span>
              <span>{locationLabel(finding)}</span>
            </div>
          </div>
        </div>

        <p className="novel-cnt-explanation">{finding.explanation}</p>

        <div className="novel-continuity-target">
          <span>目标</span>
          <strong>{finding.targetLabel || finding.targetId}</strong>
          <span className="novel-meta">{finding.targetType}</span>
        </div>

        <section className="novel-cnt-section" aria-label="证据">
          <header className="novel-cnt-section-head">
            <h4>证据对比</h4>
            <span className="novel-meta">证据（{finding.evidence.length}）</span>
          </header>
          {finding.evidence.length === 0 ? (
            <p className="novel-meta">暂无可展示的证据。</p>
          ) : (
            <div className="novel-cnt-evidence-grid">
              {finding.evidence.map((item) => (
                <article className="novel-cnt-evidence-card" key={item.id}>
                  <header>
                    <span className="novel-badge">{evidenceTypeLabel(item.refType)}</span>
                    <span className="novel-cnt-evidence-label">
                      {item.label || item.refId}
                    </span>
                  </header>
                  {item.excerpt ? (
                    <p>{item.excerpt}</p>
                  ) : (
                    <p className="novel-meta">暂无可展示片段。</p>
                  )}
                </article>
              ))}
            </div>
          )}
        </section>

        <section className="novel-cnt-section" aria-label="时间与状态分析">
          <header className="novel-cnt-section-head">
            <h4>时间与状态分析</h4>
          </header>
          {timelineEvidence.length === 0 ? (
            <p className="novel-meta">暂未提供时间线状态节点。</p>
          ) : (
            <ul className="novel-cnt-timeline-list">
              {timelineEvidence.map((item) => (
                <li className="novel-cnt-timeline-item" key={item.id}>
                  <span className="novel-cnt-evidence-label">
                    {item.label || item.refId}
                  </span>
                  {item.excerpt ? <p>{item.excerpt}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="novel-cnt-reason-grid">
          <section className="novel-cnt-section" aria-label="可能原因">
            <header className="novel-cnt-section-head">
              <h4>可能原因</h4>
            </header>
            <p className="novel-meta">暂未提供独立的原因分析；问题描述见上方说明。</p>
          </section>
          <section className="novel-cnt-section" aria-label="修复建议">
            <header className="novel-cnt-section-head">
              <h4>修复建议</h4>
            </header>
            <p className="novel-meta">
              暂未提供一键修复建议；请在右侧「处理与记录」中确认接受或驳回。
            </p>
          </section>
        </div>
      </main>

      {/* 右栏：影响范围 / 关联资料 / 处理记录 */}
      <aside className="novel-cnt-rail">
        <section className="novel-cnt-card" aria-label="影响范围分析">
          <header className="novel-cnt-section-head">
            <h3>影响范围分析</h3>
          </header>
          <div className="novel-cnt-info-list">
            <div className="novel-cnt-info-row">
              <MapPin className="novel-cnt-info-icon" />
              <span className="novel-cnt-info-label">关联章节</span>
              <span className="novel-cnt-info-value">
                {chapterRefs.length ? chapterRefs.join("、") : "暂未提供"}
              </span>
            </div>
            <div className="novel-cnt-info-row">
              <Users className="novel-cnt-info-icon" />
              <span className="novel-cnt-info-label">关联场景</span>
              <span className="novel-cnt-info-value">
                {sceneRefs.length ? sceneRefs.join("、") : "暂未提供"}
              </span>
            </div>
            <div className="novel-cnt-info-row">
              <AlertTriangle className="novel-cnt-info-icon" />
              <span className="novel-cnt-info-label">潜在影响</span>
              <span className="novel-cnt-info-value">暂未提供</span>
            </div>
          </div>
        </section>

        <section className="novel-cnt-card" aria-label="关联设定与资料">
          <header className="novel-cnt-section-head">
            <h3>关联设定与资料</h3>
          </header>
          {referenceEvidence.length === 0 ? (
            <p className="novel-meta">暂未关联其他设定或资料。</p>
          ) : (
            <ul className="novel-cnt-info-list">
              {referenceEvidence.map((item) => (
                <li className="novel-cnt-info-row" key={item.id}>
                  <EvidenceIcon item={item} />
                  <span className="novel-cnt-info-label">
                    {evidenceTypeLabel(item.refType)}
                  </span>
                  <span className="novel-cnt-info-value">
                    {item.label || item.refId}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="novel-cnt-card novel-cnt-record" aria-label="处理与记录">
          <header className="novel-cnt-section-head">
            <h3>处理与记录</h3>
          </header>
          <div className="novel-cnt-info-list">
            <div className="novel-cnt-info-row">
              <span className="novel-cnt-info-label">问题状态</span>
              <span className={`novel-badge ${statusClass(finding.status)}`}>
                {continuityStatusLabel(finding.status)}
              </span>
            </div>
            <div className="novel-cnt-info-row">
              <span className="novel-cnt-info-label">处理人</span>
              <span className="novel-cnt-info-value">暂未提供</span>
            </div>
            <div className="novel-cnt-info-row">
              <span className="novel-cnt-info-label">处理备注</span>
              <span className="novel-cnt-info-value">
                {finding.statusReason || "暂未提供"}
              </span>
            </div>
          </div>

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
                      action.to === "dismissed" ? "novel-btn-ghost" : "novel-btn-primary"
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
          </p>
        </section>
      </aside>
    </>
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
  /** 首屏/重试请求代次：只接受最新一次结果。 */
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current += 1;
    };
  }, []);

  /**
   * 首屏与错误重试共用完整加载（快照 + 章节 + 场景）。
   *
   * 重试只重新拉取数据，不整窗 `window.location.reload()`：项目切换、其他模块
   * 状态与当前筛选 / 规则选择都留在原处；规则选择只在首次成功时初始化。
   */
  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [nextSnapshot, chapterResult, sceneResult] = await Promise.all([
        novelContinuitySnapshot(projectId),
        novelChapterList(projectId),
        novelScenePlanningSnapshot(projectId),
      ]);
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setSnapshot(nextSnapshot);
      setChapters(chapterResult.chapters);
      setScenes(sceneResult.scenes);
      setScopeId((current) => {
        if (current && chapterResult.chapters.some((chapter) => chapter.id === current)) {
          return current;
        }
        return chapterResult.chapters[0]?.id ?? "";
      });
      setSelectedId((current) =>
        current && nextSnapshot.findings.some((finding) => finding.id === current)
          ? current
          : (nextSnapshot.findings[0]?.id ?? null),
      );
      if (!rulesInitializedRef.current) {
        setSelectedRules(nextSnapshot.rules.map((rule) => rule.id));
        rulesInitializedRef.current = true;
      }
    } catch (error) {
      if (!mountedRef.current || seq !== loadSeqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === loadSeqRef.current) setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    // 项目变化：先丢弃旧项目快照，避免失败时把旧数据留在新项目页。
    setSnapshot(null);
    setChapters([]);
    setScenes([]);
    setSelectedId(null);
    setScopeId("");
    rulesInitializedRef.current = false;
    void loadAll();
  }, [loadAll]);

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
      <section className="novel-review-shell novel-continuity novel-cnt-root">
        <p className="novel-meta">正在加载连续性检查…</p>
      </section>
    );
  }

  if (loadError && !snapshot) {
    return (
      <section className="novel-review-shell novel-continuity novel-cnt-root">
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      </section>
    );
  }

  return (
    <section className="novel-review-shell novel-continuity novel-cnt-root" aria-label="连续性检查">
      <header className="novel-review-head novel-cnt-head">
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

      <div className="novel-continuity-run novel-cnt-run">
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
        <div className="novel-cnt-grid">
          <aside className="novel-cnt-left" aria-label="结果总览与问题列表">
            <section className="novel-cnt-card" aria-label="检查结果总览">
              <header className="novel-cnt-section-head">
                <h3>检查结果总览</h3>
              </header>
              <p className="novel-meta">
                上次检查：{snapshot.summary.lastRunAt ? stampText(snapshot.summary.lastRunAt) : "尚未运行"}
              </p>
              <div className="novel-cnt-tiles">
                <div className="novel-cnt-tile is-high">
                  <strong>{snapshot.summary.high}</strong>
                  <span>严重问题</span>
                </div>
                <div className="novel-cnt-tile is-medium">
                  <strong>{snapshot.summary.medium}</strong>
                  <span>一般问题</span>
                </div>
                <div className="novel-cnt-tile is-low">
                  <strong>{snapshot.summary.low}</strong>
                  <span>建议优化</span>
                </div>
                <div className="novel-cnt-tile is-na">
                  <strong>—</strong>
                  <span>通过项（暂未提供）</span>
                </div>
              </div>
              <div className="novel-review-summary novel-cnt-summary-strip" aria-label="连续性摘要">
                <span>总计 {snapshot.summary.total}</span>
                <span>待处理 {snapshot.summary.newCount}</span>
                <span>已接受 {snapshot.summary.accepted}</span>
                <span>需复核 {snapshot.summary.stale}</span>
                <span className="is-high">高风险 {snapshot.summary.high}</span>
                <span>中 {snapshot.summary.medium}</span>
                <span>低 {snapshot.summary.low}</span>
              </div>
            </section>

            <section className="novel-cnt-card" aria-label="检查维度">
              <header className="novel-cnt-section-head">
                <h3>检查维度</h3>
              </header>
              {snapshot.rules.length === 0 ? (
                <p className="novel-meta">暂未加载检查规则。</p>
              ) : (
                <ul className="novel-cnt-rule-list">
                  {snapshot.rules.map((rule) => (
                    <li className="novel-cnt-rule-row" key={rule.id}>
                      <ScrollText className="novel-cnt-rule-icon" />
                      <div className="novel-cnt-rule-body">
                        <span className="novel-cnt-rule-title">{rule.title}</span>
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

            <section className="novel-cnt-card novel-cnt-list" aria-label="问题列表">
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
            </section>
          </aside>

          {selected ? (
            <Detail
              finding={selected}
              filtered={filtered}
              archived={archived}
              busy={busy}
              onSelect={setSelectedId}
              onBack={() => setSelectedId(null)}
              onAction={updateFinding}
            />
          ) : (
            <>
              <main className="novel-cnt-main">
                <EmptyState title="未选择 Finding" hint="从左侧列表选择一条问题查看证据。" />
              </main>
              <aside className="novel-cnt-rail">
                <section className="novel-cnt-card" aria-label="处理与记录">
                  <p className="novel-meta">选择问题后，在这里查看影响范围、关联资料与处理记录。</p>
                </section>
              </aside>
            </>
          )}
        </div>
      )}
    </section>
  );
}
