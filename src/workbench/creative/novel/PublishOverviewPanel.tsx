//! 小说「出版与交付 / 出版总览」面板。
//!
//! 诚实降级原则：
//! - 作品名 / 类型 / 字数 / 目标字数 / 卷章目录与章节字数 / 版本快照 / 审校轮次
//!   全部来自既有 IPC，不写示例数字；
//! - 格式导出、批量导出、封面素材、发布与交付、版本「查看全部」等尚无接口的入口，
//!   一律禁用并标注「未接入」，不渲染可点击的假按钮；
//! - 章节正文在小说模块 IPC 层没有正文读取包装，预览区显示「暂未提供正文预览」，
//!   不生成假段落；
//! - 归档项目只读：保留归档横幅，所有写入口保持禁用。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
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
  Eye,
} from "lucide-react";
import { EmptyState } from "../../../components/ui";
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

type ReadyState = "done" | "open" | "pending";

const READY_STATE_META: Record<ReadyState, { label: string; cls: string }> = {
  done: { label: "已完成", cls: "is-done" },
  open: { label: "未完成", cls: "is-open" },
  pending: { label: "未接入", cls: "is-pending" },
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

export function PublishOverviewPanel({
  projectId,
  projectName,
  archived,
  onNotice,
}: CreativeModuleProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [volumes, setVolumes] = useState<VolumeSummary[]>([]);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [genre, setGenre] = useState<string[]>([]);
  const [reviewRounds, setReviewRounds] = useState(0);
  const [revisions, setRevisions] = useState<NovelManuscriptRevision[]>([]);
  const [selectedChapterId, setSelectedChapterId] = useState<string | null>(null);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const seqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const loadAll = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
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

      // 次要维度：企划题材与审校轮次失败不阻断主信息展示。
      void novelStoryPlanningSnapshot(projectId)
        .then((snapshot) => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setGenre(snapshot.brief?.genre ?? []);
        })
        .catch(() => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setGenre([]);
        });
      void novelReviewSnapshot(projectId)
        .then((snapshot) => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setReviewRounds(snapshot.summary?.rounds ?? 0);
        })
        .catch(() => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setReviewRounds(0);
        });
    } catch (error) {
      if (!mountedRef.current || token !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, [projectId]);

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

  // 版本快照按选中章节读取；失败给提示并置空，不假装有历史版本。
  useEffect(() => {
    if (!selectedChapterId) {
      setRevisions([]);
      return;
    }
    let cancelled = false;
    void novelManuscriptRevisionList(projectId, selectedChapterId)
      .then((result) => {
        if (cancelled) return;
        setRevisions(result.revisions ?? []);
      })
      .catch((error) => {
        if (cancelled) return;
        setRevisions([]);
        onNotice("error", `版本快照读取失败：${errorText(error)}`);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, selectedChapterId, onNotice]);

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

  const readiness: { key: string; label: string; state: ReadyState }[] = [
    { key: "info", label: "基础信息完善", state: "pending" },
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
      state: revisions.length > 0 ? "done" : "open",
    },
    {
      key: "review",
      label: "已有审校轮次",
      state: reviewRounds > 0 ? "done" : "open",
    },
    { key: "cover", label: "封面与素材准备", state: "pending" },
    { key: "preview", label: "排版与格式预览", state: "pending" },
    { key: "export", label: "导出与发布准备", state: "pending" },
  ];

  function goChapter(delta: -1 | 1) {
    if (selectedIndex < 0) return;
    const next = selectedIndex + delta;
    if (next < 0 || next >= chapters.length) return;
    setSelectedChapterId(chapters[next].id);
  }

  const coverChar = projectName.trim().slice(0, 1) || "书";

  return (
    <section className="novel-pub" aria-label="出版总览">
      <header className="novel-pub-head">
        <div className="novel-pub-head-text">
          <h2 className="novel-pub-title">出版与交付</h2>
          <p className="novel-pub-subtitle">
            完成作品的编排、排版、导出与发布，生成可阅读和可交付的正式版本。
          </p>
        </div>
      </header>

      {archived && <ArchivedBanner />}

      {loading && !stats ? (
        <p className="novel-pub-loading novel-meta">正在汇总出版信息…</p>
      ) : null}

      {loadError && !stats ? (
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      ) : null}

      {stats && !loadError ? (
        <div className="novel-pub-grid">
          {/* ── 左列：作品信息 ─────────────────────────────────────── */}
          <div className="novel-pub-col novel-pub-col--info">
            <article className="novel-pub-card" aria-label="作品信息">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">作品信息</h3>
              </header>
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
                    <dd className="novel-pub-field-value">{genreLabel || "暂未提供"}</dd>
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
                    <dt className="novel-pub-field-label">创作状态</dt>
                    <dd className="novel-pub-field-value">暂未提供</dd>
                  </div>
                </dl>
              </div>
            </article>

            <article className="novel-pub-card" aria-label="出版准备进度">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">出版准备进度</h3>
                <span className="novel-pub-card-hint">仅汇总已接入的数据项</span>
              </header>
              <ul className="novel-pub-readiness">
                {readiness.map((item) => {
                  const meta = READY_STATE_META[item.state];
                  const Icon = item.state === "done" ? CheckCircle2 : Circle;
                  return (
                    <li key={item.key} className={`novel-pub-ready ${meta.cls}`}>
                      <Icon size={15} className="novel-pub-ready-icon" aria-hidden="true" />
                      <span className="novel-pub-ready-label">{item.label}</span>
                      <span className="novel-pub-ready-state">{meta.label}</span>
                    </li>
                  );
                })}
              </ul>
            </article>

            <article className="novel-pub-card" aria-label="出版方案">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">出版方案</h3>
              </header>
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
                      title="该发布渠道尚未接入"
                    >
                      <Icon size={18} aria-hidden="true" />
                      <span className="novel-pub-scheme-title">{scheme.title}</span>
                      <span className="novel-pub-scheme-sub">{scheme.sub}</span>
                      <span className="novel-pub-tag">未接入</span>
                    </button>
                  );
                })}
              </div>
            </article>
          </div>

          {/* ── 中左列：目录编排 ───────────────────────────────────── */}
          <div className="novel-pub-col novel-pub-col--toc">
            <article className="novel-pub-card" aria-label="目录编排">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">目录编排</h3>
                <span className="novel-pub-summary">
                  共 {volumes.length} 卷 · {chapters.length} 章 · {formatCount(stats.words)} 字
                </span>
              </header>

              {chapters.length === 0 ? (
                <EmptyState
                  framed
                  title="还没有章节"
                  hint="创建章节后，卷章目录与各章字数会在这里显示。"
                />
              ) : (
                <div className="novel-pub-toc">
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
              )}

              <button
                type="button"
                className="novel-pub-add"
                disabled
                title="新建卷/章节尚未接入"
              >
                <Plus size={14} aria-hidden="true" /> 新建卷 / 章节
                <span className="novel-pub-tag">未接入</span>
              </button>
            </article>
          </div>

          {/* ── 中右列：排版预览 ────────────────────────────────────── */}
          <div className="novel-pub-col novel-pub-col--preview">
            <article className="novel-pub-card novel-pub-preview" aria-label="排版预览">
              <header className="novel-pub-card-head novel-pub-preview-head">
                <h3 className="novel-pub-card-title">排版预览</h3>
                <div className="novel-pub-preview-tools">
                  <span className="novel-pub-view-tabs" role="group" aria-label="预览视图">
                    <button type="button" className="novel-pub-view is-active" disabled>
                      <Eye size={13} aria-hidden="true" /> 阅读视图
                    </button>
                    <button type="button" className="novel-pub-view" disabled>
                      <Monitor size={13} aria-hidden="true" /> 排版视图
                    </button>
                  </span>
                  <span className="novel-pub-tool-icons" aria-hidden="true">
                    <button type="button" className="novel-pub-icon-btn" disabled>
                      <Monitor size={14} />
                    </button>
                    <button type="button" className="novel-pub-icon-btn" disabled>
                      <Square size={14} />
                    </button>
                    <button type="button" className="novel-pub-icon-btn" disabled>
                      <PackageOpen size={14} />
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
                      title="暂未提供正文预览"
                      hint="未接入章节正文读取接口，不展示占位段落。"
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
                  title="暂无预览章节"
                  hint="创建章节后可在这里切换查看章节标题与字数信息。"
                />
              )}
            </article>
          </div>

          {/* ── 右列：格式导出 / 版本 / 发布 ────────────────────────── */}
          <div className="novel-pub-col novel-pub-col--export">
            <article className="novel-pub-card" aria-label="格式导出">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">格式导出</h3>
                <button type="button" className="novel-pub-link" disabled title="批量导出尚未接入">
                  批量导出 <span className="novel-pub-tag">未接入</span>
                </button>
              </header>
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
                title="导出选中格式尚未接入"
              >
                <FileClock size={15} aria-hidden="true" /> 导出选中格式
                <span className="novel-pub-tag">未接入</span>
              </button>
            </article>

            <article className="novel-pub-card" aria-label="版本管理">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">版本管理</h3>
                <button type="button" className="novel-pub-link" disabled title="查看全部版本尚未接入">
                  查看全部 <span className="novel-pub-tag">未接入</span>
                </button>
              </header>
              {revisions.length === 0 ? (
                <EmptyState
                  framed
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
            </article>

            <article className="novel-pub-card" aria-label="发布与交付">
              <header className="novel-pub-card-head">
                <h3 className="novel-pub-card-title">发布与交付</h3>
              </header>
              <div className="novel-pub-publish">
                <button type="button" className="novel-pub-publish-btn" disabled title="导出成品尚未接入">
                  <UploadCloud size={18} aria-hidden="true" />
                  <span>导出成品</span>
                  <span className="novel-pub-tag">未接入</span>
                </button>
                <button type="button" className="novel-pub-publish-btn" disabled title="准备发布尚未接入">
                  <Globe size={18} aria-hidden="true" />
                  <span>准备发布</span>
                  <span className="novel-pub-tag">平台 / 内部交付</span>
                </button>
              </div>
            </article>
          </div>
        </div>
      ) : null}
    </section>
  );
}
