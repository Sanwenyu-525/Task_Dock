//! 小说 Phase 4「修订与审校」模块。
//!
//! 轮次决定检查范围与维度；问题记录「哪里、什么问题、证据、建议」。
//! 问题只在状态真变化时写历史并要求原因；绑定正文快照后，正文改动会让定位
//! 显示「失效」，但不会自动关闭问题——审校结论始终由作者确认。

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, CheckCircle2, ChevronRight, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { ConfirmDialog, EmptyState, Select, type SelectOption } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import type { NovelScenePlan } from "./timelineScene";
import {
  novelChapterList,
  novelManuscriptRevisionList,
  novelReviewIssueDelete,
  novelReviewIssueSave,
  novelReviewRoundDelete,
  novelReviewRoundSave,
  novelReviewSnapshot,
  novelScenePlanningSnapshot,
  novelVolumeList,
} from "./ipc";
import type {
  IssueFieldErrors,
  NovelManuscriptRevision,
  NovelReviewIssue,
  NovelReviewIssueDraft,
  NovelReviewRound,
  NovelReviewRoundDraft,
  NovelReviewSnapshot,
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
  hasErrors,
  issueDraftFrom,
  issueIsOpen,
  issueLocationLabel,
  issueStatusTransitions,
  reviewRiskNotes,
  roundDraftFrom,
  roundScopeText,
  roundStatusTransitions,
  validateIssueDraft,
  validateRoundDraft,
} from "./revisionsReview";
import { ArchivedBanner, Field, FormSection, LoadError, TagEditor, errorText } from "./shared";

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

/** 稳定的空轮次数组：首屏 snapshot 未到时不能每次渲染都新建引用，否则选中效应会反复写同一草稿。 */
const EMPTY_ROUNDS: NovelReviewRound[] = [];

function stamp(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

function severityClass(severity: ReviewIssueSeverity): string {
  return severity === "critical" || severity === "high" ? "is-high" : "";
}

function roundStatusClass(status: ReviewRoundStatus): string {
  return status === "active" ? "is-active" : status === "completed" ? "is-done" : "";
}

export function ReviewPanel({ projectId, archived, onNotice }: CreativeModuleProps) {
  const [snapshot, setSnapshot] = useState<NovelReviewSnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [scenes, setScenes] = useState<NovelScenePlan[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selectedRoundId, setSelectedRoundId] = useState<string | null>(null);
  const [roundDraft, setRoundDraft] = useState<NovelReviewRoundDraft>(() => emptyRoundDraft());
  const [roundEditing, setRoundEditing] = useState(false);
  const [roundErrors, setRoundErrors] = useState<RoundFieldErrors>({});
  const [roundDeleteTarget, setRoundDeleteTarget] = useState<NovelReviewRound | null>(null);

  const [issueFilter, setIssueFilter] = useState<IssueFilter>("open");
  const [selectedIssueId, setSelectedIssueId] = useState<string | null>(null);
  const [issueDraft, setIssueDraft] = useState<NovelReviewIssueDraft>(() => emptyIssueDraft(""));
  const [issueEditing, setIssueEditing] = useState(false);
  const [issueErrors, setIssueErrors] = useState<IssueFieldErrors>({});
  const [issueDeleteTarget, setIssueDeleteTarget] = useState<NovelReviewIssue | null>(null);
  const [issueRevisions, setIssueRevisions] = useState<NovelManuscriptRevision[]>([]);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  async function load(showSpinner = false) {
    const seq = ++seqRef.current;
    if (showSpinner) setLoading(true);
    setLoadError(null);
    try {
      const [review, chapterList, sceneSnapshot, volumeList] = await Promise.all([
        novelReviewSnapshot(projectId),
        novelChapterList(projectId),
        novelScenePlanningSnapshot(projectId),
        novelVolumeList(projectId),
      ]);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setSnapshot(review);
      setChapters(chapterList.chapters);
      setScenes(sceneSnapshot.scenes);
      setVolumes(volumeList.volumes.map((volume) => ({ id: volume.id, title: volume.title })));
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && seq === seqRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    void load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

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
          return b.updatedAt.localeCompare(a.updatedAt);
        }),
    [snapshot?.issues, selectedRoundId],
  );
  const visibleIssues = useMemo(
    () =>
      roundIssues.filter((issue) => {
        if (issueFilter === "open") return issueIsOpen(issue);
        if (issueFilter === "fixed") return issue.status === "fixed";
        return true;
      }),
    [roundIssues, issueFilter],
  );
  const selectedIssue =
    snapshot?.issues.find((issue) => issue.id === selectedIssueId) ?? null;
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
  }, [selectedIssue?.id, issueEditing]);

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
      return;
    }
    let cancelled = false;
    const seq = ++seqRef.current;
    novelManuscriptRevisionList(projectId, issueDraft.chapterId)
      .then((list) => {
        if (!cancelled && mountedRef.current && seq === seqRef.current) {
          setIssueRevisions(list.revisions);
        }
      })
      .catch(() => {
        if (!cancelled && mountedRef.current && seq === seqRef.current) setIssueRevisions([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, issueEditing, issueDraft.chapterId]);

  function selectRound(round: NovelReviewRound) {
    setSelectedRoundId(round.id);
    setRoundEditing(false);
    setRoundDraft(roundDraftFrom(round));
    setIssueEditing(false);
    setIssueErrors({});
  }

  function startNewRound() {
    setSelectedRoundId(null);
    setRoundEditing(true);
    setRoundDraft(emptyRoundDraft());
    setRoundErrors({});
    setActionError(null);
  }

  /** 选中轮次后进入编辑：状态流转、维度与范围调整都在这里完成。 */
  function startEditRound() {
    if (!selectedRound) return;
    setRoundEditing(true);
    setRoundDraft(roundDraftFrom(selectedRound));
    setRoundErrors({});
    setActionError(null);
  }

  function startNewIssue() {
    if (!selectedRound || !canCreateIssue(selectedRound)) return;
    const draft = emptyIssueDraft(selectedRound.id);
    if (selectedRound.scopeKind === "scene") {
      const scene = scenes.find((item) => item.id === selectedRound.scopeSceneId) ?? null;
      draft.sceneId = scene?.id ?? null;
      draft.chapterId = scene?.chapterId ?? null;
    } else if (selectedRound.scopeKind === "chapter") {
      draft.chapterId = selectedRound.scopeChapterId;
    }
    setIssueEditing(true);
    setIssueDraft(draft);
    setIssueErrors({});
    setSelectedIssueId(null);
    setActionError(null);
  }

  function selectIssue(issue: NovelReviewIssue) {
    setSelectedIssueId(issue.id);
    setIssueEditing(true);
    setIssueDraft(issueDraftFrom(issue));
    setIssueErrors({});
    setActionError(null);
  }

  async function saveRound() {
    const errors = validateRoundDraft(roundDraft);
    setRoundErrors(errors);
    if (hasErrors(errors)) return;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await novelReviewRoundSave(
        projectId,
        roundDraft,
        roundEditing && selectedRound ? selectedRound.id : null,
      );
      setSelectedRoundId(saved.id);
      setRoundEditing(false);
      await load();
      onNotice("ok", `审校轮次「${saved.name}」已保存`);
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function deleteRound() {
    if (!roundDeleteTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await novelReviewRoundDelete(projectId, roundDeleteTarget.id);
      setRoundDeleteTarget(null);
      setSelectedRoundId(null);
      setRoundEditing(false);
      await load();
      onNotice("ok", "审校轮次及其问题已删除");
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function saveIssue() {
    const statusChanged = Boolean(
      selectedIssue && selectedIssue.status !== issueDraft.status,
    );
    const errors = validateIssueDraft(issueDraft, { statusChanged });
    setIssueErrors(errors);
    if (hasErrors(errors)) return;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await novelReviewIssueSave(
        projectId,
        issueDraft,
        selectedIssue ? selectedIssue.id : null,
      );
      setSelectedIssueId(saved.id);
      setIssueEditing(false);
      await load();
      onNotice("ok", `审校问题「${saved.title}」已保存`);
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function deleteIssue() {
    if (!issueDeleteTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await novelReviewIssueDelete(projectId, issueDeleteTarget.id);
      setIssueDeleteTarget(null);
      setSelectedIssueId(null);
      setIssueEditing(false);
      await load();
      onNotice("ok", "审校问题已删除");
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  if (loadError) {
    return (
      <div className="novel-review-shell">
        <LoadError message={loadError} onRetry={() => void load(true)} />
      </div>
    );
  }

  const summary = snapshot?.summary;
  const risks = summary ? reviewRiskNotes(summary) : [];

  return (
    <div className="novel-review-shell">
      {archived && <ArchivedBanner />}

      <header className="novel-review-head">
        <div>
          <h2>修订与审校</h2>
          <p className="novel-meta">
            按轮次定义范围与维度；问题记录证据与建议，状态变化留历史，正文改动只提示定位失效。
          </p>
        </div>
        <div className="novel-review-summary" aria-label="审校摘要">
          <span>{summary?.rounds ?? 0} 轮</span>
          <span>{summary?.unresolved ?? 0} 未关闭</span>
          <span>{summary?.fixed ?? 0} 已修复</span>
          {(summary?.high ?? 0) > 0 && (
            <span className="is-high">
              <ShieldAlert size={12} /> {summary?.high} 高风险
            </span>
          )}
        </div>
      </header>

      {risks.length > 0 && (
        <div className="novel-review-risks" role="status">
          <AlertTriangle size={14} /> {risks.join(" · ")}
        </div>
      )}
      {actionError && !issueEditing && <p className="novel-review-error">{actionError}</p>}

      <div className="novel-review-grid">
        <section className="novel-review-rounds" aria-label="审校轮次">
          <div className="novel-arc-list-head">
            <div>
              <h3>轮次</h3>
              <p className="novel-meta">范围决定问题可挂到哪些章节/场景。</p>
            </div>
            <div className="novel-review-round-actions">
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
                <Plus size={13} /> 新建轮次
              </button>
            </div>
          </div>

          {rounds.length === 0 ? (
            <EmptyState
              title="还没有审校轮次"
              hint="先定义一轮检查（例如「第一章连续性」），再逐条登记问题。"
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
                    onClick={() => selectRound(round)}
                  >
                    <span className="novel-review-round-no">#{round.roundNo}</span>
                    <span>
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
            <aside className="novel-review-form">
              <FormSection title={selectedRound ? "编辑轮次" : "新建审校轮次"}>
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
                        selectedRound
                          ? [selectedRound.status, ...roundStatusTransitions(selectedRound.status)].map(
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
                    disabled={archived || busy}
                    onClick={() => void saveRound()}
                  >
                    {busy ? "保存中…" : selectedRound ? "保存轮次" : "创建轮次"}
                  </button>
                  {selectedRound && (
                    <button
                      type="button"
                      className="novel-btn novel-btn-danger"
                      disabled={archived || busy}
                      onClick={() => setRoundDeleteTarget(selectedRound)}
                    >
                      <Trash2 size={12} /> 删除轮次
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
              </FormSection>
            </aside>
          )}

          {selectedRound && !roundEditing && (
            <p className="novel-meta">
              <ChevronRight size={12} /> 当前轮次「{selectedRound.name}」：
              {roundScopeText(selectedRound)} · {selectedRound.dimensions.join(" / ") || "未设维度"}
            </p>
          )}
        </section>

        <section className="novel-review-issues" aria-label="审校问题">
          {!selectedRound ? (
            <EmptyState
              title="先选择一个审校轮次"
              hint="问题必须属于某个轮次；轮次范围限制问题可绑定的章节或场景。"
            />
          ) : (
            <>
              <div className="novel-arc-list-head">
                <div>
                  <h3>问题 · {selectedRound.name}</h3>
                  <p className="novel-meta">
                    未关闭 {selectedRound.unresolvedCount} · 已修复 {selectedRound.fixedCount}
                  </p>
                </div>
                <button
                  type="button"
                  className="novel-btn novel-btn-primary"
                  disabled={archived || busy || !canCreateIssue(selectedRound)}
                  onClick={startNewIssue}
                >
                  <Plus size={13} /> 记录问题
                </button>
              </div>

              <div className="novel-review-filters" role="group" aria-label="问题状态筛选">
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

              {visibleIssues.length === 0 ? (
                <EmptyState
                  title="没有符合筛选的问题"
                  hint="换一个筛选，或记录这一轮发现的第一条问题。"
                />
              ) : (
                <ul className="novel-review-issue-rows">
                  {visibleIssues.map((issue) => (
                    <li key={issue.id}>
                      <button
                        type="button"
                        className={`novel-review-issue-row${
                          issue.id === selectedIssueId && !issueEditing ? " is-selected" : ""
                        }`}
                        aria-label={`审校问题 ${issue.title}`}
                        onClick={() => selectIssue(issue)}
                      >
                        <span className={`novel-severity ${severityClass(issue.severity)}`}>
                          {REVIEW_ISSUE_SEVERITY_LABELS[issue.severity]}
                        </span>
                        <span>
                          <strong>{issue.title}</strong>
                          <span className="novel-meta">
                            {REVIEW_ISSUE_TYPE_LABELS[issue.issueType]} ·{" "}
                            {REVIEW_ISSUE_STATUS_LABELS[issue.status]}
                            {issue.chapterTitle ? ` · ${issue.chapterTitle}` : ""}
                            {issue.revisionNo ? ` · 第 ${issue.revisionNo} 版` : ""}
                          </span>
                        </span>
                        {issue.locationState === "stale" && (
                          <span className="novel-badge is-warn">定位失效</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {selectedIssue && (
                <div className="novel-review-issue-meta">
                  <span>{issueLocationLabel(selectedIssue)}</span>
                  <span>{stamp(selectedIssue.updatedAt)} 更新</span>
                  {selectedIssue.source !== "human" && (
                    <span>
                      {REVIEW_ISSUE_SOURCE_LABELS[selectedIssue.source]}
                      {selectedIssue.sourceDetail ? ` · ${selectedIssue.sourceDetail}` : ""}
                    </span>
                  )}
                </div>
              )}

              {issueEditing && (
                <aside className="novel-review-form">
                  <FormSection title={selectedIssue ? "编辑问题" : "记录审校问题"}>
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
                            selectedIssue
                              ? [selectedIssue.status, ...issueStatusTransitions(selectedIssue.status)].map(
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
                        disabled={archived || busy}
                        onClick={() => void saveIssue()}
                      >
                        {busy ? "保存中…" : selectedIssue ? "保存问题" : "记录问题"}
                      </button>
                      {selectedIssue && (
                        <button
                          type="button"
                          className="novel-btn novel-btn-danger"
                          disabled={archived || busy}
                          onClick={() => setIssueDeleteTarget(selectedIssue)}
                        >
                          <Trash2 size={12} /> 删除问题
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
                </aside>
              )}

              {selectedIssue && issueHistory.length > 0 && (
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

              {selectedIssue && !issueEditing && (
                <div className="novel-review-issue-detail">
                  {selectedIssue.description && <p>{selectedIssue.description}</p>}
                  {selectedIssue.evidence && (
                    <p>
                      <strong>证据：</strong>
                      {selectedIssue.evidence}
                    </p>
                  )}
                  {selectedIssue.suggestedAction && (
                    <p>
                      <strong>建议：</strong>
                      {selectedIssue.suggestedAction}
                    </p>
                  )}
                  {selectedIssue.status === "fixed" && (
                    <p className="novel-meta">
                      <CheckCircle2 size={12} /> 已修复；正文不会被自动改写。
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(roundDeleteTarget)}
        title="删除审校轮次？"
        danger
        confirmLabel="删除轮次及问题"
        detail={
          roundDeleteTarget
            ? `“${roundDeleteTarget.name}”及其 ${roundDeleteTarget.issueCount} 条问题、状态历史会一起删除；正文与历史快照不受影响。`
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
            ? `“${issueDeleteTarget.title}”及其状态历史会删除；正文、场景与版本快照不受影响。`
            : undefined
        }
        onCancel={() => setIssueDeleteTarget(null)}
        onConfirm={() => void deleteIssue()}
      />
    </div>
  );
}
