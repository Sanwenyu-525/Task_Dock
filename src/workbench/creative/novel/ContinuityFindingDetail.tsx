import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronLeft, ChevronRight, History, Link2, MapPin, Trash2, Users } from "lucide-react";
import { WorkspaceState } from "../../../components/ui";
import { CONTINUITY_STATUS_TONES, confidenceText, continuityActions, continuitySeverityLabel, continuitySourceLabel,
  continuityStatusLabel, evidenceTypeLabel, locationLabel, stampText,
  type ContinuitySeverity, type ContinuityStatus, type NovelContinuityEvidence, type NovelContinuityFinding } from "./continuity";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import { Field } from "./shared";
import type { CreativeModuleProps } from "../types";
import { ContinuityObjectLink, ContinuityObjectNavigation } from "./ContinuityObjectNavigation";
import { ContinuityReviewLink } from "./ContinuityReviewLink";

const SEVERITY_TONE: Record<ContinuitySeverity, string> = { high: "is-danger", medium: "is-warn", low: "is-muted" };
const DELETABLE_STATUSES: ContinuityStatus[] = ["dismissed", "fixed", "stale"];
function statusClass(status: ContinuityStatus): string { return CONTINUITY_STATUS_TONES[status] ?? ""; }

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

interface DetailProps {
  finding: NovelContinuityFinding;
  filtered: NovelContinuityFinding[];
  archived: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
  reason: string;
  onReasonChange: (value: string) => void;
  onDiscardReason: () => void;
  writeBlocked: boolean;
  onAction: (status: ContinuityStatus, reason: string) => Promise<void>;
  onDelete: (finding: NovelContinuityFinding) => void;
  chapters: NovelChapterSummary[];
  scenes: NovelScenePlan[];
  onOpenChapter?: (chapterId: string) => void;
  navigationUnavailable?: string;
  reveal: boolean;
  onRevealed: () => void;
  navigateTo?: CreativeModuleProps["navigateTo"];
  refreshKey: unknown;
  onReviewBusyChange?: (busy: boolean) => void;
}

export function ContinuityFindingDetail({ finding, filtered, archived, busy, onSelect, onAction, onDelete, reason, onReasonChange, onDiscardReason, writeBlocked, chapters, scenes, onOpenChapter, navigationUnavailable, reveal, onRevealed, navigateTo, refreshKey, onReviewBusyChange }: DetailProps) {
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (!reveal) return;
    const title = titleRef.current;
    const page = title?.closest(".wb-content") ?? title?.closest(".novel-review-shell");
    if (!title || !page) return;
    const body = title.closest<HTMLElement>(".novel-cnt-detail-body");
    if (body) body.scrollTop = 0;
    const header = title.closest(".novel-cnt-detail-panel")?.querySelector<HTMLElement>(".workspace-panel__head");
    if (!header) return;
    // 窄列纵向堆叠时，工作台的项目页也要滚到详情，侧栏与窗口保持原位。
    for (let scroller = header.parentElement; scroller && scroller !== page; scroller = scroller.parentElement) {
      if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(scroller).overflowY) || scroller.scrollHeight <= scroller.clientHeight) continue;
      scroller.scrollTop += header.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
    }
    title.focus({ preventScroll: true });
    onRevealed();
  }, [reveal, onRevealed]);
  useEffect(() => {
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
  function chapterFor(refType: string, refId: string | null) {
    const chapterId = refType === "scene"
      ? scenes.find(scene => scene.id === refId && scene.projectId === finding.projectId)?.chapterId
      : refType === "chapter" ? refId : null;
    return chapters.find(chapter => chapter.id === chapterId && chapter.projectId === finding.projectId);
  }
  const scopeRefs = finding.scopeValid === false ? [] : [chapterFor("chapter", finding.scopeChapterId), chapterFor("scene", finding.scopeSceneId)];
  const availableChapters = [chapterFor(finding.targetType, finding.targetId), ...scopeRefs,
    ...finding.evidence.map(item => chapterFor(item.refType, item.refId))].filter((chapter): chapter is NovelChapterSummary => Boolean(chapter));
  const linkedChapters = [...new Map(availableChapters.map(chapter => [chapter.id, chapter])).values()];
  const openButton = (chapter: NovelChapterSummary) => onOpenChapter ? (
    <button type="button" className="novel-btn" disabled={busy || writeBlocked} onClick={() => onOpenChapter(chapter.id)}>
      打开正文：{chapter.title}
    </button>
  ) : <span>{chapter.title}</span>;

  const worldviewIds = useMemo(() => [...new Set([
    ...(finding.targetType === "worldview" ? [finding.targetId] : []),
    ...finding.evidence.filter(item => item.refType === "worldview").map(item => item.refId),
  ])], [finding.targetType, finding.targetId, finding.evidence]);

  return (
    <ContinuityObjectNavigation projectId={finding.projectId} findingId={finding.id} scenes={scenes} worldviewIds={worldviewIds}
      sceneUnavailable={Boolean(navigationUnavailable)} refreshKey={refreshKey} blocked={busy || writeBlocked} onNavigate={navigateTo}>
    <section className="novel-cnt-detail" aria-label="连续性问题详情">
      <div className="novel-cnt-toolbar">
        <span className="novel-cnt-index" role="status">
          {index < 0 ? "草稿记录" : `问题 ${index + 1} / ${filtered.length}`}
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
          <h3 ref={titleRef} tabIndex={-1}>{finding.title}</h3>
          <div className="novel-review-issue-meta">
            <span>规则：{finding.ruleTitle} v{finding.ruleVersion}</span>
            <span>置信度 {confidenceText(finding.confidence)}</span>
            <span>{locationLabel(finding)}</span>
          </div>
        </div>
      </div>

      <p className="novel-cnt-explanation">{finding.explanation}</p>

      <section className="novel-continuity-target" aria-label="发现目标">
        <span>目标</span>
        <strong>{finding.targetLabel || finding.targetId}</strong>
        <span className="novel-meta">{finding.targetType}</span>
        <ContinuityObjectLink refType={finding.targetType} refId={finding.targetId} />
      </section>

      <section className="novel-cnt-section" aria-label="关联正文">
        <h4>关联正文</h4>
        {linkedChapters.length ? (
          <>
            {linkedChapters.map(chapter => <div key={chapter.id}>{openButton(chapter)}</div>)}
            <p className="novel-meta">按当前有效章节打开正文；检查时保存的摘录仅供对照，不作为当前段落锚点。</p>
            {!onOpenChapter && <p className="novel-meta">{navigationUnavailable || "当前入口不支持对象定位，请从正文模块选择上述章节。"}</p>}
          </>
        ) : <p className="novel-meta">未找到可用的关联章节，无法打开对应正文。</p>}
      </section>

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
            {finding.evidence.map((item) => {
              const chapter = chapterFor(item.refType, item.refId);
              return (
              <article className="novel-cnt-evidence-card" key={item.id} aria-label={`证据 ${item.label || item.refId}`}>
                <header>
                  <span className="novel-badge">{evidenceTypeLabel(item.refType)}</span>
                  <span className="novel-cnt-evidence-label">{item.label || item.refId}</span>
                </header>
                {item.excerpt ? (
                  <p>{item.excerpt}</p>
                ) : (
                  <p className="novel-meta">暂无可展示片段。</p>
                )}
                {chapter ? openButton(chapter) :
                  ["chapter", "scene"].includes(item.refType) && <p className="novel-meta">引用已失效或所属章节不可用。</p>}
                <ContinuityObjectLink refType={item.refType} refId={item.refId} />
              </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="novel-cnt-section" aria-label="时间与状态分析">
        <header className="novel-cnt-section-head">
          <h4>时间与状态分析</h4>
        </header>
        {timelineEvidence.length === 0 ? (
          <WorkspaceState
            kind="no-data"
            density="inline"
            title="暂未提供时间线状态节点"
            hint="仅在存在时间事件或时间关系证据时列出。"
          />
        ) : (
          <ul className="novel-cnt-timeline-list">
            {timelineEvidence.map((item) => (
              <li className="novel-cnt-timeline-item" key={item.id}>
                <span className="novel-cnt-evidence-label">{item.label || item.refId}</span>
                {item.excerpt ? <p>{item.excerpt}</p> : null}
                <ContinuityObjectLink refType={item.refType} refId={item.refId} />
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
              <span className="novel-cnt-info-value">
                {item.label || item.refId}
                <ContinuityObjectLink refType={item.refType} refId={item.refId} />
              </span>
            </div>
          ))}
        </div>
      </section>

      <ContinuityReviewLink finding={finding} chapters={chapters} archived={archived} busy={busy}
        blocked={writeBlocked || Boolean(reason.trim())} navigateTo={navigateTo} onBusyChange={onReviewBusyChange} />

      <section className="novel-cnt-section" aria-label="修复建议">
        <header className="novel-cnt-section-head">
          <h4>可能原因与修复建议</h4>
        </header>
        <WorkspaceState
          kind="unavailable"
          density="inline"
          title="独立原因分析与一键修复暂未接入"
          hint="请在「处理与记录」中确认接受、驳回或标记已修复。"
        />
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

        {finding.status === "fixed" && !reason ? (
          <div className="novel-continuity-terminal" role="status">
            <CheckCircle2 size={14} /> 已修复为终态；如再次检出，只刷新最近检出时间，状态不会自动回退。
          </div>
        ) : archived && !reason ? (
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
                disabled={busy}
                readOnly={archived}
                onChange={(event) => { setError(null); onReasonChange(event.target.value); }}
              />
            </Field>
            {error ? (
              <p className="novel-review-error" role="alert">
                <AlertTriangle size={14} /> {error}
              </p>
            ) : null}
            {reason && <button type="button" className="novel-btn novel-btn-ghost" disabled={busy} onClick={() => { setError(null); onDiscardReason(); }}>放弃原因草稿</button>}
            <div className="novel-continuity-action-buttons">
              {continuityActions(finding.status).map((action) => (
                <button
                  key={action.to}
                  type="button"
                  className={`novel-btn ${
                    action.to === "dismissed" ? "novel-btn-ghost" : "novel-btn-primary"
                  }`}
                  disabled={busy || archived || writeBlocked}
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
              disabled={busy || writeBlocked}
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
    </section>
    </ContinuityObjectNavigation>
  );
}
