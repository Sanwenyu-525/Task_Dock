//! 小说 Phase 4「修订总览」模块。
//!
//! 三栏关系：章节列表 → 本章快照列表 → 快照内容/diff（主体）。快照列表与本章审校
//! 问题同在第二栏，diff 是唯一的主视觉。
//!
//! 总览入口聚合三块真实能力：
//! - 章节/卷树：来自 `novelChapterList` / `novelVolumeList`，问题计数来自审校快照；
//! - 版本对比：历史快照 vs 另一个历史版本或当前正文（行级 LCS，后端计算）；
//! - 审校问题栏：只渲染绑定到本章的真实问题，跨模块处理入口走 `switchModule("review")`。
//!
//! 版本 = 当前正文的不可变历史副本，不参与编辑；恢复前自动保留当前正文，哈希不符拒绝覆盖。
//! 快照正文只在按需预览时经 `novelManuscriptRevisionGet` 读取；删除只对非最新快照开放。
//! 归档项目只读；快照、恢复等写入口在归档态置灰并说明原因。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  Select,
  Switch,
  WorkspacePanel,
  WorkspaceState,
  type SelectOption,
} from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import type { NovelChapterSummary } from "./types";
import {
  novelChapterList,
  novelManuscriptRevisionCreate,
  novelManuscriptRevisionDelete,
  novelManuscriptRevisionDiff,
  novelManuscriptRevisionGet,
  novelManuscriptRevisionList,
  novelManuscriptRevisionRestore,
  novelReviewSnapshot,
  novelVolumeList,
} from "./ipc";
import type {
  NovelManuscriptRevision,
  NovelManuscriptRevisionList,
  NovelReviewIssue,
  NovelReviewSnapshot,
  NovelRevisionDiff,
  RevisionSource,
} from "./revisionsReview";
import {
  REVISION_SOURCES,
  REVISION_SOURCE_LABELS,
  REVIEW_ISSUE_SEVERITY_LABELS,
  REVIEW_ISSUE_STATUS_LABELS,
  REVIEW_ISSUE_TYPE_LABELS,
  issueIsOpen,
  revisionLabel,
  revisionSourceLabel,
} from "./revisionsReview";
import { ArchivedBanner, Field, LoadError, errorText } from "./shared";
import "./revisionOverview.css";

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

export function RevisionPanel({ projectId, archived, onNotice, switchModule }: CreativeModuleProps) {
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string }>>([]);
  const [snapshot, setSnapshot] = useState<NovelReviewSnapshot | null>(null);
  const [chapterId, setChapterId] = useState("");
  const [list, setList] = useState<NovelManuscriptRevisionList | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [compareId, setCompareId] = useState<string | null>(null);
  const [diff, setDiff] = useState<NovelRevisionDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [source, setSource] = useState<RevisionSource>("manual");
  const [note, setNote] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<NovelManuscriptRevision | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<NovelManuscriptRevision | null>(null);

  // 本地展示态：改动高亮开关、差异定位下标、创建快照表单展开、卷树折叠集合。
  const [highlightChanges, setHighlightChanges] = useState(true);
  const [diffView, setDiffView] = useState<"diff" | "all">("diff");
  const [focusIndex, setFocusIndex] = useState(0);
  const [createOpen, setCreateOpen] = useState(false);
  const [collapsedVolumes, setCollapsedVolumes] = useState<Set<string>>(new Set());

  // 快照全文预览：按需读取、按版本缓存；切换版本立即收起，避免显示旧版本正文。
  const [preview, setPreview] = useState<{ id: string; content: string } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const previewSeqRef = useRef(0);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  /** diff 请求代次独立于版本列表：切换章节时不能把列表请求当成 diff 的新代次。 */
  const diffSeqRef = useRef(0);
  /** 首屏（章节 / 卷 / 审校快照）请求代次：重试时只接受最新一次结果。 */
  const initialSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      initialSeqRef.current += 1;
      previewSeqRef.current += 1;
      diffSeqRef.current += 1;
    };
  }, []);

  /**
   * 首屏并行拉取章节、卷与审校快照；不遍历章节正文。
   *
   * 错误页的重试必须复用这一整套加载：只重试 `loadVersions` 时 chapterId 仍为空，
   * 会直接 return，用户永远走不出错误页。
   */
  const loadInitial = useCallback(async () => {
    const seq = ++initialSeqRef.current;
    try {
      const [chapterResult, volumeResult, reviewResult] = await Promise.all([
        novelChapterList(projectId),
        novelVolumeList(projectId),
        novelReviewSnapshot(projectId),
      ]);
      if (!mountedRef.current || seq !== initialSeqRef.current) return;
      setChapters(chapterResult.chapters);
      setVolumes(volumeResult.volumes.map((volume) => ({ id: volume.id, title: volume.title })));
      setSnapshot(reviewResult);
      setChapterId((current) => {
        if (current && chapterResult.chapters.some((chapter) => chapter.id === current)) {
          return current;
        }
        return chapterResult.chapters[0]?.id ?? "";
      });
      // 成功后才清除错误：重试期间保留错误页与重试入口，不闪成假空态。
      setLoadError(null);
    } catch (error) {
      if (!mountedRef.current || seq !== initialSeqRef.current) return;
      setLoadError(errorText(error));
    }
  }, [projectId]);

  // 项目变化：旧项目的章节、快照与版本选择不得留在新项目页。
  useEffect(() => {
    // 作废上一个项目仍在途的首屏请求。
    initialSeqRef.current += 1;
    setChapters([]);
    setVolumes([]);
    setSnapshot(null);
    setChapterId("");
    setList(null);
    setSelectedId(null);
    setCompareId(null);
    setDiff(null);
    setLoadError(null);
    setPreview(null);
    setPreviewOpen(false);
    setPreviewError(null);
  }, [projectId]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  async function loadVersions(chapter: string, keepId: string | null = null) {
    if (!chapter) {
      setList(null);
      setSelectedId(null);
      setDiff(null);
      return;
    }
    const seq = ++seqRef.current;
    try {
      const result = await novelManuscriptRevisionList(projectId, chapter);
      if (!mountedRef.current || seq !== seqRef.current) return;
      setList(result);
      setLoadError(null);
      const exists = keepId && result.revisions.some((revision) => revision.id === keepId);
      setSelectedId(exists ? keepId : (result.revisions[0]?.id ?? null));
    } catch (error) {
      if (!mountedRef.current || seq !== seqRef.current) return;
      // 同一章节刷新失败时保留已有快照列表；切到另一章节失败则清空，
      // 避免把上一章的版本行显示在新章节标题下。错误本身可重试。
      setLoadError(errorText(error));
      setList((current) => (current && current.chapter.id === chapter ? current : null));
    }
  }

  useEffect(() => {
    setCompareId(null);
    setDiff(null);
    setSelectedId(null);
    setFocusIndex(0);
    setCreateOpen(false);
    void loadVersions(chapterId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chapterId]);

  useEffect(() => {
    if (!selectedId || !chapterId) {
      setDiff(null);
      // 没有可对比版本时不能把上一版 diff 的 busy 留在页面上。
      setBusy(false);
      return;
    }
    let cancelled = false;
    const seq = ++diffSeqRef.current;
    setBusy(true);
    novelManuscriptRevisionDiff(projectId, chapterId, selectedId, compareId)
      .then((revisionDiff) => {
        if (cancelled || !mountedRef.current || seq !== diffSeqRef.current) return;
        setDiff(revisionDiff);
      })
      .catch((error) => {
        if (!cancelled && mountedRef.current && seq === diffSeqRef.current) {
          setActionError(errorText(error));
          setDiff(null);
        }
      })
      .finally(() => {
        if (!cancelled && mountedRef.current && seq === diffSeqRef.current) setBusy(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, chapterId, selectedId, compareId]);

  // 切换选中版本：作废在途预览并收起全文面板，避免标签与内容指向不同版本。
  useEffect(() => {
    previewSeqRef.current += 1;
    setPreviewOpen(false);
    setPreviewError(null);
    setPreviewLoading(false);
  }, [selectedId]);

  const revisionOptions = useMemo(
    () =>
      (list?.revisions ?? []).map((revision) => ({
        value: revision.id,
        label: revisionLabel(revision),
      })),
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

  const volumeGroups = useMemo(() => groupByVolume(chapters, volumes), [chapters, volumes]);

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

  async function createSnapshot() {
    if (!chapterId) return;
    setBusy(true);
    setActionError(null);
    try {
      const saved = await novelManuscriptRevisionCreate(projectId, chapterId, { source, note });
      await loadVersions(chapterId, saved.id);
      setNote("");
      setCreateOpen(false);
      onNotice("ok", `已创建第 ${saved.revisionNo} 版快照`);
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function restore() {
    if (!restoreTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      const result = await novelManuscriptRevisionRestore(
        projectId,
        restoreTarget.id,
        list?.chapter.contentSha256 ?? "",
      );
      setRestoreTarget(null);
      await loadVersions(chapterId, restoreTarget.id);
      onNotice(
        "ok",
        `已恢复第 ${result.restoredFromRevisionNo} 版；恢复前正文已保存为自动快照`,
      );
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function deleteSnapshot() {
    if (!deleteTarget) return;
    setBusy(true);
    setActionError(null);
    try {
      await novelManuscriptRevisionDelete(projectId, deleteTarget.id);
      const keepId = selectedId === deleteTarget.id ? null : selectedId;
      setDeleteTarget(null);
      await loadVersions(chapterId, keepId);
      onNotice("ok", `已删除第 ${deleteTarget.revisionNo} 版快照`);
    } catch (error) {
      const message = errorText(error);
      setActionError(message);
      onNotice("error", message);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  /**
   * 全文预览：首次读取后按版本缓存；再次展开不再请求。
   * 只读展示快照正文，不进入编辑态，也不改变当前 diff 选择。
   */
  async function togglePreview() {
    if (!selected) return;
    if (previewOpen) {
      setPreviewOpen(false);
      return;
    }
    if (preview && preview.id === selected.id) {
      setPreviewOpen(true);
      return;
    }
    const targetId = selected.id;
    const seq = ++previewSeqRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const detail = await novelManuscriptRevisionGet(projectId, targetId);
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      setPreview({ id: detail.id, content: detail.content });
      setPreviewOpen(true);
    } catch (error) {
      if (!mountedRef.current || seq !== previewSeqRef.current) return;
      setPreviewError(errorText(error));
    } finally {
      if (mountedRef.current && seq === previewSeqRef.current) setPreviewLoading(false);
    }
  }

  function gotoIssueReview() {
    if (switchModule) void switchModule("review");
  }

  function gotoManuscript() {
    if (switchModule) void switchModule("manuscript");
  }

  if (loadError && !chapters.length) {
    return (
      <div className="novel-rev-shell">
        <LoadError message={loadError} onRetry={() => void loadInitial()} />
      </div>
    );
  }

  const summary = snapshot?.summary;
  const stats = diff?.stats ?? { equal: 0, added: 0, removed: 0, changed: 0 };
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
          bodyClassName="novel-rev-tree-body"
        >
          {volumeGroups.length === 0 ? (
            <WorkspaceState
              kind="no-data"
              density="inline"
              title="还没有章节"
              hint="先在正文写作中创建章节，快照会按章节归档。"
            />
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
                hint="在右侧建立第一个快照，之后就能对比与恢复。"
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
                          <span className="novel-rev-meta">
                            {stamp(revision.createdAt)} · {revision.wordCount} 字
                          </span>
                        </span>
                        {isLatest ? (
                          <span className="novel-rev-badge">
                            {revision.matchesCurrent ? "当前" : "最新"}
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
                <button type="button" className="novel-rev-link" onClick={gotoIssueReview}>
                  全部处理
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
                    <IssueRow issue={issue} onOpen={gotoIssueReview} />
                  </li>
                ))}
              </ul>
            )}
          </WorkspacePanel>
        </div>

        <section className="novel-rev-main" aria-label="版本对比">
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
                    <Field label="快照备注" hint="可选，说明这一版定稿在哪">
                      <input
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
                  {actionError && <p className="novel-rev-error">{actionError}</p>}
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
                        <BookOpen size={13} /> 去正文写作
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
                        {selected.matchesCurrent ? "当前正文" : "历史版本"}
                      </span>
                    </div>
                    <div className="novel-rev-toolbar">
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

                  <div className="novel-rev-cards">
                    <article className="novel-rev-card" aria-label="原版本内容">
                      <header className="novel-rev-card-head">
                        <span className="novel-rev-card-title">
                          <History size={13} aria-hidden="true" />
                          原版本 <span className="novel-rev-ver">v{selected.revisionNo}</span>
                        </span>
                        <span className="novel-rev-meta">
                          {stamp(selected.createdAt)} · {selected.wordCount} 字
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
                              {line.kind === "changed" ? <del>{line.oldText || " "}</del> : line.oldText || " "}
                            </p>
                          );
                        })}
                      </div>
                    </article>

                    <article className="novel-rev-card" aria-label="修订版内容">
                      <header className="novel-rev-card-head">
                        <span className="novel-rev-card-title">
                          <History size={13} aria-hidden="true" />
                          修订版{" "}
                          <span className="novel-rev-ver">
                            {diff?.to.revisionNo != null ? `v${diff.to.revisionNo}` : "当前"}
                          </span>
                          {diff && diff.to.revisionId == null && (
                            <span className="novel-rev-badge is-accent">当前</span>
                          )}
                        </span>
                        <span className="novel-rev-meta">
                          {diff?.to.wordCount ?? selected.wordCount} 字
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
                              {line.kind === "changed" ? <ins>{line.newText || " "}</ins> : line.newText || " "}
                            </p>
                          );
                        })}
                      </div>
                    </article>
                  </div>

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
                          <span className="novel-rev-info-label">当前版本</span>
                          <span>{diff?.to.label ?? revisionLabel(selected)}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">上次修改</span>
                          <span>{stamp(selected.createdAt)}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">修改人</span>
                          <span>{selected.createdBy || "—"}</span>
                        </li>
                        <li>
                          <span className="novel-rev-info-label">累计修改</span>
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
            ? `“${revisionLabel(restoreTarget)}”会写回当前章节；恢复前的正文会自动创建一条「恢复前自动快照」，旧版本不会被删除。`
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
            ? `“${revisionLabel(deleteTarget)}”会从本章版本列表删除；正文、最新快照与审校问题不受影响。最新快照作为对照基线不可删除。`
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
