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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  History,
  Link2,
  MapPin,
  Play,
  ScrollText,
  ShieldCheck,
  Trash2,
  Users,
} from "lucide-react";
import {
  ConfirmDialog,
  DataCard,
  EmptyState,
  Select,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import {
  novelChapterList,
  novelContinuityFindingDelete,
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

const SEVERITY_ORDER: Record<ContinuitySeverity, number> = {
  high: 0,
  medium: 1,
  low: 2,
};

/** 结果分组顺序：待处理 → 需复核 → 已接受 → 已驳回 → 已修复。 */
const STATUS_GROUP_ORDER: ContinuityStatus[] = ["new", "stale", "accepted", "dismissed", "fixed"];

/** 可删除的状态；new/accepted 仍在处理中，后端也会拒绝。 */
const DELETABLE_STATUSES: ContinuityStatus[] = ["dismissed", "fixed", "stale"];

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

interface DetailProps {
  finding: NovelContinuityFinding;
  filtered: NovelContinuityFinding[];
  archived: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  onAction: (status: ContinuityStatus, reason: string) => Promise<void>;
  onDelete: (finding: NovelContinuityFinding) => void;
}

function Detail({ finding, filtered, archived, busy, onSelect, onAction, onDelete }: DetailProps) {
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
  const canDelete = DELETABLE_STATUSES.includes(finding.status);

  return (
    <div className="novel-cnt-detail">
      <div className="novel-cnt-toolbar">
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
          <span className="novel-badge is-accent">{continuitySourceLabel(finding.source)}</span>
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
          <WorkspaceState
            kind="no-data"
            density="inline"
            title="暂无可展示的证据"
            hint="按定位章节 / 场景人工核对后再处理。"
          />
        ) : (
          <div className="novel-cnt-evidence-grid">
            {finding.evidence.map((item) => (
              <article className="novel-cnt-evidence-card" key={item.id}>
                <header>
                  <span className="novel-badge">{evidenceTypeLabel(item.refType)}</span>
                  <span className="novel-cnt-evidence-label">{item.label || item.refId}</span>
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
                <span className="novel-cnt-evidence-label">{item.label || item.refId}</span>
                {item.excerpt ? <p>{item.excerpt}</p> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="novel-cnt-section" aria-label="影响范围与关联资料">
        <header className="novel-cnt-section-head">
          <h4>影响范围与关联资料</h4>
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
          {referenceEvidence.map((item) => (
            <div className="novel-cnt-info-row" key={item.id}>
              <EvidenceIcon item={item} />
              <span className="novel-cnt-info-label">{evidenceTypeLabel(item.refType)}</span>
              <span className="novel-cnt-info-value">{item.label || item.refId}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="novel-cnt-section" aria-label="修复建议">
        <header className="novel-cnt-section-head">
          <h4>可能原因与修复建议</h4>
        </header>
        <p className="novel-meta">
          暂未提供独立的原因分析与一键修复建议；请在「处理与记录」中确认接受、驳回或标记已修复。
        </p>
      </section>

      <section className="novel-cnt-section novel-cnt-record" aria-label="处理与记录">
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

        {canDelete && !archived && (
          <div className="novel-cnt-delete-row">
            <button
              type="button"
              className="novel-btn novel-btn-danger"
              disabled={busy}
              onClick={() => onDelete(finding)}
            >
              <Trash2 size={12} /> 删除这条已处理问题
            </button>
            <span className="novel-meta">
              仅已驳回 / 已修复 / 需复核的 Finding 可删除；证据与状态历史会一起移除。
            </span>
          </div>
        )}

        <p className="novel-meta">
          首次检出 {stampText(finding.firstSeenAt)} · 最近一次 {stampText(finding.lastSeenAt)}
        </p>
      </section>
    </div>
  );
}

export function ContinuityPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [snapshot, setSnapshot] = useState<NovelContinuitySnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [auxError, setAuxError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [scopeKind, setScopeKind] = useState<ContinuityScope>("book");
  const [scopeId, setScopeId] = useState("");
  const [selectedRules, setSelectedRules] = useState<string[]>([]);
  const [filter, setFilter] = useState<ContinuityFilter>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelContinuityFinding | null>(null);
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
   * 首屏与错误重试共用完整加载：核心快照决定整页三态；章节 / 场景只是范围
   * 选择器的辅助数据，用 allSettled 单独降级，任一失败不拖垮 Finding 与证据。
   * 重试不整窗 reload，筛选与规则选择都留在原处；规则选择只在首次成功时初始化。
   */
  const loadAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    setAuxError(null);
    const [core, aux] = await Promise.all([
      novelContinuitySnapshot(projectId).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      Promise.allSettled([novelChapterList(projectId), novelScenePlanningSnapshot(projectId)]),
    ]);
    if (!mountedRef.current || seq !== loadSeqRef.current) return;

    if (core.ok) {
      const nextSnapshot = core.value;
      setSnapshot(nextSnapshot);
      setSelectedId((current) =>
        current && nextSnapshot.findings.some((finding) => finding.id === current)
          ? current
          : (nextSnapshot.findings[0]?.id ?? null),
      );
      if (!rulesInitializedRef.current) {
        setSelectedRules(nextSnapshot.rules.map((rule) => rule.id));
        rulesInitializedRef.current = true;
      }
    } else {
      setLoadError(errorText(core.error));
    }

    const [chapterResult, sceneResult] = aux;
    const failed: string[] = [];
    const failureNotes: string[] = [];
    if (chapterResult.status === "fulfilled") {
      const chapterList = chapterResult.value.chapters;
      setChapters(chapterList);
      setScopeId((current) =>
        current && chapterList.some((chapter) => chapter.id === current)
          ? current
          : (chapterList[0]?.id ?? ""),
      );
    } else {
      failed.push("章节");
      failureNotes.push(errorText(chapterResult.reason));
    }
    if (sceneResult.status === "fulfilled") setScenes(sceneResult.value.scenes);
    else {
      failed.push("场景");
      failureNotes.push(errorText(sceneResult.reason));
    }
    setAuxError(
      failed.length
        ? `${failed.join("、")}列表读取失败：${failureNotes.join("；")}。范围选择已降级；Finding 与证据不受影响。`
        : null,
    );
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    // 项目变化：先丢弃旧项目快照，避免失败时把旧数据留在新项目页。
    loadSeqRef.current += 1;
    setSnapshot(null);
    setChapters([]);
    setScenes([]);
    setSelectedId(null);
    setScopeId("");
    setFilter("open");
    rulesInitializedRef.current = false;
    void loadAll();
  }, [loadAll]);

  const filtered = useMemo(
    () => filterFindings(snapshot?.findings ?? [], filter),
    [snapshot, filter],
  );
  const selected = snapshot?.findings.find((finding) => finding.id === selectedId) ?? null;
  const groups = useMemo(() => groupFindings(filtered), [filtered]);
  const hasRun = Boolean(snapshot?.summary.lastRunAt) || (snapshot?.runs.length ?? 0) > 0;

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

  const scopeText =
    scopeKind === "book"
      ? CONTINUITY_SCOPE_LABELS.book
      : scopeOptions.find((option) => option.value === scopeId)?.label ??
        CONTINUITY_SCOPE_LABELS[scopeKind];

  async function reloadSnapshot(keepSelection: string | null = selectedId) {
    const seq = ++loadSeqRef.current;
    const next = await novelContinuitySnapshot(projectId);
    // 项目切换或更新的加载已开始时丢弃这次结果，避免旧项目 Finding 写回新页面。
    if (!mountedRef.current || seq !== loadSeqRef.current) return;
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
    setRunning(true);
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
      if (mountedRef.current) {
        setRunning(false);
        setBusy(false);
      }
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

  async function deleteFinding() {
    if (!deleteTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await novelContinuityFindingDelete(projectId, deleteTarget.id);
      setDeleteTarget(null);
      await reloadSnapshot(null);
      onNotice("ok", "已删除这条已处理问题及其证据与状态历史。");
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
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

      {loading && !snapshot ? (
        <WorkspaceState
          kind="loading"
          title="正在加载连续性检查…"
          hint="读取规则、Finding、证据与最近运行记录。"
        />
      ) : loadError && !snapshot ? (
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      ) : snapshot ? (
        <>
          {/* 刷新失败：保留旧数据，明确说明展示的是上次结果。 */}
          {loadError && (
            <WorkspaceState
              kind="stale-error"
              title="连续性数据刷新失败，正在显示上次加载的结果"
              hint={loadError}
              action={
                <button type="button" className="novel-btn" onClick={() => void loadAll()}>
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
                    kind="stale-error"
                    density="inline"
                    title="检查规则未加载"
                    hint="规则元数据为空，暂时无法运行检查；请重试。"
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
                  kind="stale-error"
                  density="inline"
                  title="范围选择器已降级"
                  hint={auxError}
                  action={
                    <button type="button" className="novel-btn" onClick={() => void loadAll()}>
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
                    disabled={archived || busy || selectedRules.length === 0}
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
                        onClick={() => setFilter(item.id)}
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
                      disabled={archived || busy || selectedRules.length === 0}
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
                  title="本次检查通过"
                  hint={`范围：${snapshot.summary.lastRunScope || scopeText}；${snapshot.rules.length} 条规则均未发现新问题。后续检查只刷新检出时间，不会改动正文。`}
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
                          onClick={() => setFilter("all")}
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
                            onSelect={() => setSelectedId(finding.id)}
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
                <Detail
                  finding={selected}
                  filtered={filtered}
                  archived={archived}
                  busy={busy}
                  onSelect={setSelectedId}
                  onAction={updateFinding}
                  onDelete={setDeleteTarget}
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
            ? `“${deleteTarget.title}”及其证据与状态历史会删除；正文、时间线、人物与设定不受影响。只有已驳回 / 已修复 / 需复核的问题可删除。`
            : undefined
        }
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteFinding()}
      />
    </section>
  );
}
