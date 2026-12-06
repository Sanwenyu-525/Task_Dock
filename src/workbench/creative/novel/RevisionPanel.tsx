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
  ChevronRight,
  Circle,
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
  SearchField,
  Select,
  Switch,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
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
import { useRevisionActions } from "./useRevisionActions";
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

interface VolumeGroup {
  volumeId: string | null;
  title: string;
  chapters: NovelChapterSummary[];
}

/** 章节按卷归组；卷对象缺失时明确落到「未分卷」，不猜测标题。 */
function groupByVolume(
  chapters: NovelChapterSummary[],
  volumes: Array<{ id: string; title: string }>,
): VolumeGroup[] {
  const titleOf = new Map(volumes.map((volume) => [volume.id, volume.title]));
  const groups = new Map<string | null, VolumeGroup>();
  for (const chapter of chapters) {
    const key = chapter.volumeId;
    const existing = groups.get(key);
    if (existing) {
      existing.chapters.push(chapter);
    } else {
      groups.set(key, {
        volumeId: key,
        title: key ? (titleOf.get(key) ?? "未分卷") : "未分卷",
        chapters: [chapter],
      });
    }
  }
  return [...groups.values()];
}

export interface RevisionPanelProps extends CreativeModuleProps {
  openManuscriptChapter?: (chapterId: string | null) => void;
}

export function RevisionPanel({ projectId, archived, onNotice, switchModule, navigateTo, openManuscriptChapter,
  navigationRequest, onNavigationConsumed }: RevisionPanelProps) {
  const data = useRevisionData(projectId);
  const actions = useRevisionActions({ projectId, archived, onNotice }, data);
  const { chapters, volumes, snapshot, chapterId, list, selectedId, compareId, diff, loadError,
    preview, previewOpen, previewLoading, previewError, setChapterId, setSelectedId, setCompareId,
    setPreviewError, setPreviewOpen, loadInitial, loadVersions, togglePreview } = data;
  const { source, note, createOpen, restoreTarget, deleteTarget, setSource, setNote, setCreateOpen,
    setRestoreTarget, setDeleteTarget, restoredRevisionNo, createSnapshot, restore, deleteSnapshot } = actions;
  const busy = data.busy || actions.busy;
  /** 写操作失败提示（创建/恢复/删除）；diff 失败由 data.actionError 单独承担，二者不混用。 */
  const writeError = actions.actionError;
  const diffError = data.actionError;
  const [highlightChanges, setHighlightChanges] = useState(true);
  const [diffView, setDiffView] = useState<"diff" | "all">("diff");
  const [focusIndex, setFocusIndex] = useState(0);
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());
  const [chapterQuery, setChapterQuery] = useState("");
  const [consumedNavigationId, setConsumedNavigationId] = useState<string | null>(null);
  const retryTimer = useRef<number | null>(null);
  useEffect(() => { setFocusIndex(0); }, [chapterId]);
  useEffect(() => { setCollapsedVolumes(new Set()); setChapterQuery(""); }, [projectId]);
  useEffect(() => () => { if (retryTimer.current !== null) window.clearTimeout(retryTimer.current); }, []);
  useProjectOperationRefresh(projectId, REVISION_OPERATION_KINDS, () => { void data.reload(); },
    busy || createOpen || Boolean(restoreTarget) || Boolean(deleteTarget) || !data.initialLoaded);

  useEffect(() => {
    const request = navigationRequest;
    if (!request || request.target.moduleId !== "revisions" || consumedNavigationId === request.id) return;
    const consume = () => { setConsumedNavigationId(request.id); onNavigationConsumed?.(request.id); };
    if (Date.now() - request.createdAt >= 20_000) {
      onNotice("info", "章节版本定位请求已过期，请从正文重新打开。");
      consume(); return;
    }
    if (!data.initialLoaded || loadError) return;
    if (createOpen || restoreTarget || deleteTarget || actions.busy) {
      onNotice("info", "当前快照操作已保留，请先完成或取消，再重新打开目标章节。");
      consume(); return;
    }
    const targetChapterId = request.target.chapterId;
    const chapter = chapters.find((row) => row.id === targetChapterId && row.projectId === projectId);
    if (chapter) {
      setChapterQuery(""); setCollapsedVolumes(new Set()); setChapterId(chapter.id); setCompareId(null);
    } else onNotice("info", "目标章节已不存在或不属于当前项目，无法查看版本。");
    consume();
  }, [navigationRequest, consumedNavigationId, data.initialLoaded, loadError, createOpen, restoreTarget,
    deleteTarget, actions.busy, chapters, projectId, setChapterId, setCompareId, onNotice, onNavigationConsumed]);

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

  const query = chapterQuery.trim().toLowerCase();
  const filteredChapters = useMemo(
    () => (query ? chapters.filter((chapter) => chapter.title.toLowerCase().includes(query)) : chapters),
    [chapters, query],
  );
  const volumeGroups = useMemo(() => groupByVolume(filteredChapters, volumes), [filteredChapters, volumes]);

  /** 差异行下标（仅非 equal），用于上一处/下一处定位。 */
  const changedIndexes = useMemo(
    () => (diff?.lines ?? []).map((_, index) => index).filter((index) => diff?.lines[index].kind !== "equal"),
    [diff],
  );
  const clampedFocus = Math.min(focusIndex, Math.max(changedIndexes.length - 1, 0));
  const focusLineIndex = changedIndexes[clampedFocus];

  function toggleVolume(volumeKey: string) {
    setCollapsedVolumes((prev) => {
      const next = new Set(prev);
      if (next.has(volumeKey)) next.delete(volumeKey);
      else next.add(volumeKey);
      return next;
    });
  }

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

  function gotoIssueReview(issue?: NovelReviewIssue) {
    if (issue && navigateTo) {
      navigateTo({ moduleId: "review", issueId: issue.id });
      return;
    }
    if (issue) onNotice("info", "当前入口只能打开审校模块，请在轮次中选择该问题。");
    void switchModule("review");
  }

  function gotoManuscript() {
    if (chapterId && !chapters.some((chapter) => chapter.id === chapterId)) {
      onNotice("info", "所选章节已不存在，请刷新后重新选择。");
      return;
    }
    if (openManuscriptChapter) {
      openManuscriptChapter(chapterId || null);
      return;
    }
    if (chapterId) onNotice("info", "当前入口只能打开正文模块，请在目录中选择当前修订的章节。");
    void switchModule("manuscript");
  }

  if (loadError && !chapters.length) {
    return (
      <div className="novel-rev-shell">
        <LoadError message={loadError} onRetry={() => void loadInitial()} />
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

  return (
    <div className="novel-rev-shell">
      {archived && <ArchivedBanner />}

      <header className="novel-rev-head">
        <div className="novel-rev-title-group">
          <h2>修订总览</h2>
          <p className="novel-rev-meta">
            按章节对比历史版本与当前正文；审校问题来自当前项目的审校轮次，连续性检查另有独立入口。
          </p>
        </div>
        <div className="novel-rev-head-badges">
          {chapterId && (
            <button type="button" className="novel-btn" onClick={gotoManuscript}>
              <BookOpen size={13} /> {openManuscriptChapter ? "回正文" : "打开正文模块"}
            </button>
          )}
          <span className="novel-rev-badge">
            <FileClock size={12} /> {summary?.rounds ?? 0} 轮审校
          </span>
          <span className="novel-rev-badge">
            <span className="novel-rev-dot is-warn" /> {summary?.unresolved ?? 0} 未关闭
          </span>
        </div>
      </header>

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
        <WorkspacePanel
          className="novel-rev-tree"
          title="章节列表"
          subtitle="按卷归组；选中章节查看本章快照"
          toolbar={
            <SearchField
              value={chapterQuery}
              onChange={setChapterQuery}
              ariaLabel="搜索章节"
              placeholder="搜索章节标题"
              size="compact"
            />
          }
          bodyClassName="novel-rev-tree-body"
        >
          {volumeGroups.length === 0 ? (
            chapters.length === 0 ? (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="还没有章节"
                hint="先在正文写作中创建章节，快照会按章节归档。"
              />
            ) : (
              <WorkspaceState
                kind="no-results"
                density="inline"
                title="没有匹配的章节"
                hint={`搜索「${chapterQuery.trim()}」未命中章节标题。`}
                action={
                  <button type="button" className="novel-rev-link" onClick={() => setChapterQuery("")}>
                    清空搜索
                  </button>
                }
              />
            )
          ) : (
            <ul className="novel-rev-tree-list">
              {volumeGroups.map((group) => {
                const volumeKey = group.volumeId ?? "none";
                const collapsed = collapsedVolumes.has(volumeKey);
                return (
                  <li key={volumeKey}>
                    <button
                      type="button"
                      className="novel-rev-vol-row"
                      aria-expanded={!collapsed}
                      onClick={() => toggleVolume(volumeKey)}
                    >
                      <ChevronRight size={13} className="novel-rev-chev" />
                      <span className="novel-rev-vol-title">{group.title}</span>
                      <span className="novel-rev-count">{group.chapters.length} 章</span>
                    </button>
                    {!collapsed && (
                      <ul className="novel-rev-vol-chapters">
                        {group.chapters.map((chapter) => {
                          const issues = openIssueCountByChapter.get(chapter.id) ?? 0;
                          const isSelected = chapter.id === chapterId;
                          return (
                            <li key={chapter.id}>
                              <button
                                type="button"
                                className={`novel-rev-chapter-row${isSelected ? " is-selected" : ""}`}
                                aria-label={chapter.title}
                                aria-current={isSelected ? "true" : undefined}
                                onClick={() => setChapterId(chapter.id)}
                              >
                                <span className="novel-rev-row-icon" aria-hidden="true">
                                  {chapter.wordCount > 0 ? <Check size={12} /> : <Circle size={12} />}
                                </span>
                                <span className="novel-rev-chapter-body">
                                  <span className="novel-rev-chapter-title">{chapter.title}</span>
                                  {issues > 0 && (
                                    <span className="novel-rev-meta">{issues} 个问题</span>
                                  )}
                                </span>
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </WorkspacePanel>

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
            actions={
              chapterIssues.length > 0 ? (
                <button type="button" className="novel-rev-link" onClick={() => gotoIssueReview()}>
                  打开审校
                </button>
              ) : undefined
            }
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

        <section className="novel-rev-main" aria-label="版本对比">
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
                      <h3>
                        {list?.chapter.title ??
                          chapters.find((chapter) => chapter.id === chapterId)?.title ??
                          "章节"}
                      </h3>
                      <span className="novel-rev-pill">
                        历史快照 v{selected.revisionNo}
                      </span>
                    </div>
                    <div className="novel-rev-toolbar">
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
                            {diff?.from.label ?? revisionLabel(selected)} · {diff?.from.wordCount ?? selected.wordCount} 字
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
                            {diff?.to.label ?? "当前正文"} · {diff?.to.wordCount ?? selected.wordCount} 字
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
                        onClick={() => setFocusIndex((current) => Math.max(0, current - 1))}
                      >
                        ← 上一处
                      </button>
                      <button
                        type="button"
                        className="novel-btn-ghost"
                        disabled={clampedFocus >= changedIndexes.length - 1}
                        onClick={() =>
                          setFocusIndex((current) => Math.min(changedIndexes.length - 1, current + 1))
                        }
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
                          <span>{selected.createdBy || "—"}</span>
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

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        danger
        title="删除这个历史快照？"
        confirmLabel="删除快照"
        detail={
          deleteTarget
            ? `“${revisionLabel(deleteTarget.target)}”会从本章版本列表删除，解除 ${deleteTarget.impact.reviewReferencesCleared} 条审校引用。正文、最新快照、审校问题与证据保留。`
            : undefined
        }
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
