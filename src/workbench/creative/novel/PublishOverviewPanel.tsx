//! 小说「出版与交付 / 出版总览」面板。
//!
//! 诚实降级原则：
//! - 作品名 / 类型 / 字数 / 目标字数 / 最近更新 / 卷章目录与章节字数 / 版本快照 /
//!   审校轮次全部来自既有 IPC，不写示例数字；辅助维度（题材 / 审校 / 版本）读取
//!   失败时显示「读取失败」并提供局部重试，不落成空数组或 0；
//! - 格式导出、批量导出、封面素材、发布与交付、版本「查看全部」等尚无接口的入口，
//!   一律禁用并标注「未接入」，不渲染可点击的假按钮；
//! - 「正文预览 / 新建卷·章节」本身已有实现：跳转到正文模块（预览同时定位章节），
//!   不在出版页伪造读取或保存命令；
//! - 归档项目只读：保留归档横幅，所有写入口保持禁用。
//!
//! 布局（2026-11-29 UI 治理）：排版预览是主区域，占主列全部剩余宽度；作品信息、
//! 目录编排、出版准备进度收在左侧工具列（目录独立滚动）；格式导出 / 出版方案 /
//! 发布与交付 / 版本管理作为预览下方的操作区，不再与预览抢横向空间。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  Eye,
  File,
  FileClock,
  FileText,
  FileType,
  Globe,
  Layers,
  Monitor,
  PackageOpen,
  Plus,
  Square,
  UploadCloud,
} from "lucide-react";
import { EmptyState, PageHeader, WorkspacePanel } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelManuscriptRevisionList,
  novelOverviewStats,
  novelReviewSnapshot,
  novelStoryPlanningSnapshot,
  novelVolumeList,
} from "./ipc";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import type { NovelManuscriptRevision } from "./revisionsReview";
import { errorText, LoadError, ArchivedBanner } from "./shared";
import { formatLocalizedDateTime } from "../../../i18n/format";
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

const FORMAT_OPTIONS = [
  {
    key: "epub",
    label: "EPUB 电子书",
    desc: "适合电子阅读器与主流阅读 App",
    icon: BookOpen,
  },
  {
    key: "pdf",
    label: "PDF 文档",
    desc: "高保真排版，适合发布与归档",
    icon: FileText,
  },
  {
    key: "docx",
    label: "DOCX 文档",
    desc: "便于二次编辑与协作",
    icon: FileType,
  },
  {
    key: "txt",
    label: "TXT 文本",
    desc: "纯文本格式，体积小、兼容性高",
    icon: File,
  },
] as const;

const SCHEME_OPTIONS = [
  { key: "ebook", title: "电子书发布", sub: "EPUB / MOBI", icon: BookOpen },
  { key: "docs", title: "文档交付", sub: "DOCX / PDF", icon: FileText },
  { key: "serial", title: "平台连载", sub: "同步发布", icon: Globe },
] as const;

interface VolumeSummary {
  id: string;
  title: string;
  sortOrder: number;
}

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

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  /** 版本列表请求代次：切章节时只接受当前章节的结果。 */
  const revisionSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
      revisionSeqRef.current += 1;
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

  const loadAll = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    // 切项目 / 重试先清空旧数据：失败时不能把上一个项目的数据留在新项目页。
    revisionSeqRef.current += 1;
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
    try {
      const [statsResult, volumeResult, chapterResult] = await Promise.all([
        novelOverviewStats(projectId),
        novelVolumeList(projectId),
        novelChapterList(projectId),
      ]);
      if (!mountedRef.current || token !== seqRef.current) return;
      setStats(statsResult);
      setVolumes(volumeResult.volumes ?? []);
      setChapters(chapterResult.chapters ?? []);

      // 次要维度：企划题材与审校轮次失败不阻断主信息展示，但必须如实记录。
      void loadGenre(token);
      void loadReview(token);
    } catch (error) {
      if (!mountedRef.current || token !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, [projectId, loadGenre, loadReview]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // 默认选中最近编辑章节；章节列表变化后纠正失效选中。
  useEffect(() => {
    if (chapters.length === 0) {
      setSelectedChapterId(null);
      return;
    }
    setSelectedChapterId((current) => {
      if (current && chapters.some((chapter) => chapter.id === current)) return current;
      return stats?.lastChapter?.chapterId ?? chapters[0].id;
    });
  }, [chapters, stats]);

  // 版本快照跟随选中章节；读取失败记录错误态，不假装「暂无版本快照」。
  useEffect(() => {
    void loadRevisions(selectedChapterId);
  }, [selectedChapterId, loadRevisions]);

  const volumeMap = useMemo(() => {
    const map = new Map<string, VolumeSummary>();
    for (const volume of volumes) map.set(volume.id, volume);
    return map;
  }, [volumes]);

  const groupedChapters = useMemo(() => {
    const loose = chapters.filter((chapter) => !chapter.volumeId || !volumeMap.has(chapter.volumeId));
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
      note: "只汇总目录与章节字数，排版视图尚未接入。",
    },
    {
      key: "export",
      label: "导出与发布准备",
      state: "unavailable",
      note: "导出与发布接口尚未接入。",
    },
  ];

  const readinessDone = readiness.filter((item) => item.state === "done").length;

  function goChapter(delta: -1 | 1) {
    if (selectedIndex < 0) return;
    const next = selectedIndex + delta;
    if (next < 0 || next >= chapters.length) return;
    setSelectedChapterId(chapters[next].id);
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

  return (
    <section className="novel-pub" aria-label="出版总览">
      <PageHeader
        title="出版与交付"
        subtitle="完成作品的编排、排版、导出与发布，生成可阅读和可交付的正式版本。"
        testId="publish-overview-header"
      />

      {archived && <ArchivedBanner />}

      {loading && !stats ? (
        <p className="novel-pub-loading novel-meta">正在汇总出版信息…</p>
      ) : null}

      {loadError && !stats ? (
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      ) : null}

      {stats && !loadError ? (
        <div className="novel-pub-grid">
          {/* ── 左工具列：作品信息 / 目录编排 / 出版准备进度 ─────────── */}
          <div className="novel-pub-col novel-pub-col--tools">
            <WorkspacePanel title="作品信息" testId="publish-info">
              <div className="novel-pub-info">
                <div className="novel-pub-cover" aria-hidden="true">
                  <span className="novel-pub-cover-char">{coverChar}</span>
                </div>
                <dl className="novel-pub-fields">
                  <div className="novel-pub-field">
                    <dt className="novel-pub-field-label">作品名称</dt>
                    <dd className="novel-pub-field-value">{projectName.trim() || "未命名作品"}</dd>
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

            <section className="novel-pub-panel novel-pub-toc-panel" aria-label="目录编排">
              <header className="novel-pub-panel-head">
                <div className="novel-pub-panel-heading">
                  <h3 className="novel-pub-panel-title">目录编排</h3>
                  <p className="novel-pub-panel-subtitle">
                    共 {volumes.length} 卷 · {chapters.length} 章 · {formatCount(stats.words)} 字
                  </p>
                </div>
              </header>

              {chapters.length === 0 ? (
                <EmptyState
                  framed
                  size="lg"
                  title="还没有章节"
                  hint="创建章节后，卷章目录、各章字数与版本快照会在这里显示。"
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
                    {groupedChapters.grouped.map(({ volume, chapters: volumeChapters }) => (
                      <div key={volume.id} className="novel-pub-volume">
                        <header className="novel-pub-volume-head">
                          <Layers size={13} aria-hidden="true" />
                          <span className="novel-pub-volume-title">{volume.title || "未命名卷"}</span>
                          <span className="novel-pub-volume-meta">
                            {volumeChapters.length} 章
                          </span>
                        </header>
                        {volumeChapters.length === 0 ? (
                          <p className="novel-pub-empty-note novel-meta">本卷暂无章节。</p>
                        ) : (
                          <ul className="novel-pub-chapter-list">
                            {volumeChapters.map((chapter) => (
                              <li key={chapter.id}>
                                <button
                                  type="button"
                                  className={`novel-pub-chapter${
                                    chapter.id === selectedChapterId ? " is-selected" : ""
                                  }`}
                                  aria-current={chapter.id === selectedChapterId ? "true" : undefined}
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
                        )}
                      </div>
                    ))}

                    {groupedChapters.loose.length > 0 ? (
                      <div className="novel-pub-volume">
                        <header className="novel-pub-volume-head">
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
                                aria-current={chapter.id === selectedChapterId ? "true" : undefined}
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
                    ) : null}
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
            </section>

            <WorkspacePanel
              title="出版准备进度"
              subtitle={`已接入数据项 ${readinessDone} / ${readiness.length} 完成；「未接入」为能力缺失，不代表数据为空。`}
              testId="publish-readiness"
            >
              <ul className="novel-pub-readiness">
                {readiness.map((item) => {
                  const meta = READY_STATE_META[item.state];
                  const Icon =
                    item.state === "done" ? CheckCircle2 : item.state === "error" ? CircleAlert : Circle;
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
          </div>

          {/* ── 主区：排版预览 + 下方操作区 ─────────────────────────── */}
          <div className="novel-pub-col novel-pub-col--main">
            <section className="novel-pub-panel novel-pub-preview" aria-label="排版预览">
              <header className="novel-pub-panel-head novel-pub-preview-head">
                <div className="novel-pub-panel-heading">
                  <h3 className="novel-pub-panel-title">排版预览</h3>
                  <p className="novel-pub-panel-subtitle">
                    当前章节的标题、卷属与字数概览；正文渲染请在正文工作台查看。
                  </p>
                </div>
                <div className="novel-pub-preview-tools">
                  <span className="novel-pub-view-tabs" role="group" aria-label="预览视图">
                    <button
                      type="button"
                      className="novel-pub-view is-active"
                      disabled
                      data-tip="阅读视图尚未接入"
                    >
                      <Eye size={13} aria-hidden="true" /> 阅读视图
                    </button>
                    <button
                      type="button"
                      className="novel-pub-view"
                      disabled
                      data-tip="排版视图尚未接入"
                    >
                      <Monitor size={13} aria-hidden="true" /> 排版视图
                    </button>
                  </span>
                  <span className="novel-pub-tool-icons">
                    <button
                      type="button"
                      className="novel-pub-icon-btn"
                      disabled
                      aria-label="适配宽度：未接入"
                      data-tip="适配宽度尚未接入"
                    >
                      <Monitor size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="novel-pub-icon-btn"
                      disabled
                      aria-label="分页预览：未接入"
                      data-tip="分页预览尚未接入"
                    >
                      <Square size={14} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="novel-pub-icon-btn"
                      disabled
                      aria-label="导出预览：未接入"
                      data-tip="导出预览尚未接入"
                    >
                      <PackageOpen size={14} aria-hidden="true" />
                    </button>
                  </span>
                </div>
              </header>

              {selectedChapter ? (
                <>
                  <div className="novel-pub-preview-body">
                    <h4 className="novel-pub-preview-chapter-title">
                      {selectedChapter.title}
                    </h4>
                    <p className="novel-pub-preview-meta novel-meta">
                      {volumeMap.get(selectedChapter.volumeId ?? "")?.title ?? "未分卷"} ·{" "}
                      {selectedChapter.wordCount > 0
                        ? `${formatCount(selectedChapter.wordCount)} 字`
                        : "未写"}
                    </p>
                    <EmptyState
                      framed
                      title="正文预览请在正文工作台查看"
                      hint="这里只汇总目录与字数；打开正文可直接定位到本章阅读和编辑。"
                      action={
                        <button
                          type="button"
                          className="novel-btn"
                          onClick={() => openInManuscript(selectedChapter.id)}
                        >
                          <BookOpen size={13} aria-hidden="true" /> 在正文中打开本章
                        </button>
                      }
                    />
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
                  hint="创建章节后可在这里切换查看章节标题与字数信息。"
                />
              )}
            </section>

            <div className="novel-pub-actions">
              <WorkspacePanel
                title="格式导出"
                actions={
                  <button
                    type="button"
                    className="novel-pub-link"
                    disabled
                    data-tip="批量导出尚未接入"
                  >
                    批量导出 <span className="novel-pub-tag">未接入</span>
                  </button>
                }
                testId="publish-formats"
              >
                <ul className="novel-pub-formats">
                  {FORMAT_OPTIONS.map((format) => {
                    const Icon = format.icon;
                    return (
                      <li key={format.key} className="novel-pub-format">
                        <label className="novel-pub-format-label">
                          <input type="checkbox" disabled aria-label={`${format.label}：未接入`} />
                          <Icon size={16} aria-hidden="true" />
                          <span className="novel-pub-format-text">
                            <span className="novel-pub-format-title">{format.label}</span>
                            <span className="novel-pub-format-desc">{format.desc}</span>
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <button
                  type="button"
                  className="novel-pub-export-btn"
                  disabled
                  data-tip="导出选中格式尚未接入"
                >
                  <FileClock size={15} aria-hidden="true" /> 导出选中格式
                  <span className="novel-pub-tag">未接入</span>
                </button>
              </WorkspacePanel>

              <WorkspacePanel title="出版方案" testId="publish-schemes">
                <div className="novel-pub-schemes">
                  {SCHEME_OPTIONS.map((scheme) => {
                    const Icon = scheme.icon;
                    return (
                      <button
                        key={scheme.key}
                        type="button"
                        className="novel-pub-scheme"
                        disabled
                        aria-label={`${scheme.title}：未接入`}
                        data-tip="该发布渠道尚未接入"
                      >
                        <Icon size={18} aria-hidden="true" />
                        <span className="novel-pub-scheme-title">{scheme.title}</span>
                        <span className="novel-pub-scheme-sub">{scheme.sub}</span>
                        <span className="novel-pub-tag">未接入</span>
                      </button>
                    );
                  })}
                </div>
              </WorkspacePanel>

              <WorkspacePanel title="发布与交付" testId="publish-delivery">
                <div className="novel-pub-publish">
                  <button
                    type="button"
                    className="novel-pub-publish-btn"
                    disabled
                    data-tip="导出成品尚未接入"
                  >
                    <UploadCloud size={18} aria-hidden="true" />
                    <span>导出成品</span>
                    <span className="novel-pub-tag">未接入</span>
                  </button>
                  <button
                    type="button"
                    className="novel-pub-publish-btn"
                    disabled
                    data-tip="准备发布尚未接入"
                  >
                    <Globe size={18} aria-hidden="true" />
                    <span>准备发布</span>
                    <span className="novel-pub-tag">平台 / 内部交付</span>
                  </button>
                </div>
              </WorkspacePanel>

              <WorkspacePanel
                title="版本管理"
                actions={
                  <button
                    type="button"
                    className="novel-pub-link"
                    disabled
                    data-tip="查看全部版本尚未接入"
                  >
                    查看全部 <span className="novel-pub-tag">未接入</span>
                  </button>
                }
                testId="publish-versions"
              >
                {revisionError ? (
                  <LoadError
                    message={`版本快照读取失败：${revisionError}`}
                    onRetry={() => void loadRevisions(selectedChapterId)}
                  />
                ) : revisionLoading ? (
                  <p className="novel-meta">正在读取版本快照…</p>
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
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
