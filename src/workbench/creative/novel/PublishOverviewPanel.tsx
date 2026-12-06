//! 小说「出版与交付 / 出版总览」面板。
//!
//! 诚实降级原则：
//! - 作品名 / 类型 / 字数 / 目标字数 / 最近更新 / 卷章目录与章节字数 / 版本快照 /
//!   审校轮次全部来自既有 IPC，不写示例数字；辅助维度（题材 / 审校 / 版本）读取
//!   失败时显示「读取失败」并提供局部重试，不落成空数组或 0；
//! - 章节正文经既有 `novel_chapter_get` 命令读取（复用正文工作台同一包装链路），
//!   预览区只做只读排版，不复制正文编辑器的保存/草稿逻辑；
//! - TXT 全书导出与章节版本清单走出版接口；其他格式、封面素材、渠道发布等尚无接口的能力，
//!   一律以紧凑「未接入」信息展示，不渲染可点击假按钮，不模拟进度或成品文件；
//! - 「在正文中打开本章」「新建卷·章节」走壳层导航机制跳转正文模块，不在出版页
//!   伪造读取或保存命令；
//! - 归档项目只读：保留归档横幅，所有写入口保持禁用，正文仍可浏览。
//!
//! 布局（2026-12-02 UI 治理）：作品概况在上；主体为 Master-Detail——左侧卷章目录
//! 导航辅助，右侧正文预览占据主列主要面积；出版准备清单、版本快照与未接入的导出
//! 交付能力收在主区下方的次级栏。预览区独立滚动，目录在侧栏内独立滚动。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  FileClock,
  Layers,
  Plus,
} from "lucide-react";
import {
  EmptyState,
  PageHeader,
  WorkspacePanel,
  WorkspaceState,
} from "../../../components/ui";
import WorkspaceSplit from "../../WorkspaceSplit";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelManuscriptRevisionList,
  novelOverviewStats,
  novelReviewSnapshot,
  novelStoryPlanningSnapshot,
  novelVolumeList,
} from "./ipc";
// 章节正文读取复用正文工作台既有桥接包装（`novel_chapter_get` 已在后端登记）；
// 本页不直接调用 invoke，也不在出版页重复实现正文读写服务。
import { novelChapterGet } from "../../../lib/bridge";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import type { NovelManuscriptRevision } from "./revisionsReview";
import { errorText, LoadError, ArchivedBanner } from "./shared";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { NovelTextExportPanel } from "./NovelTextExportPanel";
import "./publishOverview.css";

/** 字数本地化：千分位，与概览面板同一口径。 */
function formatCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("zh-CN");
}

/** 目标字数未设置（null / 0）时不计算完成率，避免 0 分母假百分比。 */
function completionRate(stats: NovelOverviewStats | null): number | null {
  if (!stats || !stats.targetWords || stats.targetWords <= 0) return null;
  return Math.min(100, Math.max(0, (stats.words / stats.targetWords) * 100));
}

/** 准备项四态：完成 / 待处理 / 读取失败 / 未接入，互不混用文案。 */
type ReadyState = "done" | "open" | "error" | "unavailable";

const READY_STATE_META: Record<ReadyState, { label: string; cls: string }> = {
  done: { label: "已完成", cls: "is-done" },
  open: { label: "待处理", cls: "is-open" },
  // 读取失败既不是「完成」也不是「未完成」：如实标注并给局部重试入口。
  error: { label: "读取失败", cls: "is-error" },
  // 未接入是能力缺失，不是数据为空。
  unavailable: { label: "未接入", cls: "is-pending" },
};

/**
 * 规划中的导出 / 交付目标：后端尚无对应命令，只做只读约定展示。
 * 不渲染按钮、复选框或进度条；「未接入」是能力状态，不代表当前有可导出成品。
 */
const EXPORT_TARGETS = [
  { key: "epub", label: "EPUB 电子书", desc: "适合电子阅读器与主流阅读 App" },
  { key: "pdf", label: "PDF 文档", desc: "高保真排版，适合发布与归档" },
  { key: "docx", label: "DOCX 文档", desc: "便于二次编辑与协作" },
  { key: "ebook", label: "电子书发布", desc: "EPUB / MOBI 等渠道上架" },
  { key: "docs", label: "文档交付", desc: "DOCX / PDF 对外交付" },
  { key: "serial", label: "平台连载", desc: "同步至连载平台" },
] as const;

interface VolumeSummary {
  id: string;
  title: string;
  sortOrder: number;
}

const PUBLISH_OPERATIONS = ["novel.volume", "novel.chapter", "novel.export"] as const;

export interface PublishOverviewPanelProps extends CreativeModuleProps {
  /**
   * 壳层注入：跳到正文模块并定位指定章节。
   * 未注入时退回只切到正文模块，不假装已经定位。
   */
  openManuscriptChapter?: (chapterId: string | null) => void;
}

export function PublishOverviewPanel({
  projectId,
  projectName,
  archived,
  switchModule,
  openManuscriptChapter,
}: PublishOverviewPanelProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [genre, setGenre] = useState<string[]>([]);
  const [genreError, setGenreError] = useState<string | null>(null);
  const [genreLoading, setGenreLoading] = useState(false);
  const [reviewRounds, setReviewRounds] = useState(0);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<NovelManuscriptRevision[]>([]);
  const [revisionError, setRevisionError] = useState<string | null>(null);
  const [revisionLoading, setRevisionLoading] = useState(false);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);
  const [readGeneration, setReadGeneration] = useState(0);

  // 章节正文预览：body 为 null 表示尚未取到；空串表示本章确无正文。
  const [body, setBody] = useState<string | null>(null);
  const [bodyLoading, setBodyLoading] = useState(false);
  const [bodyError, setBodyError] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [collapsedVolumes, setCollapsedVolumes] = useState<ReadonlySet<string>>(
    () => new Set<string>(),
  );

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  /** 版本列表请求代次：切章节时只接受当前章节的结果。 */
  const revisionSeqRef = useRef(0);
  /** 正文请求代次：切章节 / 切项目时只接受最新一次结果，迟到响应丢弃。 */
  const bodySeqRef = useRef(0);
  /** 是否已有旧数据：用于区分首载失败与刷新失败保留旧数据（避免把 stats 闭包进 loadAll）。 */
  const hasDataRef = useRef(false);
  const projectRef = useRef(projectId);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      revisionSeqRef.current += 1;
      bodySeqRef.current += 1;
    };
  }, []);

  /**
   * 辅助维度：题材。失败记录为「读取失败」而不是空数组，供局部重试。
   * `token` 是主加载代次；切项目/重新加载后迟到的结果一律丢弃。
   */
  const loadGenre = useCallback(
    async (token: number) => {
      setGenreLoading(true);
      setGenreError(null);
      try {
        const snapshot = await novelStoryPlanningSnapshot(projectId);
        if (!mountedRef.current || token !== seqRef.current) return;
        if (snapshot == null) {
          setGenreError("题材数据返回为空");
          return;
        }
        setGenre(snapshot.brief?.genre ?? []);
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setGenreError(errorText(error));
      } finally {
        if (mountedRef.current && token === seqRef.current) setGenreLoading(false);
      }
    },
    [projectId],
  );

  /** 辅助维度：审校轮次。失败不得显示成「0 轮审校 / 未完成」。 */
  const loadReview = useCallback(
    async (token: number) => {
      setReviewError(null);
      try {
        const snapshot = await novelReviewSnapshot(projectId);
        if (!mountedRef.current || token !== seqRef.current) return;
        if (snapshot == null) {
          setReviewError("审校数据返回为空");
          return;
        }
        setReviewRounds(snapshot.summary?.rounds ?? 0);
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setReviewError(errorText(error));
      }
    },
    [projectId],
  );

  /** 版本快照按选中章节读取；失败进入可见错误态并提供局部重试。 */
  const loadRevisions = useCallback(
    async (chapterId: string | null) => {
      const seq = ++revisionSeqRef.current;
      if (!chapterId) {
        setRevisions([]);
        setRevisionError(null);
        setRevisionLoading(false);
        return;
      }
      setRevisionLoading(true);
      setRevisionError(null);
      setRevisions([]);
      try {
        const result = await novelManuscriptRevisionList(projectId, chapterId);
        if (!mountedRef.current || seq !== revisionSeqRef.current) return;
        setRevisions(result.revisions ?? []);
      } catch (error) {
        if (!mountedRef.current || seq !== revisionSeqRef.current) return;
        setRevisions([]);
        setRevisionError(errorText(error));
      } finally {
        if (mountedRef.current && seq === revisionSeqRef.current) setRevisionLoading(false);
      }
    },
    [projectId],
  );

  /** 读取当前章节正文；切章节先清旧正文，避免上一章内容在新章闪现。 */
  const loadBody = useCallback(
    async (chapterId: string | null) => {
      const seq = ++bodySeqRef.current;
      if (!chapterId) {
        setBody(null);
        setBodyError(null);
        setBodyLoading(false);
        return;
      }
      setBodyLoading(true);
      setBodyError(null);
      setBody(null);
      try {
        const result = await novelChapterGet(chapterId);
        if (!mountedRef.current || seq !== bodySeqRef.current) return;
        setBody(result.chapter.content ?? "");
      } catch (error) {
        if (!mountedRef.current || seq !== bodySeqRef.current) return;
        setBody(null);
        setBodyError(errorText(error));
      } finally {
        if (mountedRef.current && seq === bodySeqRef.current) setBodyLoading(false);
      }
    },
    [projectId],
  );

  const loadAll = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    // 切章节快照代次随主加载作废。
    revisionSeqRef.current += 1;
    try {
      const [statsResult, volumeResult, chapterResult] = await Promise.all([
        novelOverviewStats(projectId),
        novelVolumeList(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || token !== seqRef.current) return;
      // 主统计兑现 null/undefined：按主数据失败处理，走页面级错误与重试，
      // 不用空对象冒充成功空态，也不解引用空值。
      if (statsResult == null) {
        setLoadError("项目统计返回为空");
        return;
      }
      hasDataRef.current = true;
      setStats(statsResult);
      // 分卷 / 章节清单为 null 时不覆写、不以空数组冒充成功空态；保留既有列表，避免崩溃。
      if (Array.isArray(volumeResult?.volumes)) setVolumes(volumeResult.volumes);
      if (Array.isArray(chapterResult?.chapters)) setChapters(chapterResult.chapters);
      setReadGeneration(n => n + 1);

      // 次要维度：企划题材与审校轮次失败不阻断主信息展示，但必须如实记录。
      void loadGenre(token);
      void loadReview(token);
    } catch (error) {
      if (!mountedRef.current || token !== seqRef.current) return;
      // 已有旧数据时保留旧内容，由 stale-error 提示；无旧数据才是首载失败。
      setLoadError(errorText(error));
      void loadGenre(token);
      void loadReview(token);
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, [projectId, loadGenre, loadReview]);

  // 项目切换：同步清空旧项目数据，迟到响应由代次丢弃，防止旧项目内容闪现。
  useEffect(() => {
    if (projectRef.current !== projectId) {
      projectRef.current = projectId;
      seqRef.current += 1;
      revisionSeqRef.current += 1;
      bodySeqRef.current += 1;
      hasDataRef.current = false;
      setStats(null);
      setVolumes([]);
      setChapters([]);
      setSelectedChapterId(null);
      setGenre([]);
      setGenreError(null);
      setReviewRounds(0);
      setReviewError(null);
      setRevisions([]);
      setRevisionError(null);
      setBody(null);
      setBodyError(null);
      setBodyLoading(false);
      setLoadError(null);
    }
    void loadAll();
  }, [projectId, loadAll]);
  useProjectOperationRefresh(projectId, PUBLISH_OPERATIONS, loadAll);

  // 默认选中最近编辑章节；章节列表变化后纠正失效选中。
  useEffect(() => {
    if (chapters.length === 0) {
      setSelectedChapterId(null);
      return;
    }
    setSelectedChapterId((current) => {
      if (current && chapters.some((chapter) => chapter.id === current)) return current;
      const recent = stats?.lastChapter?.chapterId;
      return chapters.find(ch => ch.id === recent)?.id ?? chapters[0].id;
    });
  }, [chapters, stats]);

  // 版本快照跟随选中章节；读取失败记录错误态，不假装「暂无版本快照」。
  useEffect(() => {
    void loadRevisions(selectedChapterId);
  }, [selectedChapterId, loadRevisions, readGeneration]);

  // 正文预览跟随选中章节；读取失败记录局部错误，目录与其他区不受影响。
  useEffect(() => {
    void loadBody(selectedChapterId);
  }, [selectedChapterId, loadBody, readGeneration]);

  const volumeMap = useMemo(() => {
    const map = new Map<string, VolumeSummary>();
    for (const volume of volumes) map.set(volume.id, volume);
    return map;
  }, [volumes]);

  const groupedChapters = useMemo(() => {
    const loose = chapters.filter(
      (chapter) => !chapter.volumeId || !volumeMap.has(chapter.volumeId),
    );
    const grouped = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => ({
        volume,
        chapters: chapters
          .filter((chapter) => chapter.volumeId === volume.id)
          .slice()
          .sort((a, b) => a.sortOrder - b.sortOrder),
      }));
    return { grouped, loose };
  }, [volumes, chapters, volumeMap]);

  const selectedChapter = useMemo(
    () => chapters.find((chapter) => chapter.id === selectedChapterId) ?? null,
    [chapters, selectedChapterId],
  );

  const selectedIndex = selectedChapter
    ? chapters.findIndex((chapter) => chapter.id === selectedChapter.id)
    : -1;

  const rate = completionRate(stats);
  const genreLabel = genre.filter(Boolean).join(" / ");

  /** 正文按行拆段；空行只作为段落间距，不渲染空段落。 */
  const bodyParagraphs = useMemo(() => {
    if (body === null) return [];
    return body
      .split(/\r?\n/)
      .map((line) => line.trimEnd())
      .filter((line) => line.trim().length > 0);
  }, [body]);

  // 基础信息完善与否来自页面实际展示的字段，不写死为「未接入」。
  const infoProvided = projectName.trim().length > 0 && genreLabel.length > 0;

  const readiness: {
    key: string;
    label: string;
    state: ReadyState;
    /** 未接入项说明为什么不可用，避免被误读成「没有数据」。 */
    note?: string;
    /** 辅助维度读取失败时的局部重试；主数据项没有。 */
    retry?: () => void;
  }[] = [
    {
      key: "info",
      label: "基础信息完善",
      state: genreError ? "error" : infoProvided && (stats?.targetWords ?? 0) > 0 ? "done" : "open",
      retry: genreError ? () => void loadGenre(seqRef.current) : undefined,
    },
    {
      key: "outline",
      label: "章节与目录编排",
      state: chapters.length > 0 ? "done" : "open",
    },
    {
      key: "body",
      label: "正文内容已有",
      state: (stats?.words ?? 0) > 0 ? "done" : "open",
    },
    {
      key: "snapshots",
      label: "存在版本快照",
      state: revisionError ? "error" : revisions.length > 0 ? "done" : "open",
      retry: revisionError ? () => void loadRevisions(selectedChapterId) : undefined,
    },
    {
      key: "review",
      label: "已有审校轮次",
      state: reviewError ? "error" : reviewRounds > 0 ? "done" : "open",
      retry: reviewError ? () => void loadReview(seqRef.current) : undefined,
    },
    {
      key: "cover",
      label: "封面与素材准备",
      state: "unavailable",
      note: "封面素材库尚未接入，暂无可用素材。",
    },
    {
      key: "preview",
      label: "排版与格式预览",
      state: "unavailable",
      note: "只汇总目录、章节字数与正文阅读预览，分页排版视图尚未接入。",
    },
    {
      key: "export",
      label: "渠道发布",
      state: "unavailable",
      note: "电子书上架和平台连载尚未接入。",
    },
  ];

  const readinessDone = readiness.filter((item) => item.state === "done").length;

  function goChapter(delta: -1 | 1) {
    if (selectedIndex < 0) return;
    const next = selectedIndex + delta;
    if (next < 0 || next >= chapters.length) return;
    setSelectedChapterId(chapters[next].id);
  }

  function toggleVolume(volumeId: string) {
    setCollapsedVolumes((prev) => {
      const next = new Set(prev);
      if (next.has(volumeId)) {
        next.delete(volumeId);
      } else {
        next.add(volumeId);
      }
      return next;
    });
  }

  /** 预览 / 新建都回到正文模块：出版页只做跳转，不复制正文读写实现。 */
  function openInManuscript(chapterId: string | null) {
    if (openManuscriptChapter) {
      openManuscriptChapter(chapterId);
      return;
    }
    void switchModule("manuscript");
  }

  const coverChar = projectName.trim().slice(0, 1) || "书";
  const hasData = stats !== null;

  return (
    <section className="novel-pub" aria-label="出版总览">
      <PageHeader
        title="出版与交付"
        subtitle="核对全书目录与正文，导出文本并查看每章的交付版本。"
        secondary={
          <button
            type="button"
            className="novel-btn novel-btn-ghost"
            onClick={() => void loadAll()}
          >
            刷新
          </button>
        }
        testId="publish-overview-header"
      />

      {archived && <ArchivedBanner />}

      {loading && !hasData ? (
        <WorkspaceState
          kind="loading"
          title="正在汇总出版信息…"
          testId="publish-loading"
        />
      ) : null}

      {loadError && !hasData ? (
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      ) : null}

      {loadError && hasData ? (
        <WorkspaceState
          kind="stale-error"
          title="更新失败，正在显示上次数据"
          hint={loadError}
          action={
            <button
              type="button"
              className="novel-btn-ghost"
              onClick={() => void loadAll()}
            >
              重试
            </button>
          }
          testId="publish-stale-error"
        />
      ) : null}

      {hasData && (
        <>
          {/* ── 顶部作品概况 ─────────────────────────────────────── */}
          <WorkspacePanel title="作品信息" testId="publish-info">
            <div className="novel-pub-info">
              <div className="novel-pub-cover" aria-hidden="true">
                <span className="novel-pub-cover-char">{coverChar}</span>
              </div>
              <dl className="novel-pub-fields">
                <div className="novel-pub-field">
                  <dt className="novel-pub-field-label">作品名称</dt>
                  <dd className="novel-pub-field-value">
                    {projectName.trim() || "未命名作品"}
                  </dd>
                </div>
                <div className="novel-pub-field">
                  <dt className="novel-pub-field-label">作品类型</dt>
                  <dd className="novel-pub-field-value">
                    {genreError ? (
                      <>
                        题材读取失败{" "}
                        <button
                          type="button"
                          className="novel-pub-link"
                          onClick={() => void loadGenre(seqRef.current)}
                        >
                          重试
                        </button>
                      </>
                    ) : genreLoading ? (
                      "正在读取…"
                    ) : (
                      genreLabel || "暂未提供"
                    )}
                  </dd>
                </div>
                <div className="novel-pub-field">
                  <dt className="novel-pub-field-label">目标字数</dt>
                  <dd className="novel-pub-field-value">
                    {stats.targetWords && stats.targetWords > 0
                      ? `约 ${formatCount(stats.targetWords)} 字`
                      : "暂未提供"}
                  </dd>
                </div>
                <div className="novel-pub-field">
                  <dt className="novel-pub-field-label">当前字数</dt>
                  <dd className="novel-pub-field-value novel-pub-field-value--strong">
                    {formatCount(stats.words)} 字
                    {rate !== null && (
                      <span className="novel-pub-rate" aria-label="目标完成率">
                        {Math.round(rate)}%
                      </span>
                    )}
                  </dd>
                </div>
                <div className="novel-pub-field">
                  <dt className="novel-pub-field-label">最近更新</dt>
                  <dd className="novel-pub-field-value">
                    {stats.lastChapter
                      ? `${stats.lastChapter.title} · ${formatLocalizedDateTime(
                          stats.lastChapter.updatedAt,
                        )}`
                      : "暂无更新记录"}
                  </dd>
                </div>
              </dl>
            </div>
          </WorkspacePanel>

          <NovelTextExportPanel key={projectId} projectId={projectId} archived={archived}
            hasChapters={chapters.length > 0} readGeneration={readGeneration} onExported={() => {
              if (projectRef.current === projectId) setReadGeneration(n => n + 1);
            }} />

          {/* ── 主体：卷章目录（左）+ 正文预览（右） ──────────────── */}
          <WorkspaceSplit
            id="novel-publish"
            sidebarLabel="卷章目录"
            defaultWidth={300}
            minWidth={240}
            maxWidth={360}
            sidebar={
              <div className="novel-pub-toc-panel">
                <header className="novel-pub-panel-head">
                  <div className="novel-pub-panel-heading">
                    <h3 className="novel-pub-panel-title">目录编排</h3>
                    <p className="novel-pub-panel-subtitle">
                      共 {volumes.length} 卷 · {chapters.length} 章 ·{" "}
                      {formatCount(stats.words)} 字
                    </p>
                  </div>
                </header>

                {chapters.length === 0 ? (
                  <EmptyState
                    framed
                    size="lg"
                    title="还没有章节"
                    hint="创建章节后，卷章目录、各章字数与正文预览会在这里显示。"
                    action={
                      <button
                        type="button"
                        className="novel-btn"
                        disabled={archived}
                        data-tip={archived ? "项目已归档，正文只读" : "打开正文模块创建章节"}
                        onClick={() => openInManuscript(null)}
                      >
                        <Plus size={13} aria-hidden="true" /> 前往正文创建章节
                      </button>
                    }
                  />
                ) : (
                  <>
                    <div className="novel-pub-toc" tabIndex={0} aria-label="卷章目录">
                      {volumes.length === 0 ? (
                        <p className="novel-pub-toc-note novel-meta">
                          尚未创建卷，章节暂列在「未分卷」下；可在正文章节列表中新建卷。
                        </p>
                      ) : null}
                      {groupedChapters.grouped.map(({ volume, chapters: volumeChapters }) => {
                        const collapsed = collapsedVolumes.has(volume.id);
                        const volumeId = `novel-pub-volume-${volume.id}`;
                        return (
                          <div key={volume.id} className="novel-pub-volume">
                            <button
                              type="button"
                              className="novel-pub-volume-head"
                              aria-expanded={!collapsed}
                              aria-controls={volumeId}
                              onClick={() => toggleVolume(volume.id)}
                            >
                              <ChevronDown
                                size={13}
                                aria-hidden="true"
                                className={`novel-pub-volume-chevron${collapsed ? " is-collapsed" : ""}`}
                              />
                              <Layers size={13} aria-hidden="true" />
                              <span className="novel-pub-volume-title">
                                {volume.title || "未命名卷"}
                              </span>
                              <span className="novel-pub-volume-meta">
                                {volumeChapters.length} 章
                              </span>
                            </button>
                            {!collapsed && (
                              <ul id={volumeId} className="novel-pub-chapter-list">
                                {volumeChapters.length === 0 ? (
                                  <li className="novel-pub-empty-note novel-meta">
                                    本卷暂无章节。
                                  </li>
                                ) : (
                                  volumeChapters.map((chapter) => (
                                    <li key={chapter.id}>
                                      <button
                                        type="button"
                                        className={`novel-pub-chapter${
                                          chapter.id === selectedChapterId ? " is-selected" : ""
                                        }`}
                                        aria-current={
                                          chapter.id === selectedChapterId ? "true" : undefined
                                        }
                                        onClick={() => setSelectedChapterId(chapter.id)}
                                      >
                                        <span className="novel-pub-chapter-title">
                                          {chapter.title}
                                        </span>
                                        <span className="novel-pub-chapter-words">
                                          {chapter.wordCount > 0
                                            ? `${formatCount(chapter.wordCount)} 字`
                                            : "未写"}
                                        </span>
                                      </button>
                                    </li>
                                  ))
                                )}
                              </ul>
                            )}
                          </div>
                        );
                      })}

                      {groupedChapters.loose.length > 0 && (
                        <div className="novel-pub-volume">
                          <header className="novel-pub-volume-head novel-pub-volume-head--static">
                            <Layers size={13} aria-hidden="true" />
                            <span className="novel-pub-volume-title">未分卷</span>
                            <span className="novel-pub-volume-meta">
                              {groupedChapters.loose.length} 章
                            </span>
                          </header>
                          <ul className="novel-pub-chapter-list">
                            {groupedChapters.loose.map((chapter) => (
                              <li key={chapter.id}>
                                <button
                                  type="button"
                                  className={`novel-pub-chapter${
                                    chapter.id === selectedChapterId ? " is-selected" : ""
                                  }`}
                                  aria-current={
                                    chapter.id === selectedChapterId ? "true" : undefined
                                  }
                                  onClick={() => setSelectedChapterId(chapter.id)}
                                >
                                  <span className="novel-pub-chapter-title">{chapter.title}</span>
                                  <span className="novel-pub-chapter-words">
                                    {chapter.wordCount > 0
                                      ? `${formatCount(chapter.wordCount)} 字`
                                      : "未写"}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>

                    <button
                      type="button"
                      className="novel-pub-add"
                      disabled={archived}
                      data-tip={
                        archived
                          ? "项目已归档，正文只读"
                          : "打开正文模块，在章节列表中新建卷或章节"
                      }
                      onClick={() => openInManuscript(null)}
                    >
                      <Plus size={14} aria-hidden="true" /> 前往正文新建卷 / 章节
                    </button>
                  </>
                )}
              </div>
            }
          >
            <section className="novel-pub-preview" aria-label="正文预览">
              <header className="novel-pub-panel-head novel-pub-preview-head">
                <div className="novel-pub-panel-heading">
                  <h3 className="novel-pub-panel-title">正文预览</h3>
                  <p className="novel-pub-panel-subtitle">
                    {selectedChapter
                      ? "只读展示当前章节正文；编辑与续写请在正文工作台进行。"
                      : "选择左侧章节后在这里阅读正文。"}
                  </p>
                </div>
                {selectedChapter && (
                  <button
                    type="button"
                    className="novel-btn-ghost"
                    onClick={() => openInManuscript(selectedChapter.id)}
                  >
                    <BookOpen size={13} aria-hidden="true" /> 在正文中打开本章
                  </button>
                )}
              </header>

              {selectedChapter ? (
                <>
                  <div className="novel-pub-preview-body">
                    <h4 className="novel-pub-preview-chapter-title">{selectedChapter.title}</h4>
                    <p className="novel-pub-preview-meta novel-meta">
                      {volumeMap.get(selectedChapter.volumeId ?? "")?.title ?? "未分卷"} ·{" "}
                      {selectedChapter.wordCount > 0
                        ? `${formatCount(selectedChapter.wordCount)} 字`
                        : "未写"}
                    </p>

                    {bodyLoading ? (
                      <WorkspaceState
                        kind="loading"
                        density="inline"
                        title="正在读取本章正文…"
                        testId="publish-body-loading"
                      />
                    ) : bodyError ? (
                      <LoadError
                        message={`正文读取失败：${bodyError}`}
                        onRetry={() => void loadBody(selectedChapter.id)}
                      />
                    ) : body !== null && bodyParagraphs.length === 0 ? (
                      <WorkspaceState
                        kind="no-data"
                        title="本章还没有正文"
                        hint="在正文工作台写下本章内容后，这里会同步展示阅读预览。"
                        action={
                          <button
                            type="button"
                            className="novel-btn"
                            onClick={() => openInManuscript(selectedChapter.id)}
                          >
                            <BookOpen size={13} aria-hidden="true" /> 前往正文写作
                          </button>
                        }
                        testId="publish-body-empty"
                      />
                    ) : body !== null ? (
                      <div
                        className="novel-pub-prose"
                        role="region"
                        aria-label="本章正文"
                        tabIndex={0}
                      >
                        {bodyParagraphs.map((paragraph, index) => (
                          <p key={index}>{paragraph}</p>
                        ))}
                      </div>
                    ) : null}
                  </div>

                  <footer className="novel-pub-preview-footer">
                    <button
                      type="button"
                      className="novel-pub-nav"
                      disabled={selectedIndex <= 0}
                      onClick={() => goChapter(-1)}
                    >
                      <ChevronLeft size={14} aria-hidden="true" /> 上一章
                    </button>
                    <span className="novel-pub-nav-meta">
                      第 {selectedIndex + 1} 章 / 共 {chapters.length} 章
                    </span>
                    <button
                      type="button"
                      className="novel-pub-nav"
                      disabled={selectedIndex < 0 || selectedIndex >= chapters.length - 1}
                      onClick={() => goChapter(1)}
                    >
                      下一章 <ChevronRight size={14} aria-hidden="true" />
                    </button>
                  </footer>
                </>
              ) : (
                <EmptyState
                  framed
                  size="lg"
                  title="暂无预览章节"
                  hint="创建章节后可在这里切换阅读章节正文；目录与字数信息来自当前作品。"
                />
              )}
            </section>
          </WorkspaceSplit>

          {/* ── 次级栏：准备清单 / 版本快照 / 未接入的导出交付 ─────── */}
          <div className="novel-pub-secondary">
            <WorkspacePanel
              title="出版准备进度"
              subtitle={`已接入数据项 ${readinessDone} / ${readiness.length} 完成；「未接入」为能力缺失，不代表数据为空。`}
              testId="publish-readiness"
            >
              <ul className="novel-pub-readiness">
                {readiness.map((item) => {
                  const meta = READY_STATE_META[item.state];
                  const Icon =
                    item.state === "done"
                      ? CheckCircle2
                      : item.state === "error"
                        ? CircleAlert
                        : Circle;
                  return (
                    <li key={item.key} className={`novel-pub-ready ${meta.cls}`}>
                      <Icon size={15} className="novel-pub-ready-icon" aria-hidden="true" />
                      <span className="novel-pub-ready-label">{item.label}</span>
                      <span className="novel-pub-ready-state">{meta.label}</span>
                      {item.retry && (
                        <button type="button" className="novel-pub-link" onClick={item.retry}>
                          重试
                        </button>
                      )}
                      {item.note ? (
                        <span className="novel-pub-ready-note">{item.note}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </WorkspacePanel>

            <WorkspacePanel
              title="版本管理"
              subtitle="按当前选中章节列出已有快照；历史正文请在修订与审校页查看。"
              testId="publish-versions"
            >
              {revisionError ? (
                <LoadError
                  message={`版本快照读取失败：${revisionError}`}
                  onRetry={() => void loadRevisions(selectedChapterId)}
                />
              ) : revisionLoading ? (
                <WorkspaceState
                  kind="loading"
                  density="inline"
                  title="正在读取版本快照…"
                  testId="publish-revisions-loading"
                />
              ) : revisions.length === 0 ? (
                <EmptyState
                  framed
                  size="sm"
                  title="暂无版本快照"
                  hint="在修订与审校页为章节创建快照后，历史版本会在这里列出。"
                />
              ) : (
                <ul className="novel-pub-revisions">
                  {revisions.map((revision, index) => {
                    const isCurrent = revision.matchesCurrent || index === 0;
                    return (
                      <li key={revision.id} className="novel-pub-revision">
                        <FileClock size={15} aria-hidden="true" />
                        <div className="novel-pub-revision-main">
                          <div className="novel-pub-revision-title-row">
                            <span className="novel-pub-revision-title">
                              v{revision.revisionNo}
                              {revision.note ? ` · ${revision.note}` : ""}
                            </span>
                            {isCurrent && <span className="novel-pub-badge">当前</span>}
                          </div>
                          <p className="novel-pub-revision-meta novel-meta">
                            {formatLocalizedDateTime(revision.createdAt)} ·{" "}
                            {formatCount(revision.wordCount)} 字
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </WorkspacePanel>

            <WorkspacePanel title="其他格式与渠道" testId="publish-formats">
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="以下格式和发布渠道尚未接入"
                testId="publish-export-unavailable"
              />
              <ul className="novel-pub-targets">
                {EXPORT_TARGETS.map((target) => (
                  <li key={target.key} className="novel-pub-target">
                    <span className="novel-pub-target-text">
                      <span className="novel-pub-target-title">{target.label}</span>
                      <span className="novel-pub-target-desc">{target.desc}</span>
                    </span>
                    <span className="novel-pub-tag">未接入</span>
                  </li>
                ))}
              </ul>
            </WorkspacePanel>
          </div>
        </>
      )}
    </section>
  );
}
