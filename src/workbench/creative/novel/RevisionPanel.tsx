//! 小说 Phase 4「修订总览」模块。
//!
//! 三栏关系：章节列表 → 本章快照列表 → 快照内容/diff（主体）。快照列表与本章审校
//! 问题同在第二栏，diff 是唯一的主视觉。
//!
//! 总览入口聚合三块真实能力：
//! - 章节/卷树：来自 `novelChapterList` / `novelVolumeList`，问题计数来自审校快照；
//! - 版本对比：历史快照 vs 另一个历史版本或当前正文（行级 LCS，后端计算）；
//! - 审校问题栏：只渲染绑定到本章的真实问题，跨模块定位走壳层一次性导航。
//!
//! 版本 = 当前正文的不可变历史副本，不参与编辑；恢复前自动保留当前正文，哈希不符拒绝覆盖。
//! 快照正文只在按需预览时经 `novelManuscriptRevisionGet` 读取；删除只对非最新快照开放。
//! 归档项目只读；快照、恢复等写入口在归档态置灰并说明原因。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  FileClock,
  FileText,
  History,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  ConfirmDialog,
  EmptyState,
  Select,
  Switch,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { RevisionSource, NovelReviewIssue } from "./revisionsReview";
import {
  REVISION_SOURCES,
  REVISION_SOURCE_LABELS,
  REVIEW_ISSUE_SEVERITY_LABELS,
  REVIEW_ISSUE_STATUS_LABELS,
  REVIEW_ISSUE_TYPE_LABELS,
  diffStatsText,
  issueIsOpen,
  revisionLabel,
  revisionSourceLabel,
} from "./revisionsReview";
import { ArchivedBanner, Field, LoadError } from "./shared";
import { useRevisionData } from "./useRevisionData";
import { RevisionImpactPanel } from "./RevisionImpactPanel";
import { MaterialEvidencePanel } from "./MaterialEvidencePanel";
import { useRevisionActions } from "./useRevisionActions";
import { ManuscriptDeleteDialog } from "./ManuscriptDeleteDialog";
import { useRevisionChapterNavigation } from "./useRevisionChapterNavigation";
import { RevisionChapterDirectory, revisionChapterTitle } from "./RevisionChapterDirectory";
import { ProjectAnnotationPendingHistory } from "./ProjectAnnotationPendingHistory";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import "./revisionOverview.css";

const REVISION_OPERATION_KINDS = ["novel.manuscript_revision", "novel.chapter", "novel.volume"] as const;

const SOURCE_OPTIONS: SelectOption<RevisionSource>[] = REVISION_SOURCES.map((source) => ({
  value: source,
  label: REVISION_SOURCE_LABELS[source],
}));

/** 「显示原文」下拉：仅看差异 / 显示全部行。 */
const DIFF_VIEW_OPTIONS: SelectOption<"diff" | "all">[] = [
  { value: "diff", label: "仅看差异" },
  { value: "all", label: "显示全部" },
];

function stamp(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

export interface RevisionPanelProps extends CreativeModuleProps {
  openManuscriptChapter?: (chapterId: string | null) => void;
}

export function RevisionPanel({ projectId, archived, onNotice, switchModule, navigateTo, openManuscriptChapter,
  navigationRequest, onNavigationConsumed }: RevisionPanelProps) {
  const data = useRevisionData(projectId, navigationRequest?.target.moduleId === "revisions");
  const actions = useRevisionActions({ projectId, archived, onNotice }, data);
  const { chapters, volumes, snapshot, chapterId, list, selectedId, compareId, diff, loadError,
    preview, previewOpen, previewLoading, previewError, setChapterId, setSelectedId, setCompareId,
    setPreviewError, setPreviewOpen, loadInitial, loadVersions, togglePreview } = data;
  const { source, note, createOpen, restoreTarget, deleteTarget, setSource, setNote, setCreateOpen,
    setRestoreTarget, setDeleteTarget, restoredRevisionNo, createSnapshot, restore, deleteSnapshot } = actions;
  const busy = data.busy || actions.busy;
  const activeChapterIds = useMemo(() => new Set(chapters.filter(chapter => chapter.projectId === projectId).map(chapter => chapter.id)),
    [chapters, projectId]);
  /** 写操作失败提示（创建/恢复/删除）；diff 失败由 data.actionError 单独承担，二者不混用。 */
  const writeError = actions.actionError;
  const diffError = data.actionError;
  const [highlightChanges, setHighlightChanges] = useState(true);
  const [diffView, setDiffView] = useState<"diff" | "all">("diff");
  const [focusIndex, setFocusIndex] = useState(0);
  const { collapsedVolumes, setCollapsedVolumes, chapterQuery, setChapterQuery, consumedNavigationId,
    sourceTarget, comparisonReturn, comparisonRef } =
    useRevisionChapterNavigation({ projectId, navigationRequest, onNavigationConsumed, onNotice, data,
      blocked: createOpen || Boolean(restoreTarget) || Boolean(deleteTarget) || actions.busy });
  const retryTimer = useRef<number | null>(null);
  const attemptedImpactKeys = useRef(new Set<string>());
  useEffect(() => { setFocusIndex(0); }, [chapterId]);
  useEffect(() => () => { if (retryTimer.current !== null) window.clearTimeout(retryTimer.current); }, []);
  useProjectOperationRefresh(projectId, REVISION_OPERATION_KINDS, () => { void data.reload(); },
    busy || createOpen || Boolean(restoreTarget) || Boolean(deleteTarget) || !data.initialLoaded);

  const revisionOptions = useMemo(
    () => [
      { value: "", label: "当前正文" },
      ...(list?.revisions ?? []).map((revision) => ({
        value: revision.id,
        label: revisionLabel(revision),
      })),
    ],
    [list],
  );
  const selected = list?.revisions.find((revision) => revision.id === selectedId) ?? null;
  const chapterHeading = useMemo(() => revisionChapterTitle(chapters, volumes, chapterId), [chapters, volumes, chapterId]);
  const emptyChapter = Boolean(list && list.chapter.wordCount === 0);
  const sameAsLatest = Boolean(list?.revisions[0]?.matchesCurrent);
  const canSnapshot = Boolean(chapterId && list) && !emptyChapter && !sameAsLatest;

  /** 绑定到所选章节的真实审校问题；未绑定章节的问题仍在审校面板中维护。 */
  const chapterIssues = useMemo(
    () => (snapshot?.issues ?? []).filter((issue) => issue.chapterId === chapterId),
    [snapshot, chapterId],
  );
  const openIssueCountByChapter = useMemo(() => {
    const counts = new Map<string, number>();
    for (const issue of snapshot?.issues ?? []) {
      if (issue.chapterId && issueIsOpen(issue)) {
        counts.set(issue.chapterId, (counts.get(issue.chapterId) ?? 0) + 1);
      }
    }
    return counts;
  }, [snapshot]);

  /** 差异行下标（仅非 equal），用于上一处/下一处定位。 */
  const changedIndexes = useMemo(
    () => (diff?.lines ?? []).map((_, index) => index).filter((index) => diff?.lines[index].kind !== "equal"),
    [diff],
  );
  // 切换对比后，差异数可能缩短；显示与导航都应从同一个有效下标出发。
  const clampedFocus = Math.min(focusIndex, Math.max(changedIndexes.length - 1, 0));
  const focusLineIndex = changedIndexes[clampedFocus];

  /**
   * 重算当前对比：diff 请求由 hook 按选中版本/对比目标自动发起；这里先清空选中再在下一拍
   * 恢复，触发 diff 效果重跑。旧请求受 hook 内序号与章节代次保护，不会覆盖新结果。
   */
  function retryDiff() {
    if (!selected) return;
    const targetId = selected.id;
    setSelectedId(null);
    if (retryTimer.current !== null) window.clearTimeout(retryTimer.current);
    retryTimer.current = window.setTimeout(() => setSelectedId(targetId), 0);
  }

  function gotoIssueReview(issue: NovelReviewIssue) {
    if (navigateTo) return navigateTo({ moduleId: "review", issueId: issue.id });
    onNotice("info", "当前入口只能打开审校模块，请在轮次中选择该问题。");
    void switchModule("review");
  }

  function gotoManuscript() {
    if (chapterId && !chapters.some((chapter) => chapter.id === chapterId)) {
      onNotice("info", "所选章节已不存在，请刷新后重新选择。");
      return;
    }
    if (navigateTo && sourceTarget) {
      navigateTo({ moduleId: "manuscript", chapterId, returnTo: sourceTarget });
    } else if (openManuscriptChapter) {
      openManuscriptChapter(chapterId || null);
    } else {
      if (chapterId) onNotice("info", "当前入口只能打开正文模块，请在目录中选择当前修订的章节。");
      void switchModule("manuscript");
    }
  }

  if (loadError && !chapters.length) {
    return (
      <div className="novel-rev-shell">
        <LoadError message={loadError} onRetry={() => void loadInitial()} />
        <ProjectAnnotationPendingHistory projectId={projectId}/>
      </div>
    );
  }

  if (!data.initialLoaded) return <WorkspaceState kind="loading" title="正在读取稿件历史" />;
  if (navigationRequest?.target.moduleId === "revisions" && consumedNavigationId !== navigationRequest.id && !loadError) {
    return <WorkspaceState kind="loading" title="正在定位本章版本历史" />;
  }

  const summary = snapshot?.summary;
  const stats = diff?.stats ?? { equal: 0, added: 0, removed: 0, changed: 0 };
  const changedTotal = stats.added + stats.removed + stats.changed;
  const diffConsistent = Boolean(diff) && changedTotal === 0;
  const showDiffError = Boolean(selected) && !diff && Boolean(diffError) && !previewError;
  const diffLoading = Boolean(selected) && !diff && !showDiffError && !previewError && data.busy;
  const previewReady = Boolean(preview && selected && preview.id === selected.id);
  const impactKey = diff ? JSON.stringify([projectId, chapterId, diff.from.revisionId, diff.to.revisionId,
    diff.from.contentSha256, diff.to.contentSha256]) : null;
  const compareSnapshot = compareId ? list?.revisions.find(row => row.id === compareId) : null;
  const expectedToHash = compareId
    ? compareSnapshot?.projectId === projectId && compareSnapshot.chapterId === chapterId ? compareSnapshot.contentSha256 : null
    : list?.chapter.contentSha256;
  // Only the displayed, authoritative version pair qualifies for an automatic read.
  // Old/incomplete responses remain available for explicit analysis, never auto-trigger it.
  const autoAnalyzeImpact = Boolean(diff && list && selected && activeChapterIds.has(chapterId) &&
    !busy && !loadError && !diffError && selected.projectId === projectId && selected.chapterId === chapterId &&
    diff.from.revisionId === selected.id && diff.to.revisionId === compareId &&
    diff.from.contentSha256 === selected.contentSha256 && diff.to.contentSha256 === expectedToHash &&
    /^[0-9a-f]{64}$/i.test(diff.from.contentSha256) && /^[0-9a-f]{64}$/i.test(diff.to.contentSha256) &&
    diff.from.contentSha256 !== diff.to.contentSha256);

  function claimImpactAnalysis(): boolean {
    if (!impactKey || attemptedImpactKeys.current.has(impactKey)) return false;
    attemptedImpactKeys.current.add(impactKey);
    return true;
  }

  return (
    <div className="novel-rev-shell">
      {archived && <ArchivedBanner>项目已归档，仍可对比历史版本。恢复为进行中后可创建快照或恢复旧稿。</ArchivedBanner>}

      <header className="novel-rev-head">
        <div className="novel-rev-title-group">
          <h2>修订总览</h2>
          <p className="novel-rev-meta">
            按章节对比历史版本与当前正文；审校问题来自当前项目的审校轮次，连续性检查另有独立入口。
          </p>
        </div>
        <div className="novel-rev-head-badges">
          {chapterId && <button type="button" className="novel-btn" onClick={gotoManuscript}>
            <BookOpen size={13} /> {openManuscriptChapter ? "回正文" : "打开正文模块"}
          </button>}
          {(sourceTarget?.moduleId === "publish" || sourceTarget?.moduleId === "timeline" || sourceTarget?.moduleId === "characterArcs" || sourceTarget?.moduleId === "storyPlanning") && navigateTo && <button type="button" className="novel-btn" onClick={() => navigateTo(sourceTarget)}>
            {"progress" in sourceTarget ? "返回进度对照" : { publish: "返回试读反馈", storyPlanning: "返回大纲节点", characterArcs: "返回弧光节点", timeline: "返回叙事呈现" }[sourceTarget.moduleId]}
          </button>}
          <span className="novel-rev-badge">
            <FileClock size={12} /> {summary?.rounds ?? 0} 轮审校
          </span>
          <span className="novel-rev-badge">
            <span className="novel-rev-dot is-warn" /> {summary?.unresolved ?? 0} 未关闭
          </span>
        </div>
      </header>

      <ProjectAnnotationPendingHistory projectId={projectId}/>

      {/* 刷新失败但已有列表：保留快照行，叠加可重试提示，不伪装成「没有快照」。 */}
      {loadError && list && (
        <WorkspaceState
          kind="stale-error"
          title="快照列表刷新失败，正在显示上次加载的版本"
          hint={loadError}
          action={
            <button
              type="button"
              className="novel-btn"
              onClick={() => void loadVersions(chapterId, selectedId)}
            >
              重试
            </button>
          }
        />
      )}

      <div className="novel-rev-grid">
        <RevisionChapterDirectory projectId={projectId} chapters={chapters} volumes={volumes} chapterId={chapterId}
          onSelect={setChapterId} query={chapterQuery} onQuery={setChapterQuery} collapsedVolumes={collapsedVolumes}
          setCollapsedVolumes={setCollapsedVolumes} issueCounts={openIssueCountByChapter} />

        <div className="novel-rev-middle">
          <WorkspacePanel
            className="novel-rev-snap"
            title="快照"
            subtitle={
              chapterId
                ? `${list?.chapter.title ?? "本章"} · ${list?.revisions.length ?? 0} 个版本`
                : "选择章节后查看"
            }
            actions={
              list && list.revisions.length > 0 ? (
                <button
                  type="button"
                  className="novel-btn"
                  disabled={archived || busy || !canSnapshot}
                  onClick={() => setCreateOpen((open) => !open)}
                >
                  <Plus size={13} /> 新建快照
                </button>
              ) : undefined
            }
            bodyClassName="novel-rev-snap-scroll"
          >
            {!chapterId ? (
              <WorkspaceState
                kind="no-selection"
                density="inline"
                title="先选择章节"
                hint="快照按章节归档；在左侧选择章节后查看版本。"
              />
            ) : loadError && !list ? (
              <WorkspaceState
                kind="error"
                density="block"
                title="版本列表读取失败"
                hint={loadError}
                action={
                  <button
                    type="button"
                    className="novel-btn"
                    onClick={() => void loadVersions(chapterId)}
                  >
                    重试
                  </button>
                }
              />
            ) : !list || list.revisions.length === 0 ? (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="本章暂无快照"
                hint="创建首个快照后，即可对比与恢复。"
              />
            ) : (
              <ul className="novel-rev-snap-list">
                {list.revisions.map((revision, index) => {
                  const isLatest = index === 0;
                  const isSelected = revision.id === selectedId;
                  return (
                    <li key={revision.id} className="novel-rev-snap-item">
                      <button
                        type="button"
                        className={`novel-rev-snap-row${isSelected ? " is-selected" : ""}`}
                        aria-label={`第 ${revision.revisionNo} 版快照`}
                        aria-current={isSelected ? "true" : undefined}
                        onClick={() => setSelectedId(revision.id)}
                      >
                        <span className="novel-rev-snap-no">v{revision.revisionNo}</span>
                        <span className="novel-rev-snap-body">
                          <span className="novel-rev-snap-title">
                            {revisionSourceLabel(revision.source)}
                          </span>
                          {revision.note && (
                            <span className="novel-rev-snap-note">{revision.note}</span>
                          )}
                          <span className="novel-rev-meta">
                            {stamp(revision.createdAt)} · {revision.wordCount} 字
                          </span>
                          {revision.matchesCurrent && <span className="novel-rev-meta">与当前正文一致</span>}
                        </span>
                        {isLatest ? (
                          <span className="novel-rev-badge">
                            最新快照
                          </span>
                        ) : null}
                      </button>
                      {!isLatest && (
                        <button
                          type="button"
                          className="novel-rev-snap-del"
                          aria-label={`删除第 ${revision.revisionNo} 版快照`}
                          data-tip="删除快照"
                          disabled={archived || busy}
                          onClick={() => setDeleteTarget(revision)}
                        >
                          <Trash2 size={13} aria-hidden="true" />
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </WorkspacePanel>

          <WorkspacePanel
            className="novel-rev-rail"
            title={`审校问题（${chapterIssues.length}）`}
            actions={chapterIssues.length > 0 && (
              <button type="button" className="novel-rev-link" onClick={() => void switchModule("review")}>打开审校</button>
            )}
            toolbar={!archived && navigateTo && chapterId && chapters.some((chapter) => chapter.id === chapterId) && (
              <button type="button" className="novel-rev-link" disabled={list?.chapter.id !== chapterId || busy || previewLoading}
                onClick={() => navigateTo({ moduleId: "review", newRoundChapterId: chapterId })}>
                新建本章审校
              </button>
            )}
            bodyClassName="novel-rev-rail-body"
          >
            {chapterIssues.length === 0 ? (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="本章暂无审校问题"
                hint="其他轮次或章节的问题可在审校面板中查看与处理。"
              />
            ) : (
              <ul className="novel-rev-issue-list">
                {chapterIssues.map((issue) => (
                  <li key={issue.id}>
                    <IssueRow issue={issue} onOpen={() => gotoIssueReview(issue)} />
                  </li>
                ))}
              </ul>
            )}
          </WorkspacePanel>
        </div>

        <section className="novel-rev-main" aria-label="版本对比" ref={comparisonRef} tabIndex={-1}>
          {writeError && <p className="novel-rev-error" role="alert">{writeError}</p>}
          {restoredRevisionNo !== null && (
            <div className="novel-rev-head">
              <p className="novel-rev-meta" role="status">已恢复第 {restoredRevisionNo} 版。恢复前正文已保留为自动快照。</p>
              <button type="button" className="novel-btn" onClick={gotoManuscript}>
                <BookOpen size={13} /> {openManuscriptChapter ? "回本章继续写作" : "打开正文模块继续写作"}
              </button>
            </div>
          )}
          {loadError && !list ? (
            <p className="novel-rev-meta" role="status">
              版本列表读取失败；请在「快照」面板重试，已选的对比目标不会改动正文。
            </p>
          ) : !chapterId ? (
            <EmptyState
              size="lg"
              title="还没有可版本化的章节"
              hint="先在正文中创建章节并写入内容，再回来建立第一个快照。"
              action={
                <button type="button" className="novel-btn" onClick={gotoManuscript}>
                  <BookOpen size={13} /> 去正文写作
                </button>
              }
            />
          ) : (
            <>
              {createOpen && (
                <div className="novel-rev-create">
                  <div className="novel-rev-create-fields">
                    <Field label="快照类型">
                      <Select
                        ariaLabel="快照类型"
                        value={source}
                        options={SOURCE_OPTIONS}
                        disabled={archived || busy}
                        onChange={(value) => setSource(value as RevisionSource)}
                      />
                    </Field>
                    <Field label="快照备注" htmlFor="revision-snapshot-note" hint="可选，说明这一版定稿在哪">
                      <input
                        id="revision-snapshot-note"
                        className="novel-input"
                        value={note}
                        maxLength={1000}
                        disabled={archived || busy}
                        onChange={(event) => setNote(event.target.value)}
                        placeholder="例如：第三章冲突改完"
                      />
                    </Field>
                  </div>
                  <div className="novel-rev-create-actions">
                    <button
                      type="button"
                      className="novel-btn"
                      disabled={archived || busy || !canSnapshot}
                      onClick={() => void createSnapshot()}
                    >
                      创建快照
                    </button>
                    <button
                      type="button"
                      className="novel-btn-ghost"
                      onClick={() => setCreateOpen(false)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              )}

              {!loadError && list && list.revisions.length === 0 && !createOpen ? (
                <EmptyState
                  size="lg"
                  title="还没有历史快照"
                  hint={
                    emptyChapter
                      ? "本章还没有正文；先写正文，再回来建立第一个快照。"
                      : `为《${list.chapter.title}》建立第一个快照，之后就能对比与恢复。`
                  }
                  action={
                    emptyChapter ? (
                      <button type="button" className="novel-btn" onClick={gotoManuscript}>
                        <BookOpen size={13} /> {openManuscriptChapter ? "去正文写作" : "打开正文模块"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="novel-btn"
                        disabled={archived || busy || !canSnapshot}
                        onClick={() => setCreateOpen(true)}
                      >
                        <Plus size={13} /> 创建首个快照
                      </button>
                    )
                  }
                />
              ) : null}

              {selected && (
                <>
                  <header className="novel-rev-main-head">
                    <div className="novel-rev-title-group">
                      <h3>{chapterHeading ?? list?.chapter.title ?? "章节"}</h3>
                      <span className="novel-rev-pill">
                        历史快照 v{selected.revisionNo}
                      </span>
                    </div>
                    <div className="novel-rev-toolbar">
                      {comparisonReturn && comparisonReturn.moduleId !== "publish" && comparisonReturn.moduleId !== "timeline" && comparisonReturn.moduleId !== "characterArcs" && comparisonReturn.moduleId !== "storyPlanning" && navigateTo && <button type="button" className="novel-btn" onClick={() => navigateTo(comparisonReturn)}>
                        {{ review: "返回审校问题", continuity: "返回连续性发现", threads: "返回伏笔与线索", scenePlanning: "返回场景规划", characters: "返回人物档案", worldview: "返回世界观条目" }[comparisonReturn.moduleId]}
                      </button>}
                      <span className="novel-rev-badge" data-tip={`基准快照：${revisionLabel(selected)}`}>
                        基准：{revisionLabel(selected)}
                      </span>
                      <Select
                        ariaLabel="对比目标版本"
                        value={compareId ?? ""}
                        options={revisionOptions}
                        placeholder="当前正文"
                        disabled={busy}
                        onChange={(value) => setCompareId(value || null)}
                      />
                      <Switch
                        checked={highlightChanges}
                        onChange={setHighlightChanges}
                        label="高亮改动"
                        ariaLabel="高亮改动行"
                        disabled={busy}
                      />
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={busy || previewLoading}
                        aria-expanded={previewOpen}
                        onClick={() => void togglePreview()}
                      >
                        <FileText size={13} />{" "}
                        {previewLoading ? "读取中…" : previewOpen ? "收起全文" : "查看全文"}
                      </button>
                    </div>
                  </header>

                  {previewError && (
                    <p className="novel-rev-error" role="alert">
                      快照全文读取失败：{previewError}
                      <button
                        type="button"
                        className="novel-rev-link"
                        onClick={() => {
                          setPreviewError(null);
                          void togglePreview();
                        }}
                      >
                        重试
                      </button>
                    </p>
                  )}

                  {showDiffError ? (
                    <WorkspaceState
                      kind="error"
                      density="block"
                      title="版本差异读取失败"
                      hint={`${diffError}；差异未加载前不会判定为「没有变化」。`}
                      action={
                        <button type="button" className="novel-btn" disabled={busy} onClick={retryDiff}>
                          重试
                        </button>
                      }
                    />
                  ) : diffLoading ? (
                    <WorkspaceState
                      kind="refreshing"
                      density="block"
                      title="正在读取版本差异…"
                      hint="基准版本与对比目标确定后，行级差异在后台计算。"
                    />
                  ) : diffConsistent ? (
                    <WorkspaceState
                      kind="no-data"
                      density="block"
                      title="所选两个版本内容一致"
                      hint={diffStatsText(stats)}
                    />
                  ) : (
                    <div className="novel-rev-cards">
                      <article className="novel-rev-card" aria-label="基准版本内容">
                        <header className="novel-rev-card-head">
                          <span className="novel-rev-card-title">
                            <History size={13} aria-hidden="true" />
                            基准{" "}
                            <span className="novel-rev-ver">
                              {diff?.from.revisionNo != null ? `v${diff.from.revisionNo}` : `v${selected.revisionNo}`}
                            </span>
                          </span>
                          <span className="novel-rev-meta">
                            {revisionLabel(selected)} · {diff?.from.wordCount ?? selected.wordCount} 字
                          </span>
                        </header>
                        <div className="novel-rev-card-body">
                          {(diff?.lines ?? []).map((line, index) => {
                            if (diffView === "diff" && line.kind === "equal") return null;
                            const active = index === focusLineIndex;
                            const emphasis = highlightChanges && line.kind !== "equal";
                            return (
                              <p
                                key={`old-${line.kind}-${index}`}
                                className={`novel-rev-line is-${line.kind}${emphasis ? " is-emphasis" : ""}${active ? " is-active" : ""}`}
                              >
                                <span className="novel-rev-ln" aria-hidden="true">{line.oldLine ?? ""}</span>
                                <span className="novel-rev-line-text">
                                  {line.kind === "changed" ? <del>{line.oldText || " "}</del> : line.oldText || " "}
                                </span>
                              </p>
                            );
                          })}
                        </div>
                      </article>

                      <article className="novel-rev-card" aria-label="对比版本内容">
                        <header className="novel-rev-card-head">
                          <span className="novel-rev-card-title">
                            <History size={13} aria-hidden="true" />
                            对比{" "}
                            <span className="novel-rev-ver">
                              {diff?.to.revisionNo != null ? `v${diff.to.revisionNo}` : "当前正文"}
                            </span>
                          </span>
                          <span className="novel-rev-meta">
                            {revisionOptions.find(option => option.value === (diff?.to.revisionId ?? ""))?.label ?? diff?.to.label} · {diff?.to.wordCount ?? selected.wordCount} 字
                          </span>
                        </header>
                        <div className="novel-rev-card-body">
                          {(diff?.lines ?? []).map((line, index) => {
                            if (diffView === "diff" && line.kind === "equal") return null;
                            const active = index === focusLineIndex;
                            const emphasis = highlightChanges && line.kind !== "equal";
                            return (
                              <p
                                key={`new-${line.kind}-${index}`}
                                className={`novel-rev-line is-${line.kind}${emphasis ? " is-emphasis" : ""}${active ? " is-active" : ""}`}
                              >
                                <span className="novel-rev-ln" aria-hidden="true">{line.newLine ?? ""}</span>
                                <span className="novel-rev-line-text">
                                  {line.kind === "changed" ? <ins>{line.newText || " "}</ins> : line.newText || " "}
                                </span>
                              </p>
                            );
                          })}
                        </div>
                      </article>
                    </div>
                  )}

                  {diff && changedTotal > 0 && (
                  <div className="novel-rev-legend-row">
                    <div className="novel-rev-legend" aria-label="改动统计">
                      <span>
                        <i className="novel-rev-sw is-added" aria-hidden="true" /> 新增 {stats.added} 处
                      </span>
                      <span>
                        <i className="novel-rev-sw is-removed" aria-hidden="true" /> 删除 {stats.removed} 处
                      </span>
                      <span>
                        <i className="novel-rev-sw is-changed" aria-hidden="true" /> 修改 {stats.changed} 处
                      </span>
                    </div>
                    <div className="novel-rev-nav">
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={clampedFocus <= 0}
                        onClick={() => setFocusIndex(Math.max(0, clampedFocus - 1))}
                      >
                        ← 上一处
                      </button>
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={clampedFocus >= changedIndexes.length - 1}
                        onClick={() => setFocusIndex(Math.min(changedIndexes.length - 1, clampedFocus + 1))}
                      >
                        下一处 →
                      </button>
                      <Select
                        ariaLabel="原文显示方式"
                        value={diffView}
                        options={DIFF_VIEW_OPTIONS}
                        disabled={busy}
                        onChange={(value) => setDiffView(value as "diff" | "all")}
                      />
                    </div>
                  </div>
                  )}

                  {selected && <MaterialEvidencePanel projectId={projectId} selected={selected} currentContentSha256={list?.chapter.contentSha256 ?? ""} archived={archived} />}
                  {diff && (
                    <RevisionImpactPanel key={impactKey}
                      projectId={projectId} chapterId={chapterId} diff={diff} activeChapterIds={activeChapterIds}
                      autoAnalyze={autoAnalyzeImpact} claimAnalysis={claimImpactAnalysis}
                      onOpenChapter={id => {
                        if (activeChapterIds.has(id)) setChapterId(id);
                        else { onNotice("info", "所选章节已不在有效目录，请重新分析。"); void loadInitial(); }
                      }} />
                  )}
                  {previewOpen && previewReady && preview && (
                    <section className="novel-rev-preview-panel" aria-label="快照正文预览">
                      <header className="novel-rev-preview-head">
                        <h4>
                          第 {selected.revisionNo} 版全文（只读）
                        </h4>
                        <span className="novel-rev-meta">{selected.wordCount} 字</span>
                        <button
                          type="button"
                          className="novel-btn-ghost"
                          onClick={() => setPreviewOpen(false)}
                        >
                          收起
                        </button>
                      </header>
                      <pre className="novel-rev-preview-text">{preview.content || "（这一版没有正文）"}</pre>
                    </section>
                  )}

                  <div className="novel-rev-info">
                    <article className="novel-rev-info-card">
                      <h4>修订摘要</h4>
                      <p>
                        {selected.note || "暂无修订备注；创建快照时可填写本版修订说明。"}
                      </p>
                    </article>

                    <article className="novel-rev-info-card novel-rev-version-info">
                      <h4>版本信息</h4>
                      <ul className="novel-rev-info-list">
                        <li>
                          <span className="novel-rev-info-label">选中快照</span>
                          <span>{revisionLabel(selected)}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">快照创建</span>
                          <span>{stamp(selected.createdAt)}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">创建人</span>
                          <span>{selected.createdBy === "author" ? "作者" : selected.createdBy || "—"}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">本次对比</span>
                          <span>
                            +{stats.added} · -{stats.removed} · 修改 {stats.changed}
                          </span>
                        </li>
                      </ul>
                      <div className="novel-rev-info-actions">
                        <button
                          type="button"
                          className="novel-btn-ghost"
                          disabled={archived || busy || selected.matchesCurrent}
                          onClick={() => setRestoreTarget(selected)}
                        >
                          <RotateCcw size={13} /> 恢复到 v{selected.revisionNo}
                        </button>
                      </div>
                    </article>
                  </div>
                </>
              )}
            </>
          )}
        </section>
      </div>

      <ConfirmDialog
        open={Boolean(restoreTarget)}
        title="恢复到这个历史版本？"
        confirmLabel="恢复并保留当前正文"
        detail={
          restoreTarget
            ? `“${revisionLabel(restoreTarget.target)}”会写回当前章节。恢复前的正文会自动创建一条「恢复前自动快照」，可能改变 ${restoreTarget.impact.reviewLocationsMayChange} 条审校定位，旧版本保留。`
            : undefined
        }
        onCancel={() => setRestoreTarget(null)}
        onConfirm={() => void restore()}
      />

      <ManuscriptDeleteDialog
        preview={deleteTarget}
        busy={busy}
        navigateTo={navigateTo}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void deleteSnapshot()}
      />
    </div>
  );
}

function IssueRow({ issue, onOpen }: { issue: NovelReviewIssue; onOpen: () => void }) {
  return (
    <button type="button" className="novel-rev-issue-row" aria-label={`审校问题 ${issue.title}`} onClick={onOpen}>
      <span className={`novel-rev-sev is-${issue.severity}`}>
        {REVIEW_ISSUE_SEVERITY_LABELS[issue.severity]}
      </span>
      <span className="novel-rev-issue-body">
        <span className="novel-rev-issue-title">{issue.title}</span>
        <span className="novel-rev-meta">
          {REVIEW_ISSUE_TYPE_LABELS[issue.issueType]} · {REVIEW_ISSUE_STATUS_LABELS[issue.status]}
        </span>
        {issue.description && <span className="novel-rev-issue-desc">{issue.description}</span>}
      </span>
      <span className="novel-rev-issue-check" aria-hidden="true">
        {issue.status === "fixed" ? <Check size={13} /> : null}
      </span>
    </button>
  );
}
