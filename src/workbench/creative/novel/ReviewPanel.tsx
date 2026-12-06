//! 小说 Phase 4「修订与审校」模块。
//!
//! 轮次决定检查范围与维度；问题记录「哪里、什么问题、证据、建议」。
//! 问题只在状态真变化时写历史并要求原因；绑定正文快照后，正文改动会让定位
//! 显示「失效」，但不会自动关闭问题——审校结论始终由作者确认。
//!
//! 布局：左侧审校轮次（WorkspaceSplit 侧栏），主区上下分层为问题清单与问题
//! 详情。核心数据（审校快照）失败给整页错误与重试；章节/场景/卷只是辅助
//! 选择器，读取失败时局部降级，不拖垮轮次与问题。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CircleAlert,
  Info,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  PageHeader,
  SearchField,
  Select,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import { novelManuscriptRevisionList } from "./ipc";
import { useReviewData } from "./useReviewData";
import { useReviewActions, type ReviewDeletionConfirmation } from "./useReviewActions";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import type {
  IssueFieldErrors,
  NovelManuscriptRevision,
  NovelReviewIssue,
  NovelReviewIssueDraft,
  NovelReviewRound,
  NovelReviewRoundDraft,
  ReviewIssueSeverity,
  ReviewIssueSource,
  ReviewIssueStatus,
  ReviewIssueType,
  ReviewRoundScope,
  ReviewRoundStatus,
  RoundFieldErrors,
} from "./revisionsReview";
import {
  REVIEW_ISSUE_SEVERITIES,
  REVIEW_ISSUE_SEVERITY_LABELS,
  REVIEW_ISSUE_SOURCES,
  REVIEW_ISSUE_SOURCE_LABELS,
  REVIEW_ISSUE_STATUS_LABELS,
  REVIEW_ISSUE_TYPES,
  REVIEW_ISSUE_TYPE_LABELS,
  REVIEW_ROUND_SCOPES,
  REVIEW_ROUND_SCOPE_LABELS,
  REVIEW_ROUND_STATUSES,
  REVIEW_ROUND_STATUS_LABELS,
  canCreateIssue,
  emptyIssueDraft,
  emptyRoundDraft,
  issueDraftFrom,
  issueIsOpen,
  issueLocationLabel,
  issueStatusTransitions,
  reviewRiskNotes,
  roundDraftFrom,
  roundScopeText,
  roundStatusTransitions,
} from "./revisionsReview";
import { ArchivedBanner, Field, FormSection, LoadError, TagEditor } from "./shared";
import "./reviewPanel.css";

const ROUND_STATUS_OPTIONS: SelectOption<ReviewRoundStatus>[] = REVIEW_ROUND_STATUSES.map(
  (status) => ({ value: status, label: REVIEW_ROUND_STATUS_LABELS[status] }),
);
const ROUND_SCOPE_OPTIONS: SelectOption<ReviewRoundScope>[] = REVIEW_ROUND_SCOPES.map(
  (scope) => ({ value: scope, label: REVIEW_ROUND_SCOPE_LABELS[scope] }),
);
const ISSUE_TYPE_OPTIONS: SelectOption<ReviewIssueType>[] = REVIEW_ISSUE_TYPES.map((type) => ({
  value: type,
  label: REVIEW_ISSUE_TYPE_LABELS[type],
}));
const ISSUE_SEVERITY_OPTIONS: SelectOption<ReviewIssueSeverity>[] = REVIEW_ISSUE_SEVERITIES.map(
  (severity) => ({ value: severity, label: REVIEW_ISSUE_SEVERITY_LABELS[severity] }),
);
const ISSUE_SOURCE_OPTIONS: SelectOption<ReviewIssueSource>[] = REVIEW_ISSUE_SOURCES.map(
  (source) => ({ value: source, label: REVIEW_ISSUE_SOURCE_LABELS[source] }),
);

type IssueFilter = "all" | "open" | "fixed";

/** 严重度排序权重：严重 → 高 → 中 → 低；同一状态内先看风险再看更新时间。 */
const SEVERITY_RANK: Record<ReviewIssueSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

/** 状态徽标色调：open 需要处理、fixed 成功、误报/不修改降级为 muted。 */
const STATUS_TONE: Record<ReviewIssueStatus, string> = {
  open: "is-warn",
  accepted: "is-accent",
  in_progress: "is-accent",
  fixed: "is-ok",
  wont_fix: "is-muted",
  false_positive: "is-muted",
};

const REVIEW_OPERATION_KINDS = [
  "novel.review_round",
  "novel.review_issue",
  "novel.manuscript_revision",
  "novel.chapter",
  "novel.volume",
  "novel.scene",
] as const;

/** 稳定的空轮次数组：首屏 snapshot 未到时不能每次渲染都新建引用。 */
const EMPTY_ROUNDS: NovelReviewRound[] = [];

function stamp(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

function roundStatusClass(status: ReviewRoundStatus): string {
  return status === "active" ? "is-active" : status === "completed" ? "is-done" : "";
}

/** 严重度图标：与文字、边框色共同表达，不只靠颜色区分。 */
function SeverityIcon({ severity, size = 12 }: { severity: ReviewIssueSeverity; size?: number }) {
  const props = { size, "aria-hidden": true } as const;
  switch (severity) {
    case "critical":
      return <ShieldAlert {...props} />;
    case "high":
      return <AlertTriangle {...props} />;
    case "medium":
      return <CircleAlert {...props} />;
    default:
      return <Info {...props} />;
  }
}

export function ReviewPanel({ projectId, archived, onNotice, navigationRequest, onNavigationConsumed }: CreativeModuleProps) {
  const data = useReviewData(projectId);
  const { snapshot, chapters, scenes, volumes, loading, loadError, auxError, load } = data;
  const [roundBase, setRoundBase] = useState<NovelReviewRound | null>(null);
  const [issueBase, setIssueBase] = useState<NovelReviewIssue | null>(null);
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [roundDraft, setRoundDraft] = useState<NovelReviewRoundDraft>(() => emptyRoundDraft());
  const [roundEditing, setRoundEditing] = useState(false);
  const [roundErrors, setRoundErrors] = useState<RoundFieldErrors>({});
  const [roundDeleteTarget, setRoundDeleteTarget] = useState<ReviewDeletionConfirmation | null>(null);

  const [issueFilter, setIssueFilter] = useState<IssueFilter>("open");
  const [keyword, setKeyword] = useState("");
  const [severityFilter, setSeverityFilter] = useState<ReviewIssueSeverity | "">("");
  const [sourceFilter, setSourceFilter] = useState<ReviewIssueSource | "">("");
  const [chapterFilter, setChapterFilter] = useState("");
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [issueDraft, setIssueDraft] = useState<NovelReviewIssueDraft>(() => emptyIssueDraft(""));
  const [issueEditing, setIssueEditing] = useState(false);
  const [issueErrors, setIssueErrors] = useState<IssueFieldErrors>({});
  const [issueDeleteTarget, setIssueDeleteTarget] = useState<ReviewDeletionConfirmation | null>(null);
  const [issueRevisions, setIssueRevisions] = useState<NovelManuscriptRevision[]>([]);
  const [revisionListError, setRevisionListError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  const revSeqRef = useRef(0);
  const consumedNavigationRef = useRef<string | null>(null);
  useEffect(() => {
    revSeqRef.current += 1;
    setSelectedRoundId(null); setSelectedIssueId(null);
    setRoundEditing(false); setIssueEditing(false);
    setRoundBase(null); setIssueBase(null);
    setRoundDraft(emptyRoundDraft()); setIssueDraft(emptyIssueDraft(""));
    setRoundDeleteTarget(null); setIssueDeleteTarget(null);
    setRoundErrors({}); setIssueErrors({}); setIssueRevisions([]); setRevisionListError(false);
    setIssueFilter("open"); setKeyword(""); setSeverityFilter(""); setSourceFilter(""); setChapterFilter("");
  }, [projectId, data.epoch]);

  const rounds = snapshot?.rounds ?? EMPTY_ROUNDS;
  const selectedRound = rounds.find((round) => round.id === selectedRoundId) ?? null;

  useEffect(() => {
    if (roundEditing) return;
    if (selectedRoundId && !selectedRound) return;
    if (selectedRound) {
      setRoundDraft(roundDraftFrom(selectedRound));
      return;
    }
    const first = rounds[0] ?? null;
    if (first) {
      setSelectedRoundId(first.id);
      setRoundDraft(roundDraftFrom(first));
      return;
    }
    setRoundDraft(emptyRoundDraft());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRoundId, rounds, roundEditing]);

  const roundIssues = useMemo(
    () =>
      (snapshot?.issues ?? [])
        .filter((issue) => issue.roundId === selectedRoundId)
        .sort((a, b) => {
          const openDelta = Number(issueIsOpen(b)) - Number(issueIsOpen(a));
          if (openDelta !== 0) return openDelta;
          const severityDelta = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
          if (severityDelta !== 0) return severityDelta;
          return b.updatedAt.localeCompare(a.updatedAt);
        }),
    [snapshot?.issues, selectedRoundId],
  );

  const chapterFilterOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const issue of roundIssues) {
      if (issue.chapterId && !seen.has(issue.chapterId)) {
        seen.set(issue.chapterId, issue.chapterTitle || "未绑定章节");
      }
    }
    return [...seen].map(([value, label]) => ({ value, label }));
  }, [roundIssues]);

  const visibleIssues = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return roundIssues.filter((issue) => {
      if (issueFilter === "open") {
        if (!issueIsOpen(issue)) return false;
      } else if (issueFilter === "fixed") {
        if (issue.status !== "fixed") return false;
      }
      if (severityFilter && issue.severity !== severityFilter) return false;
      if (sourceFilter && issue.source !== sourceFilter) return false;
      if (chapterFilter && issue.chapterId !== chapterFilter) return false;
      if (kw) {
        const haystack = [issue.title, issue.description, issue.evidence, issue.suggestedAction]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(kw)) return false;
      }
      return true;
    });
  }, [roundIssues, issueFilter, severityFilter, sourceFilter, chapterFilter, keyword]);

  const clearIssueFilters = useCallback(() => {
    setIssueFilter("all");
    setSeverityFilter("");
    setSourceFilter("");
    setChapterFilter("");
    setKeyword("");
  }, []);

  const selectedIssue = snapshot?.issues.find((issue) => issue.id === selectedIssueId) ?? null;
  const issueHistory = useMemo(
    () =>
      (snapshot?.history ?? [])
        .filter((entry) => entry.issueId === selectedIssueId)
        .sort((a, b) => a.changedAt.localeCompare(b.changedAt)),
    [snapshot?.history, selectedIssueId],
  );

  useEffect(() => {
    if (issueEditing) return;
    if (selectedIssueId && !visibleIssues.some((issue) => issue.id === selectedIssueId)) {
      setSelectedIssueId(visibleIssues[0]?.id ?? null);
      return;
    }
    if (!selectedIssueId && visibleIssues[0]) setSelectedIssueId(visibleIssues[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRoundId, visibleIssues, issueEditing]);

  useEffect(() => {
    if (!selectedIssue || issueEditing) return;
    setIssueDraft(issueDraftFrom(selectedIssue));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIssue, issueEditing]);

  const chapterOptions = useMemo(
    () => chapters.map((chapter) => ({ value: chapter.id, label: chapter.title })),
    [chapters],
  );
  const volumeOptions = useMemo(
    () => volumes.map((volume) => ({ value: volume.id, label: volume.title })),
    [volumes],
  );
  /** 轮次范围收敛到的章节（章节/场景范围）；卷和全书不锁定单章。 */
  const roundScopeChapterId = useMemo(() => {
    if (!selectedRound) return null;
    if (selectedRound.scopeKind === "chapter") return selectedRound.scopeChapterId;
    if (selectedRound.scopeKind === "scene") {
      return scenes.find((scene) => scene.id === selectedRound.scopeSceneId)?.chapterId ?? null;
    }
    return null;
  }, [selectedRound, scenes]);
  /** 问题只能落在轮次范围内：卷范围限本卷章节，章节/场景范围只留该章。 */
  const issueChapterOptions = useMemo(() => {
    if (!selectedRound) return chapterOptions;
    if (selectedRound.scopeKind === "volume") {
      return chapterOptions.filter((option) =>
        chapters.some(
          (chapter) =>
            chapter.id === option.value && chapter.volumeId === selectedRound.scopeVolumeId,
        ),
      );
    }
    if (selectedRound.scopeKind === "chapter" || selectedRound.scopeKind === "scene") {
      return chapterOptions.filter((option) => option.value === roundScopeChapterId);
    }
    return chapterOptions;
  }, [chapterOptions, chapters, selectedRound, roundScopeChapterId]);
  const sceneChapterId = issueDraft.sceneId
    ? (scenes.find((scene) => scene.id === issueDraft.sceneId)?.chapterId ?? null)
    : null;
  const issueSceneOptions = useMemo(
    () =>
      scenes
        .filter((scene) => !issueDraft.chapterId || scene.chapterId === issueDraft.chapterId)
        .filter(
          (scene) =>
            !selectedRound ||
            selectedRound.scopeKind !== "scene" ||
            scene.id === selectedRound.scopeSceneId,
        )
        .map((scene) => ({
          value: scene.id,
          label: `${scene.title}（${
            chapters.find((chapter) => chapter.id === scene.chapterId)?.title ?? "未归章"
          }）`,
        })),
    [scenes, chapters, issueDraft.chapterId, selectedRound],
  );
  const scopeSceneOptions = useMemo(
    () =>
      scenes
        .filter(
          (scene) => !roundDraft.scopeChapterId || scene.chapterId === roundDraft.scopeChapterId,
        )
        .map((scene) => ({ value: scene.id, label: scene.title })),
    [scenes, roundDraft.scopeChapterId],
  );
  const revisionOptions = useMemo(
    () =>
      issueRevisions.map((revision) => ({
        value: revision.id,
        label: `第 ${revision.revisionNo} 版 · ${revision.matchesCurrent ? "与当前正文一致" : "历史正文"}`,
      })),
    [issueRevisions],
  );

  useEffect(() => {
    if (!issueEditing || !issueDraft.chapterId) {
      setIssueRevisions([]);
      setRevisionListError(false);
      return;
    }
    let cancelled = false;
    const seq = ++revSeqRef.current;
    novelManuscriptRevisionList(projectId, issueDraft.chapterId)
      .then((list) => {
        if (!cancelled && data.current() && seq === revSeqRef.current) {
          setIssueRevisions(list.revisions);
          setRevisionListError(false);
        }
      })
      .catch(() => {
        if (!cancelled && data.current() && seq === revSeqRef.current) {
          setIssueRevisions([]);
          setRevisionListError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, data.epoch, data.current, issueEditing, issueDraft.chapterId]);

  /** 后台刷新包装：保留旧数据可见，期间给刷新中指示；失败由数据层保留旧快照。 */
  const reload = useCallback(
    async (showSpinner = false) => {
      setRefreshing(true);
      try {
        await load(showSpinner);
      } finally {
        setRefreshing(false);
      }
    },
    [load],
  );

  function selectRound(round: NovelReviewRound) {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    setSelectedRoundId(round.id);
    setRoundEditing(false);
    setRoundDraft(roundDraftFrom(round));
    setIssueEditing(false);
    setIssueErrors({});
    setSeverityFilter(""); setSourceFilter(""); setChapterFilter(""); setKeyword("");
  }

  function startNewRound() {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    setRoundBase(null);
    setSelectedRoundId(null);
    setRoundEditing(true);
    setRoundDraft(emptyRoundDraft());
    setRoundErrors({});
    setActionError(null);
  }

  /** 选中轮次后进入编辑：状态流转、维度与范围调整都在这里完成。 */
  function startEditRound() {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    if (!selectedRound) return;
    setRoundBase(selectedRound);
    setRoundEditing(true);
    setRoundDraft(roundDraftFrom(selectedRound));
    setRoundErrors({});
    setActionError(null);
  }

  function startNewIssue() {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    if (!selectedRound || !canCreateIssue(selectedRound)) return;
    const draft = emptyIssueDraft(selectedRound.id);
    if (selectedRound.scopeKind === "scene") {
      const scene = scenes.find((item) => item.id === selectedRound.scopeSceneId) ?? null;
      draft.sceneId = scene?.id ?? null;
      draft.chapterId = scene?.chapterId ?? null;
    } else if (selectedRound.scopeKind === "chapter") {
      draft.chapterId = selectedRound.scopeChapterId;
    }
    setIssueBase(null);
    setIssueEditing(true);
    setIssueDraft(draft);
    setIssueErrors({});
    setSelectedIssueId(null);
    setActionError(null);
  }

  /** 选中问题只查看详情；进入编辑必须显式点「编辑问题」，避免列表点击丢详情。 */
  function selectIssue(issue: NovelReviewIssue) {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    setSelectedIssueId(issue.id);
    setIssueEditing(false);
    setIssueDraft(issueDraftFrom(issue));
    setIssueErrors({});
    setActionError(null);
  }

  function startEditIssue() {
    if (busy || !data.current()) return;
    if (roundEditing || issueEditing) { setActionError("请先保存或取消当前草稿"); return; }
    if (!selectedIssue) return;
    setIssueBase(selectedIssue);
    setIssueEditing(true);
    setIssueDraft(issueDraftFrom(selectedIssue));
    setIssueErrors({});
    setActionError(null);
  }
  const { busy, actionError, setActionError, saveRound, saveIssue, previewDelete, deleteRound, deleteIssue } = useReviewActions({
    projectId, archived, onNotice, data, roundDraft, issueDraft, roundBase, issueBase,
    roundDeleteTarget, issueDeleteTarget, setRoundErrors, setIssueErrors,
    onRoundSaved: saved => { setSelectedRoundId(saved.id); setRoundEditing(false); setRoundBase(null); },
    onIssueSaved: saved => { setSelectedIssueId(saved.id); setIssueEditing(false); setIssueBase(null); },
    onDeletePreview: (kind, preview) => kind === "review-round" ? setRoundDeleteTarget(preview) : setIssueDeleteTarget(preview),
    onRoundDeleted: () => { setRoundDeleteTarget(null); setSelectedRoundId(null); setRoundEditing(false); },
    onIssueDeleted: () => { setIssueDeleteTarget(null); setSelectedIssueId(null); setIssueEditing(false); },
  });
  useProjectOperationRefresh(projectId, REVIEW_OPERATION_KINDS, () => { void reload(); }, busy || loading);
  useModuleGuard({ id: `novel-review:${projectId}`, label: "审校草稿", dirty: roundEditing || issueEditing || busy,
    discard: () => { if (busy) return; setRoundEditing(false); setIssueEditing(false); setRoundDeleteTarget(null); setIssueDeleteTarget(null); },
  });
  const roundMissing = Boolean(roundBase && !rounds.some(row => row.id === roundBase.id));
  const issueMissing = Boolean(issueBase && !snapshot?.issues.some(row => row.id === issueBase.id));
  const parentMissing = issueEditing && !rounds.some(row => row.id === issueDraft.roundId);

  useEffect(() => {
    const request = navigationRequest;
    if (!request || request.target.moduleId !== "review" || consumedNavigationRef.current === request.id) return;
    const consume = () => {
      consumedNavigationRef.current = request.id;
      onNavigationConsumed?.(request.id);
    };
    if (Date.now() - request.createdAt >= 20_000) {
      onNotice("info", "审校问题定位请求已过期，请重新打开该问题。");
      consume();
      return;
    }
    if (loading || !snapshot || loadError || !data.current()) return;
    if (roundEditing || issueEditing || busy) {
      onNotice("info", "当前审校草稿已保留，请先保存或取消，再重新打开目标问题。");
      consume();
      return;
    }
    const issueId = request.target.issueId;
    const issue = snapshot.issues.find((row) => row.id === issueId && row.projectId === projectId);
    const round = issue && rounds.find((row) => row.id === issue.roundId && row.projectId === projectId);
    if (!issue || !round) {
      onNotice("info", "目标审校问题或所属轮次已不存在，无法定位。");
    } else {
      clearIssueFilters();
      setSelectedRoundId(round.id);
      setRoundDraft(roundDraftFrom(round));
      setSelectedIssueId(issue.id);
      setIssueDraft(issueDraftFrom(issue));
      setActionError(null);
    }
    consume();
  }, [navigationRequest, loading, snapshot, loadError, data.current, projectId, rounds,
    roundEditing, issueEditing, busy, clearIssueFilters, onNotice, onNavigationConsumed, setActionError]);

  const summary = snapshot?.summary;
  const risks = summary ? reviewRiskNotes(summary) : [];
  const canAddIssue = Boolean(selectedRound && canCreateIssue(selectedRound));

  return (
    <section className="novel-review-shell" aria-label="修订与审校">
      {archived && <ArchivedBanner />}
      {(roundMissing || issueMissing || parentMissing) && (roundEditing || issueEditing) && (
        <p className="novel-field-error" role="alert">编辑对象或所属轮次已删除，草稿已保留，请复制内容后取消编辑。</p>
      )}

      <PageHeader
        title="修订与审校"
        subtitle="按轮次定义检查范围与维度；问题记录证据与建议，状态变化留历史，正文改动只提示定位失效。"
        testId="review-header"
      />

      {risks.length > 0 && (
        <div className="novel-review-risks" role="status">
          <AlertTriangle size={14} aria-hidden="true" /> {risks.join(" · ")}
        </div>
      )}

      {loading && !snapshot ? (
        <WorkspaceState
          kind="loading"
          title="正在加载审校轮次…"
          hint="读取轮次、问题与状态历史；章节/场景仅用于位置选择。"
        />
      ) : loadError && !snapshot ? (
        <LoadError message={loadError} onRetry={() => void reload(true)} />
      ) : (
        <>
          {/* 刷新失败：保留已加载内容，明确说明显示的是上次数据。 */}
          {loadError && snapshot && (
            <WorkspaceState
              kind="stale-error"
              title="审校数据刷新失败，正在显示上次加载的结果"
              hint={loadError}
              action={
                <button type="button" className="novel-btn" onClick={() => void reload(true)}>
                  重试
                </button>
              }
            />
          )}
          {auxError && (
            <WorkspaceState
              kind="error"
              density="inline"
              title="辅助选择器已降级"
              hint={auxError}
              action={
                <button type="button" className="novel-btn" onClick={() => void reload()}>
                  重新读取
                </button>
              }
            />
          )}
          {refreshing && snapshot && (
            <WorkspaceState
              kind="refreshing"
              density="inline"
              title="正在更新审校数据…"
            />
          )}
          {actionError && !issueEditing && !roundEditing && (
            <WorkspaceState
              kind="error"
              density="inline"
              title={actionError}
            />
          )}

          <WorkspaceSplit
            id="novel-review"
            sidebarLabel="审校轮次"
            defaultWidth={300}
            minWidth={240}
            maxWidth={320}
            sidebar={
              <WorkspacePanel
                className="novel-rv-rounds"
                title="审校轮次"
                subtitle="范围决定问题可挂到哪些章节 / 场景"
                actions={
                  rounds.length > 0 ? (
                    <>
                      {selectedRound && !roundEditing && (
                        <button
                          type="button"
                          className="novel-btn"
                          disabled={archived || busy || loading}
                          onClick={startEditRound}
                        >
                          编辑轮次
                        </button>
                      )}
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived || busy || loading}
                        onClick={startNewRound}
                      >
                        <Plus size={13} aria-hidden="true" /> 新建轮次
                      </button>
                    </>
                  ) : undefined
                }
                bodyClassName="novel-rv-rounds-body"
              >
                {rounds.length === 0 ? (
                  <EmptyState
                    size="md"
                    title="还没有审校轮次"
                    hint="先定义一轮检查（例如「第一章连续性」），再逐条登记问题；问题不会改动正文。"
                    action={
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived || busy || loading}
                        onClick={startNewRound}
                      >
                        <Plus size={13} aria-hidden="true" /> 新建轮次
                      </button>
                    }
                  />
                ) : (
                  <ul className="novel-review-round-rows">
                    {rounds.map((round) => (
                      <li key={round.id}>
                        <button
                          type="button"
                          className={`novel-review-round-row${
                            round.id === selectedRoundId && !roundEditing ? " is-selected" : ""
                          } ${roundStatusClass(round.status)}`}
                          aria-label={`审校轮次 ${round.name}`}
                          aria-current={round.id === selectedRoundId && !roundEditing ? "true" : undefined}
                          onClick={() => selectRound(round)}
                        >
                          <span className="novel-review-round-no">#{round.roundNo}</span>
                          <span className="novel-review-round-main">
                            <strong>{round.name}</strong>
                            <span className="novel-meta">
                              {REVIEW_ROUND_STATUS_LABELS[round.status]} · {roundScopeText(round)}
                            </span>
                          </span>
                          <span className="novel-review-counts">
                            <span>{round.unresolvedCount} 未关闭</span>
                            {round.highCount > 0 && (
                              <span className="is-high">{round.highCount} 高</span>
                            )}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {roundEditing && (
                  <FormSection title={roundBase ? "编辑轮次" : "新建审校轮次"}>
                    <Field label="轮次名称" htmlFor="review-round-name">
                      <input
                        id="review-round-name"
                        className="novel-input"
                        value={roundDraft.name}
                        maxLength={160}
                        disabled={archived || busy}
                        aria-invalid={Boolean(roundErrors.name)}
                        onChange={(event) =>
                          setRoundDraft({ ...roundDraft, name: event.target.value })
                        }
                      />
                      {roundErrors.name && <span className="novel-field-error">{roundErrors.name}</span>}
                    </Field>
                    <Field label="本轮目标" htmlFor="review-round-goal">
                      <textarea
                        id="review-round-goal"
                        className="novel-textarea"
                        rows={2}
                        value={roundDraft.goal}
                        disabled={archived || busy}
                        onChange={(event) =>
                          setRoundDraft({ ...roundDraft, goal: event.target.value })
                        }
                      />
                    </Field>
                    <div className="novel-field-grid">
                      <Field label="审校范围">
                        <Select
                          ariaLabel="审校范围"
                          value={roundDraft.scopeKind}
                          options={ROUND_SCOPE_OPTIONS}
                          disabled={archived || busy}
                          onChange={(value) =>
                            setRoundDraft({
                              ...roundDraft,
                              scopeKind: value as ReviewRoundScope,
                              scopeVolumeId: null,
                              scopeChapterId: null,
                              scopeSceneId: null,
                            })
                          }
                        />
                      </Field>
                      <Field label="轮次状态">
                        <Select
                          ariaLabel="轮次状态"
                          value={roundDraft.status}
                          options={
                            roundBase
                              ? [roundBase.status, ...roundStatusTransitions(roundBase.status)].map(
                                  (item) => ({
                                    value: item,
                                    label: REVIEW_ROUND_STATUS_LABELS[item],
                                  }),
                                )
                              : ROUND_STATUS_OPTIONS.filter(
                                  (option) => option.value === "planned" || option.value === "active",
                                )
                          }
                          disabled={archived || busy}
                          onChange={(value) =>
                            setRoundDraft({ ...roundDraft, status: value as ReviewRoundStatus })
                          }
                        />
                      </Field>
                      {roundDraft.scopeKind === "volume" && (
                        <Field label="审校卷">
                          <Select
                            ariaLabel="审校卷"
                            value={roundDraft.scopeVolumeId ?? ""}
                            options={volumeOptions}
                            placeholder="选择卷"
                            disabled={archived || busy}
                            onChange={(value) =>
                              setRoundDraft({ ...roundDraft, scopeVolumeId: value || null })
                            }
                          />
                        </Field>
                      )}
                      {(roundDraft.scopeKind === "chapter" || roundDraft.scopeKind === "scene") && (
                        <Field label="审校章节">
                          <Select
                            ariaLabel="审校章节"
                            value={roundDraft.scopeChapterId ?? ""}
                            options={chapterOptions}
                            placeholder="选择章节"
                            disabled={archived || busy}
                            onChange={(value) =>
                              setRoundDraft({
                                ...roundDraft,
                                scopeChapterId: value || null,
                                scopeSceneId: null,
                              })
                            }
                          />
                        </Field>
                      )}
                      {roundDraft.scopeKind === "scene" && (
                        <Field label="审校场景">
                          <Select
                            ariaLabel="审校场景"
                            value={roundDraft.scopeSceneId ?? ""}
                            options={scopeSceneOptions}
                            placeholder="选择场景"
                            disabled={archived || busy}
                            onChange={(value) =>
                              setRoundDraft({ ...roundDraft, scopeSceneId: value || null })
                            }
                          />
                        </Field>
                      )}
                    </div>
                    {roundErrors.scope && <span className="novel-field-error">{roundErrors.scope}</span>}
                    <Field label="检查维度" hint="逗号分隔，最多 8 个">
                      <TagEditor
                        tags={roundDraft.dimensions}
                        disabled={archived || busy}
                        placeholder="结构，语言，连续性"
                        onChange={(tags) => setRoundDraft({ ...roundDraft, dimensions: tags })}
                      />
                    </Field>
                    {roundErrors.dimensions && (
                      <span className="novel-field-error">{roundErrors.dimensions}</span>
                    )}
                    {roundDraft.scopeKind === "book" && (
                      <p className="novel-meta">全书范围不限制问题所属章节；章节/场景仍可空。</p>
                    )}
                    {roundDraft.dimensions.length > 0 && (
                      <p className="novel-meta">当前维度：{roundDraft.dimensions.join(" / ")}</p>
                    )}
                    <div className="novel-form-actions">
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived || busy || roundMissing}
                        onClick={() => void saveRound()}
                      >
                        {busy ? "保存中…" : roundBase ? "保存轮次" : "创建轮次"}
                      </button>
                      {selectedRound && (
                        <button
                          type="button"
                          className="novel-btn novel-btn-danger"
                          disabled={archived || busy}
                          onClick={() => void previewDelete("review-round", selectedRound.id, selectedRound.revision, selectedRound.name)}
                        >
                          <Trash2 size={12} aria-hidden="true" /> 删除轮次
                        </button>
                      )}
                      <button
                        type="button"
                        className="novel-btn"
                        disabled={busy}
                        onClick={() => {
                          setRoundEditing(false);
                          setRoundErrors({});
                          setRoundDraft(
                            selectedRound ? roundDraftFrom(selectedRound) : emptyRoundDraft(),
                          );
                        }}
                      >
                        取消
                      </button>
                    </div>
                    {actionError && <p className="novel-field-error">{actionError}</p>}
                  </FormSection>
                )}

                {selectedRound && !roundEditing && (
                  <p className="novel-meta novel-rv-round-summary">
                    <ChevronRight size={12} aria-hidden="true" /> 当前轮次「{selectedRound.name}」：
                    {roundScopeText(selectedRound)} · {selectedRound.dimensions.join(" / ") || "未设维度"}
                  </p>
                )}
              </WorkspacePanel>
            }
          >
            <div className="novel-rv-issue-column">
              <WorkspacePanel
                className={selectedRound ? "novel-rv-issues" : "novel-rv-issues is-placeholder"}
                title={selectedRound ? `问题 · ${selectedRound.name}` : "审校问题"}
                subtitle={
                  selectedRound
                    ? `未关闭 ${selectedRound.unresolvedCount} · 已修复 ${selectedRound.fixedCount}`
                    : "问题必须属于某个审校轮次"
                }
                actions={
                  selectedRound ? (
                    <button
                      type="button"
                      className="novel-btn novel-btn-primary"
                      disabled={archived || busy || !canAddIssue}
                      onClick={startNewIssue}
                    >
                      <Plus size={13} aria-hidden="true" /> 记录问题
                    </button>
                  ) : undefined
                }
                toolbar={
                  selectedRound ? (
                    <div className="novel-review-filters" role="group" aria-label="问题筛选">
                      <SearchField
                        value={keyword}
                        onChange={setKeyword}
                        ariaLabel="搜索问题标题、描述或证据"
                        placeholder="搜索问题…"
                        size="compact"
                      />
                      <Select
                        ariaLabel="按严重度筛选"
                        value={severityFilter}
                        options={ISSUE_SEVERITY_OPTIONS}
                        placeholder="全部严重度"
                        disabled={archived || busy}
                        onChange={(value) => setSeverityFilter(value as ReviewIssueSeverity | "")}
                      />
                      <Select
                        ariaLabel="按来源筛选"
                        value={sourceFilter}
                        options={ISSUE_SOURCE_OPTIONS}
                        placeholder="全部来源"
                        disabled={archived || busy}
                        onChange={(value) => setSourceFilter(value as ReviewIssueSource | "")}
                      />
                      <Select
                        ariaLabel="按章节筛选"
                        value={chapterFilter}
                        options={chapterFilterOptions}
                        placeholder="全部章节"
                        disabled={archived || busy}
                        onChange={(value) => setChapterFilter(value)}
                      />
                      <div className="novel-review-filter-chips" role="group" aria-label="问题状态筛选">
                        {(
                          [
                            ["open", "未关闭"],
                            ["fixed", "已修复"],
                            ["all", "全部"],
                          ] as Array<[IssueFilter, string]>
                        ).map(([value, label]) => (
                          <button
                            key={value}
                            type="button"
                            className={`novel-filter-chip${issueFilter === value ? " is-active" : ""}`}
                            aria-pressed={issueFilter === value}
                            onClick={() => {
                              setIssueFilter(value);
                              setIssueEditing(false);
                            }}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  ) : undefined
                }
                bodyClassName="novel-rv-list-body"
              >
                {!selectedRound ? (
                  <WorkspaceState
                    kind="no-selection"
                    title="先选择一个审校轮次"
                    hint="轮次范围限制问题可绑定的章节或场景。"
                  />
                ) : visibleIssues.length === 0 ? (
                  roundIssues.length === 0 ? (
                    <EmptyState
                      size="sm"
                      title="本轮暂无问题"
                      hint="记录这一轮发现的第一条问题；记录不会改动正文。"
                      action={
                        canAddIssue ? (
                          <button
                            type="button"
                            className="novel-btn"
                            disabled={archived || busy}
                            onClick={startNewIssue}
                          >
                            <Plus size={13} aria-hidden="true" /> 登记问题
                          </button>
                        ) : undefined
                      }
                    />
                  ) : (
                    <WorkspaceState
                      kind="no-results"
                      title="当前筛选没有问题"
                      hint="调整关键词、严重度、来源、章节或状态筛选条件；清除筛选可查看全部问题。"
                      action={
                        <button
                          type="button"
                          className="novel-btn"
                          onClick={clearIssueFilters}
                        >
                          显示全部
                        </button>
                      }
                    />
                  )
                ) : (
                  <ul className="novel-review-issue-rows">
                    {visibleIssues.map((issue) => (
                      <li key={issue.id}>
                        <button
                          type="button"
                          className={`novel-review-issue-row is-sev-${issue.severity}${
                            issue.id === selectedIssueId && !issueEditing ? " is-selected" : ""
                          }`}
                          aria-label={`审校问题 ${issue.title}`}
                          aria-current={
                            issue.id === selectedIssueId && !issueEditing ? "true" : undefined
                          }
                          onClick={() => selectIssue(issue)}
                        >
                          <span className={`novel-rv-sev is-${issue.severity}`}>
                            <SeverityIcon severity={issue.severity} />
                            {REVIEW_ISSUE_SEVERITY_LABELS[issue.severity]}
                          </span>
                          <span className="novel-review-issue-main">
                            <strong>{issue.title}</strong>
                            <span className="novel-meta">
                              {REVIEW_ISSUE_TYPE_LABELS[issue.issueType]}
                              {issue.chapterTitle ? ` · ${issue.chapterTitle}` : ""}
                              {issue.revisionNo ? ` · 第 ${issue.revisionNo} 版` : ""}
                            </span>
                          </span>
                          <span className="novel-rv-row-side">
                            {issue.locationState === "stale" && (
                              <span className="novel-rv-status is-warn">定位失效</span>
                            )}
                            <span className={`novel-rv-status ${STATUS_TONE[issue.status]}`}>
                              {REVIEW_ISSUE_STATUS_LABELS[issue.status]}
                            </span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </WorkspacePanel>

              <WorkspacePanel
                className={selectedIssue || issueEditing ? "novel-rv-detail" : "novel-rv-detail is-placeholder"}
                title="问题详情"
                subtitle={
                  selectedIssue
                    ? `${issueLocationLabel(selectedIssue)} · ${stamp(selectedIssue.updatedAt)} 更新`
                    : undefined
                }
                actions={
                  selectedIssue && !issueEditing && !archived ? (
                    <button type="button" className="novel-btn" onClick={startEditIssue}>
                      编辑问题
                    </button>
                  ) : undefined
                }
                bodyClassName="novel-rv-detail-body"
              >
                {issueEditing ? (
                  <FormSection title={issueBase ? "编辑问题" : "记录审校问题"}>
                    <Field label="问题标题" htmlFor="review-issue-title">
                      <input
                        id="review-issue-title"
                        className="novel-input"
                        value={issueDraft.title}
                        maxLength={200}
                        disabled={archived || busy}
                        aria-invalid={Boolean(issueErrors.title)}
                        onChange={(event) =>
                          setIssueDraft({ ...issueDraft, title: event.target.value })
                        }
                      />
                      {issueErrors.title && (
                        <span className="novel-field-error">{issueErrors.title}</span>
                      )}
                    </Field>
                    <div className="novel-field-grid">
                      <Field label="问题类型">
                        <Select
                          ariaLabel="问题类型"
                          value={issueDraft.issueType}
                          options={ISSUE_TYPE_OPTIONS}
                          disabled={archived || busy}
                          onChange={(value) =>
                            setIssueDraft({ ...issueDraft, issueType: value as ReviewIssueType })
                          }
                        />
                      </Field>
                      <Field label="严重度">
                        <Select
                          ariaLabel="问题严重度"
                          value={issueDraft.severity}
                          options={ISSUE_SEVERITY_OPTIONS}
                          disabled={archived || busy}
                          onChange={(value) =>
                            setIssueDraft({
                              ...issueDraft,
                              severity: value as ReviewIssueSeverity,
                            })
                          }
                        />
                      </Field>
                      <Field label="问题状态">
                        <Select
                          ariaLabel="问题状态"
                          value={issueDraft.status}
                          options={
                            issueBase
                              ? [issueBase.status, ...issueStatusTransitions(issueBase.status)].map(
                                  (item) => ({
                                    value: item,
                                    label: REVIEW_ISSUE_STATUS_LABELS[item],
                                  }),
                                )
                              : [{ value: "open", label: REVIEW_ISSUE_STATUS_LABELS.open }]
                          }
                          disabled={archived || busy}
                          onChange={(value) =>
                            setIssueDraft({
                              ...issueDraft,
                              status: value as ReviewIssueStatus,
                            })
                          }
                        />
                      </Field>
                      <Field label="问题来源">
                        <Select
                          ariaLabel="问题来源"
                          value={issueDraft.source}
                          options={ISSUE_SOURCE_OPTIONS}
                          disabled={archived || busy}
                          onChange={(value) =>
                            setIssueDraft({ ...issueDraft, source: value as ReviewIssueSource })
                          }
                        />
                      </Field>
                    </div>

                    {selectedIssue && selectedIssue.status !== issueDraft.status && (
                      <Field label="状态变更原因" hint="必填；写入问题历史">
                        <input
                          className="novel-input"
                          value={issueDraft.statusReason}
                          maxLength={500}
                          disabled={archived || busy}
                          aria-invalid={Boolean(issueErrors.statusReason)}
                          onChange={(event) =>
                            setIssueDraft({ ...issueDraft, statusReason: event.target.value })
                          }
                        />
                        {issueErrors.statusReason && (
                          <span className="novel-field-error">{issueErrors.statusReason}</span>
                        )}
                      </Field>
                    )}

                    {issueDraft.source !== "human" && (
                      <Field label="来源说明" hint="必填；例如使用的规则或 AI 建议标识">
                        <input
                          className="novel-input"
                          value={issueDraft.sourceDetail}
                          maxLength={500}
                          disabled={archived || busy}
                          aria-invalid={Boolean(issueErrors.sourceDetail)}
                          onChange={(event) =>
                            setIssueDraft({ ...issueDraft, sourceDetail: event.target.value })
                          }
                        />
                        {issueErrors.sourceDetail && (
                          <span className="novel-field-error">{issueErrors.sourceDetail}</span>
                        )}
                      </Field>
                    )}

                    <div className="novel-field-grid">
                      <Field label="关联章节">
                        <Select
                          ariaLabel="问题关联章节"
                          value={issueDraft.chapterId ?? ""}
                          options={issueChapterOptions}
                          placeholder="不关联章节"
                          disabled={archived || busy}
                          onChange={(value) =>
                            setIssueDraft({
                              ...issueDraft,
                              chapterId: value || null,
                              sceneId: null,
                              revisionId: null,
                            })
                          }
                        />
                      </Field>
                      <Field label="关联场景">
                        <Select
                          ariaLabel="问题关联场景"
                          value={issueDraft.sceneId ?? ""}
                          options={issueSceneOptions}
                          placeholder={issueDraft.chapterId ? "不关联场景" : "先选择章节"}
                          disabled={archived || busy || !issueDraft.chapterId}
                          onChange={(value) => {
                            const scene = scenes.find((item) => item.id === value) ?? null;
                            setIssueDraft({
                              ...issueDraft,
                              sceneId: value || null,
                              chapterId: scene?.chapterId ?? issueDraft.chapterId,
                              revisionId: null,
                            });
                          }}
                        />
                      </Field>
                      <Field label="绑定正文版本">
                        <Select
                          ariaLabel="问题绑定正文版本"
                          value={issueDraft.revisionId ?? ""}
                          options={revisionOptions}
                          placeholder={
                            issueDraft.chapterId
                              ? revisionOptions.length === 0
                                ? "该章还没有历史快照"
                                : "不绑定版本"
                              : "先选择章节"
                          }
                          disabled={archived || busy || !issueDraft.chapterId}
                          onChange={(value) =>
                            setIssueDraft({ ...issueDraft, revisionId: value || null })
                          }
                        />
                      </Field>
                    </div>
                    {revisionListError && issueDraft.chapterId && (
                      <p className="novel-field-error">
                        该章版本列表读取失败，暂时只能不绑定版本；可稍后重新进入编辑。
                      </p>
                    )}
                    {issueErrors.location && (
                      <span className="novel-field-error">{issueErrors.location}</span>
                    )}
                    {issueDraft.chapterId && issueDraft.revisionId && (
                      <p className="novel-meta">
                        绑定版本后，正文再次保存会让这条问题显示「定位失效」，但不会自动关闭。
                      </p>
                    )}
                    {sceneChapterId && sceneChapterId !== issueDraft.chapterId && (
                      <p className="novel-field-error">场景不属于所选章节。</p>
                    )}

                    <Field label="问题描述" htmlFor="review-issue-desc">
                      <textarea
                        id="review-issue-desc"
                        className="novel-textarea"
                        rows={3}
                        value={issueDraft.description}
                        disabled={archived || busy}
                        onChange={(event) =>
                          setIssueDraft({ ...issueDraft, description: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="证据" htmlFor="review-issue-evidence" hint="原文引用或位置说明">
                      <textarea
                        id="review-issue-evidence"
                        className="novel-textarea"
                        rows={2}
                        value={issueDraft.evidence}
                        disabled={archived || busy}
                        onChange={(event) =>
                          setIssueDraft({ ...issueDraft, evidence: event.target.value })
                        }
                      />
                    </Field>
                    <Field label="建议处理" htmlFor="review-issue-action">
                      <textarea
                        id="review-issue-action"
                        className="novel-textarea"
                        rows={2}
                        value={issueDraft.suggestedAction}
                        disabled={archived || busy}
                        onChange={(event) =>
                          setIssueDraft({
                            ...issueDraft,
                            suggestedAction: event.target.value,
                          })
                        }
                      />
                    </Field>

                    <div className="novel-form-actions">
                      <button
                        type="button"
                        className="novel-btn novel-btn-primary"
                        disabled={archived || busy || issueMissing || parentMissing}
                        onClick={() => void saveIssue()}
                      >
                        {busy ? "保存中…" : issueBase ? "保存问题" : "记录问题"}
                      </button>
                      {selectedIssue && (
                        <button
                          type="button"
                          className="novel-btn novel-btn-danger"
                          disabled={archived || busy}
                          onClick={() => void previewDelete("review-issue", selectedIssue.id, selectedIssue.revision, selectedIssue.title)}
                        >
                          <Trash2 size={12} aria-hidden="true" /> 删除问题
                        </button>
                      )}
                      <button
                        type="button"
                        className="novel-btn"
                        disabled={busy}
                        onClick={() => {
                          setIssueEditing(false);
                          setIssueErrors({});
                          if (selectedIssue) setIssueDraft(issueDraftFrom(selectedIssue));
                        }}
                      >
                        取消
                      </button>
                    </div>
                    {actionError && <p className="novel-field-error">{actionError}</p>}
                  </FormSection>
                ) : selectedIssue ? (
                  <div className="novel-rv-detail-text">
                    <h4 className="novel-rv-detail-title">{selectedIssue.title}</h4>
                    <div className="novel-review-issue-meta">
                      <span className={`novel-rv-sev is-${selectedIssue.severity}`}>
                        <SeverityIcon severity={selectedIssue.severity} />
                        {REVIEW_ISSUE_SEVERITY_LABELS[selectedIssue.severity]}
                      </span>
                      <span className={`novel-rv-status ${STATUS_TONE[selectedIssue.status]}`}>
                        {REVIEW_ISSUE_STATUS_LABELS[selectedIssue.status]}
                      </span>
                      <span>{issueLocationLabel(selectedIssue)}</span>
                      {selectedIssue.chapterTitle && <span>{selectedIssue.chapterTitle}</span>}
                      {selectedIssue.sceneTitle && <span>{selectedIssue.sceneTitle}</span>}
                      <span>
                        {REVIEW_ISSUE_TYPE_LABELS[selectedIssue.issueType]} ·{" "}
                        {REVIEW_ISSUE_SOURCE_LABELS[selectedIssue.source]}
                        {selectedIssue.sourceDetail ? ` · ${selectedIssue.sourceDetail}` : ""}
                      </span>
                    </div>
                    {selectedIssue.description ? (
                      <p className="novel-rv-detail-desc">{selectedIssue.description}</p>
                    ) : (
                      <p className="novel-meta">这条问题还没有补充描述。</p>
                    )}
                    {selectedIssue.evidence && (
                      <div className="novel-rv-evidence">
                        <span className="novel-rv-evidence-label">证据</span>
                        <p>{selectedIssue.evidence}</p>
                      </div>
                    )}
                    {selectedIssue.suggestedAction && (
                      <div className="novel-rv-action">
                        <span className="novel-rv-action-label">建议处理</span>
                        <p>{selectedIssue.suggestedAction}</p>
                      </div>
                    )}
                    {selectedIssue.status === "fixed" && (
                      <p className="novel-meta">
                        <CheckCircle2 size={12} aria-hidden="true" /> 已修复；正文不会被自动改写。
                      </p>
                    )}
                    {issueHistory.length > 0 && (
                      <div className="novel-review-history">
                        <h4>状态历史</h4>
                        <ol>
                          {issueHistory.map((entry) => (
                            <li key={entry.id}>
                              <span>
                                {entry.fromStatus
                                  ? `${REVIEW_ISSUE_STATUS_LABELS[
                                      entry.fromStatus as ReviewIssueStatus
                                    ] ?? entry.fromStatus} → `
                                  : "创建 → "}
                                {REVIEW_ISSUE_STATUS_LABELS[
                                  entry.toStatus as ReviewIssueStatus
                                ] ?? entry.toStatus}
                              </span>
                              <span className="novel-meta">
                                {stamp(entry.changedAt)}
                                {entry.reason ? ` · ${entry.reason}` : ""}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                  </div>
                ) : (
                  <WorkspaceState
                    kind="no-selection"
                    title="选择一条问题查看详情"
                    hint={
                      selectedRound
                        ? "问题证据、建议与状态历史会显示在这里；修改正文仍需在正文页确认。"
                        : "先选择左侧审校轮次，再从问题列表选择一条问题。"
                    }
                  />
                )}
              </WorkspacePanel>
            </div>
          </WorkspaceSplit>
        </>
      )}

      <ConfirmDialog
        open={Boolean(roundDeleteTarget)}
        title="删除审校轮次？"
        danger
        confirmLabel="删除轮次及问题"
        detail={
          roundDeleteTarget
            ? `“${roundDeleteTarget.label}”及其 ${roundDeleteTarget.impact.issuesDeleted} 条问题、${roundDeleteTarget.impact.historyEntriesDeleted} 条状态历史会一起删除。正文与历史快照保留。`
            : undefined
        }
        onCancel={() => setRoundDeleteTarget(null)}
        onConfirm={() => void deleteRound()}
      />
      <ConfirmDialog
        open={Boolean(issueDeleteTarget)}
        title="删除审校问题？"
        danger
        confirmLabel="删除问题"
        detail={
          issueDeleteTarget
            ? `“${issueDeleteTarget.label}”及其 ${issueDeleteTarget.impact.historyEntriesDeleted} 条状态历史会删除。正文、场景与版本快照保留。`
            : undefined
        }
        onCancel={() => setIssueDeleteTarget(null)}
        onConfirm={() => void deleteIssue()}
      />
    </section>
  );
}
