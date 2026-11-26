//! 小说项目概览（第四轮视觉重构）：把「这本书写到哪了」组织成工作台首页。
//!
//! 数据口径：
//! - 统计仍来自 `novel_overview_stats`（后端整表聚合），章节/分卷明细来自既有
//!   `novel_chapter_list` / `novel_volume_list`，前端不遍历正文；
//! - 「近 7 天更新」是**有保存的章节及其当前字数**，不是按日增量（本地没有该历史）；
//! - 未设置全书目标时不显示完成率，避免用 0 当分母算出假的 100%；
//! - 写作节奏按章节 `updatedAt` 落在哪一天分桶，只说明「那天有保存的章节」，不冒充新增字数；
//! - 异步纪律：项目作用域 + 独立请求序号，切项目后旧响应不得写回；
//! - 只对 `kind = novel` 的项目渲染（由 `ProjectWorkspacePanel` 决定挂载位置）。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  CalendarDays,
  ChevronRight,
  Clock3,
  FileText,
  Layers3,
  Loader2,
  MapPin,
  PenLine,
  RefreshCw,
  Target,
  Users,
} from "lucide-react";

import { errorText } from "./shared";
import { novelChapterList, novelOverviewStats, novelProjectGoalSave, novelVolumeList } from "./ipc";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import {
  formatLocalizedDateTime,
  formatLocalizedRelative,
} from "../../../i18n/format";
import "./novelOverview.css";

const MAX_TARGET_WORDS = 50_000_000;

function formatCount(value: number): string {
  return value.toLocaleString("zh-CN");
}

/** 字数：不足一万写原始数字，超过后折算「万字」（概览卡片空间有限）。 */
function formatWords(value: number): string {
  if (value >= 10_000) {
    return `${(value / 10_000).toFixed(value >= 1_000_000 ? 0 : 1)} 万字`;
  }
  return `${formatCount(value)} 字`;
}

function parseDate(value: string): Date | null {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function sameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

const WEEKDAY_LABELS = ["日", "一", "二", "三", "四", "五", "六"];

export interface NovelOverviewSummaryProps {
  projectId: string;
  projectName?: string;
  archived: boolean;
  /** 「继续写这一章 / 开始写作」由外层切到正文模块。 */
  onOpenManuscript: (chapterId?: string) => void;
  /** 概览里的「人物管理 / 世界观设定」入口；由外层统一走模块切换。 */
  onOpenModule?: (moduleId: "characters" | "worldview") => void;
}

export function NovelOverviewSummary({
  projectId,
  projectName,
  archived,
  onOpenManuscript,
  onOpenModule,
}: NovelOverviewSummaryProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [volumes, setVolumes] = useState<Array<{ id: string; title: string; sortOrder: number }>>([]);
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [targetInput, setTargetInput] = useState("");
  const [goalError, setGoalError] = useState<string | null>(null);
  const [savingGoal, setSavingGoal] = useState(false);

  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const seqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 卸载即作废在途请求，避免 setState 打到已卸载组件。
      seqRef.current += 1;
      detailSeqRef.current += 1;
    };
  }, []);

  const load = useCallback(async (targetProject: string) => {
    const token = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await novelOverviewStats(targetProject);
      if (!mountedRef.current || token !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setStats(result);
    } catch (cause) {
      if (!mountedRef.current || token !== seqRef.current || projectRef.current !== targetProject) {
        return;
      }
      // 失败时保留上一次的统计（不把「读取失败」显示成「0 章 0 字」）。
      setError(errorText(cause));
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, []);

  /**
   * 章节 / 分卷明细只服务「最近章节、写作节奏、大纲」三块；失败时统计仍可正常显示，
   * 不把整页降级成错误态。
   */
  const loadDetails = useCallback(async (targetProject: string) => {
    const token = ++detailSeqRef.current;
    setDetailLoading(true);
    try {
      const [chapterResult, volumeResult] = await Promise.all([
        novelChapterList(targetProject),
        novelVolumeList(targetProject),
      ]);
      if (!mountedRef.current || token !== detailSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setChapters(chapterResult.chapters ?? []);
      setVolumes(
        (volumeResult.volumes ?? []).map((volume) => ({
          id: volume.id,
          title: volume.title,
          sortOrder: volume.sortOrder,
        })),
      );
      setDetailError(null);
    } catch (cause) {
      if (!mountedRef.current || token !== detailSeqRef.current || projectRef.current !== targetProject) {
        return;
      }
      setDetailError(errorText(cause));
    } finally {
      if (mountedRef.current && token === detailSeqRef.current) setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    // 切项目：立即丢掉旧项目的统计与明细，避免一帧旧数据。
    setStats(null);
    setChapters([]);
    setVolumes([]);
    setEditing(false);
    setGoalError(null);
    setDetailError(null);
    void load(projectId);
    void loadDetails(projectId);
  }, [load, loadDetails, projectId]);

  const targetWords = stats?.targetWords ?? null;
  const rate = useMemo(() => {
    if (!stats || !targetWords || targetWords <= 0) return null;
    return (stats.words / targetWords) * 100;
  }, [stats, targetWords]);

  const lastChapter = stats?.lastChapter ?? null;

  const recentChapters = useMemo(() => {
    const rows = chapters
      .slice()
      .sort((a, b) => {
        const at = parseDate(a.updatedAt)?.getTime() ?? 0;
        const bt = parseDate(b.updatedAt)?.getTime() ?? 0;
        return bt - at;
      })
      .slice(0, 4);
    if (rows.length > 0 || !lastChapter) return rows;
    return [
      {
        id: lastChapter.chapterId,
        projectId,
        volumeId: null,
        title: lastChapter.title,
        wordCount: lastChapter.wordCount,
        sortOrder: 0,
        createdAt: lastChapter.updatedAt,
        updatedAt: lastChapter.updatedAt,
      },
    ];
  }, [chapters, lastChapter, projectId]);

  const volumeRows = useMemo(() => {
    const rows = volumes
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((volume) => {
        const owned = chapters.filter((chapter) => chapter.volumeId === volume.id);
        const words = owned.reduce((sum, chapter) => sum + chapter.wordCount, 0);
        return { ...volume, chapters: owned.length, words };
      });
    const loose = chapters.filter((chapter) => chapter.volumeId === null);
    if (loose.length > 0) {
      rows.push({
        id: "unfiled",
        title: "未分卷",
        sortOrder: 9999,
        chapters: loose.length,
        words: loose.reduce((sum, chapter) => sum + chapter.wordCount, 0),
      });
    }
    return rows;
  }, [chapters, volumes]);

  const weekly = useMemo(() => {
    const now = new Date();
    const days = Array.from({ length: 7 }, (_, index) => {
      const date = new Date(now);
      date.setHours(0, 0, 0, 0);
      date.setDate(date.getDate() - (6 - index));
      return {
        date,
        label: WEEKDAY_LABELS[date.getDay()],
        chapters: 0,
        words: 0,
      };
    });
    for (const chapter of chapters) {
      const date = parseDate(chapter.updatedAt);
      if (!date) continue;
      const bucket = days.find((day) => sameDay(day.date, date));
      if (!bucket) continue;
      bucket.chapters += 1;
      bucket.words += chapter.wordCount;
    }
    const max = Math.max(1, ...days.map((day) => day.chapters));
    return { days, max, totalChapters: days.reduce((sum, day) => sum + day.chapters, 0) };
  }, [chapters]);

  async function saveGoal(nextTarget: number) {
    setSavingGoal(true);
    setGoalError(null);
    const targetProject = projectRef.current;
    try {
      await novelProjectGoalSave(targetProject, nextTarget);
      if (!mountedRef.current || projectRef.current !== targetProject) return;
      setEditing(false);
      setTargetInput("");
      await load(targetProject);
    } catch (cause) {
      if (!mountedRef.current) return;
      setGoalError(errorText(cause));
    } finally {
      if (mountedRef.current) setSavingGoal(false);
    }
  }

  function beginEdit() {
    setEditing(true);
    setGoalError(null);
    setTargetInput(targetWords ? String(targetWords) : "");
  }

  function submitGoal() {
    // 只接受「字」为单位的原始数字；空值等同取消。
    const raw = targetInput.trim();
    if (!raw) {
      setGoalError("请输入目标字数（1 ~ 5000 万），或点「取消」");
      return;
    }
    if (!/^\d+$/.test(raw)) {
      setGoalError("目标字数必须是整数（单位：字）");
      return;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TARGET_WORDS) {
      setGoalError("目标字数需在 1 ~ 5000 万之间");
      return;
    }
    void saveGoal(value);
  }

  const emptyBook = stats !== null && stats.chapters === 0;

  return (
    <section className="novel-dashboard" aria-label="小说工作台概览">
      {/* ── 继续创作 hero ─────────────────────────────────────────── */}
      <div className="novel-dash-hero">
        <span className="novel-dash-hero-icon" aria-hidden="true">
          <PenLine size={20} />
        </span>
        <div className="novel-dash-hero-main">
          <div className="novel-dash-hero-kicker">继续创作</div>
          <h2 className="novel-dash-hero-title">
            {projectName ? `《${projectName}》` : "这本书"}
          </h2>
          <p className="novel-dash-hero-meta">
            {lastChapter ? (
              <>
                {lastChapter.volumeTitle ? `${lastChapter.volumeTitle} / ` : ""}
                {lastChapter.title}
                <span className="novel-dash-dot" aria-hidden="true">·</span>
                {formatLocalizedRelative(lastChapter.updatedAt)}
                {rate !== null && targetWords ? (
                  <>
                    <span className="novel-dash-dot" aria-hidden="true">·</span>
                    全书 {rate.toFixed(1)}%
                  </>
                ) : null}
              </>
            ) : (
              "还没有章节，从第一章开始。"
            )}
          </p>
        </div>
        <div className="novel-dash-hero-actions">
          <button
            type="button"
            className="ws-btn ws-btn-primary novel-dash-primary"
            onClick={() => {
              if (lastChapter) onOpenManuscript(lastChapter.chapterId);
              else onOpenManuscript();
            }}
          >
            <BookOpen size={13} />
            {lastChapter ? "继续写作" : "开始写作"}
          </button>
          <button
            type="button"
            className="ws-btn novel-dash-secondary"
            onClick={() => {
              if (lastChapter) onOpenManuscript(lastChapter.chapterId);
              else onOpenManuscript();
            }}
          >
            <FileText size={13} /> 打开最新章节
          </button>
        </div>
      </div>

      {error && (
        <div className="novel-dash-error" role="alert">
          <span>小说统计读取失败：{error}</span>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            onClick={() => {
              void load(projectRef.current);
              void loadDetails(projectRef.current);
            }}
          >
            重试
          </button>
        </div>
      )}

      {!stats && !error && (
        <div className="novel-dash-loading">
          <Loader2 size={13} className="ws-spin" /> 正在汇总全书数据…
        </div>
      )}

      {stats && (
        <>
          {/* ── 指标条 ───────────────────────────────────────────── */}
          <div className="novel-metric-row" aria-label="全书数据摘要">
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="accent" aria-hidden="true"><PenLine size={16} /></span>
              <div>
                <strong>{formatCount(stats.words)}</strong>
                <span>总字数</span>
                <small>{stats.recentWords > 0 ? `近 7 天 ${formatWords(stats.recentWords)}` : "尚无本周更新"}</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="violet" aria-hidden="true"><Layers3 size={16} /></span>
              <div>
                <strong>{formatCount(stats.chapters)}</strong>
                <span>章节</span>
                <small>{stats.recentChapters > 0 ? `近 7 天 ${stats.recentChapters} 章` : "还没有保存记录"}</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="blue" aria-hidden="true"><BookOpen size={16} /></span>
              <div>
                <strong>{formatCount(stats.volumes)}</strong>
                <span>分卷</span>
                <small>{volumeRows.length > 0 ? `${volumeRows.filter((v) => v.chapters > 0).length} 卷已有章节` : "尚未分卷"}</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="cyan" aria-hidden="true"><Users size={16} /></span>
              <div>
                <strong>{formatCount(stats.characters)}</strong>
                <span>人物</span>
                <small>主要人物档案</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="green" aria-hidden="true"><MapPin size={16} /></span>
              <div>
                <strong>{formatCount(stats.locations)}</strong>
                <span>地点</span>
                <small>世界观地点</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="amber" aria-hidden="true"><CalendarDays size={16} /></span>
              <div>
                <strong>{stats.recentChapters}</strong>
                <span>近 7 天更新</span>
                <small>{stats.recentWords > 0 ? formatWords(stats.recentWords) : "暂无保存"}</small>
              </div>
            </div>
            <div className="novel-metric">
              <span className="novel-metric-icon" data-tone="rose" aria-hidden="true"><Target size={16} /></span>
              <div>
                <strong>{rate !== null ? `${rate.toFixed(1)}%` : "—"}</strong>
                <span>全书目标</span>
                <small>{targetWords ? `${formatWords(targetWords)}` : "未设置目标"}</small>
              </div>
            </div>
          </div>

          {/* ── 进度 + 最近章节 ───────────────────────────────────── */}
          <div className="novel-dash-grid novel-dash-grid--hero">
            <section className="novel-dash-card novel-progress-panel" aria-label="项目进度">
              <header className="novel-dash-card-head">
                <h3>项目进度</h3>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  aria-label="刷新小说统计"
                  disabled={loading}
                  onClick={() => {
                    void load(projectRef.current);
                    void loadDetails(projectRef.current);
                  }}
                >
                  {loading ? <Loader2 size={12} className="ws-spin" /> : <RefreshCw size={12} />}
                </button>
              </header>
              <div className="novel-progress-body">
                <div
                  className="novel-progress-ring"
                  style={{ "--novel-rate": `${rate !== null ? Math.min(100, rate) : 0}%` } as React.CSSProperties}
                  aria-label={rate !== null ? `全书目标完成率 ${rate.toFixed(1)}%` : "尚未设置全书目标"}
                >
                  <div className="novel-progress-ring-inner">
                    <strong>{rate !== null ? `${rate.toFixed(1)}%` : "—"}</strong>
                    <span>{rate !== null ? "全书目标" : "未设目标"}</span>
                  </div>
                </div>
                <div className="novel-progress-facts">
                  <div className="novel-progress-fact">
                    <span>当前进度</span>
                    <strong>{targetWords ? `${formatWords(stats.words)} / ${formatWords(targetWords)}` : formatWords(stats.words)}</strong>
                  </div>
                  <div className="novel-progress-fact">
                    <span>当前章节</span>
                    <strong>{lastChapter ? lastChapter.title : "尚无章节"}</strong>
                  </div>
                  <div className="novel-progress-fact">
                    <span>最近更新</span>
                    <strong>{lastChapter ? formatLocalizedDateTime(lastChapter.updatedAt) : "—"}</strong>
                  </div>
                  <div className="novel-progress-fact">
                    <span>近 7 天</span>
                    <strong>{stats.recentChapters > 0 ? `${stats.recentChapters} 章 · ${formatWords(stats.recentWords)}` : "近 7 天没有保存记录"}</strong>
                  </div>
                </div>
              </div>

              <div className="novel-goal-block">
                {rate !== null && targetWords ? (
                  <>
                    <div className="novel-goal-head">
                      <span><Target size={12} aria-hidden="true" /> 全书目标</span>
                      <strong>{formatWords(stats.words)} / {formatWords(targetWords)}</strong>
                    </div>
                    <div
                      className="novel-goal-bar"
                      role="progressbar"
                      aria-label="全书目标完成率"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.min(100, Math.round(rate))}
                    >
                      <span style={{ width: `${Math.min(100, rate)}%` }} />
                    </div>
                  </>
                ) : (
                  <div className="novel-goal-head">
                    <span><Target size={12} aria-hidden="true" /> 全书目标</span>
                    <span className="ws-meta">未设置目标，设置后才显示完成率</span>
                  </div>
                )}

                {!editing ? (
                  archived ? (
                    <p className="ws-meta">项目已归档，统计数据只读。</p>
                  ) : (
                    <div className="novel-goal-actions">
                      <button type="button" className="ws-btn ws-btn-quiet" onClick={beginEdit}>
                        {targetWords ? "修改目标" : "设置目标"}
                      </button>
                      {targetWords !== null && (
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet"
                          disabled={savingGoal}
                          onClick={() => void saveGoal(0)}
                        >
                          清除目标
                        </button>
                      )}
                    </div>
                  )
                ) : (
                  <div className="novel-goal-form">
                    <label className="novel-goal-label">
                      全书目标字数（单位：字）
                      <input
                        type="number"
                        className="novel-input"
                        value={targetInput}
                        min={1}
                        max={MAX_TARGET_WORDS}
                        step={1000}
                        autoFocus
                        disabled={savingGoal}
                        aria-label="全书目标字数"
                        onChange={(event) => setTargetInput(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            submitGoal();
                          }
                          if (event.key === "Escape") {
                            event.preventDefault();
                            setEditing(false);
                            setGoalError(null);
                          }
                        }}
                      />
                    </label>
                    <div className="novel-goal-actions">
                      <button
                        type="button"
                        className="ws-btn ws-btn-primary"
                        disabled={savingGoal}
                        onClick={submitGoal}
                      >
                        {savingGoal ? "保存中…" : "保存"}
                      </button>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        disabled={savingGoal}
                        onClick={() => {
                          setEditing(false);
                          setGoalError(null);
                        }}
                      >
                        取消
                      </button>
                    </div>
                  </div>
                )}
                {goalError && (
                  <p className="novel-goal-error" role="alert">
                    {goalError}
                  </p>
                )}
                {emptyBook && (
                  <p className="ws-meta">这本书还是空的：分卷、章节与字数都会在正文保存后自动累计。</p>
                )}
              </div>
            </section>

            <section className="novel-dash-card novel-recent-panel" aria-label="最近编辑章节">
              <header className="novel-dash-card-head">
                <h3><Clock3 size={14} aria-hidden="true" /> 最近编辑章节</h3>
                {detailError ? <span className="ws-meta">章节明细读取失败</span> : null}
              </header>
              {lastChapter || recentChapters.length > 0 ? (
                <div className="novel-recent-grid">
                  {recentChapters.map((chapter, index) => (
                    <button
                      key={chapter.id}
                      type="button"
                      className="novel-recent-card"
                      data-current={index === 0 ? "true" : "false"}
                      onClick={() => onOpenManuscript(chapter.id)}
                    >
                      <span className="novel-recent-state">
                        {index === 0 ? "最近编辑" : "已保存"}
                      </span>
                      <strong>{chapter.title}</strong>
                      <span className="novel-recent-meta">
                        {formatWords(chapter.wordCount)}
                        <span aria-hidden="true">·</span>
                        {formatLocalizedRelative(chapter.updatedAt)}
                      </span>
                      <ChevronRight size={12} aria-hidden="true" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="novel-dash-empty">还没有章节，先在正文里写下第一章。</p>
              )}
              {detailLoading && (
                <p className="novel-dash-inline-loading"><Loader2 size={11} className="ws-spin" /> 正在读取章节明细…</p>
              )}
            </section>
          </div>

          {/* ── 节奏 + 设定速览 ──────────────────────────────────── */}
          <div className="novel-dash-grid novel-dash-grid--middle">
            <section className="novel-dash-card novel-rhythm-panel" aria-label="近七天写作节奏">
              <header className="novel-dash-card-head">
                <h3>写作节奏 · 近 7 天</h3>
                <span className="ws-meta">按保存日期</span>
              </header>
              <div className="novel-rhythm-summary">
                <div>
                  <strong>{formatWords(stats.recentWords)}</strong>
                  <span>近 7 天有保存的章节字数</span>
                </div>
                <div>
                  <strong>{stats.recentChapters}</strong>
                  <span>有保存记录的章节</span>
                </div>
              </div>
              <div className="novel-rhythm-chart" role="img" aria-label="近 7 天每天有保存的章节数">
                {weekly.days.map((day) => (
                  <div className="novel-rhythm-col" key={day.date.toISOString()}>
                    <span className="novel-rhythm-value">{day.chapters || ""}</span>
                    <div className="novel-rhythm-track">
                      <span style={{ height: `${(day.chapters / weekly.max) * 100}%` }} />
                    </div>
                    <span className="novel-rhythm-label">{day.label}</span>
                  </div>
                ))}
              </div>
              <p className="novel-rhythm-note">
                累计 7 天内有保存的章节 {weekly.totalChapters} 个；不是按日新增字数。
              </p>
            </section>

            <section className="novel-dash-card novel-glance-panel" aria-label="人物与设定速览">
              <header className="novel-dash-card-head">
                <h3>人物与设定速览</h3>
                {onOpenModule && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    onClick={() => onOpenModule("characters")}
                  >
                    人物管理 <ChevronRight size={12} />
                  </button>
                )}
              </header>
              <div className="novel-glance-stats">
                <div>
                  <span className="novel-metric-icon" data-tone="cyan" aria-hidden="true"><Users size={16} /></span>
                  <div>
                    <strong>{formatCount(stats.characters)}</strong>
                    <span>人物</span>
                  </div>
                </div>
                <div>
                  <span className="novel-metric-icon" data-tone="green" aria-hidden="true"><MapPin size={16} /></span>
                  <div>
                    <strong>{formatCount(stats.locations)}</strong>
                    <span>地点</span>
                  </div>
                </div>
                <div>
                  <span className="novel-metric-icon" data-tone="violet" aria-hidden="true"><BookOpen size={16} /></span>
                  <div>
                    <strong>{formatCount(stats.worldviews)}</strong>
                    <span>世界观条目</span>
                  </div>
                </div>
              </div>
              {onOpenModule && (
                <div className="novel-glance-actions">
                  <button type="button" className="novel-glance-link" onClick={() => onOpenModule("characters")}>
                    <Users size={14} /> 人物管理 <ChevronRight size={12} />
                  </button>
                  <button type="button" className="novel-glance-link" onClick={() => onOpenModule("worldview")}>
                    <BookOpen size={14} /> 世界观设定 <ChevronRight size={12} />
                  </button>
                </div>
              )}
            </section>
          </div>

          {/* ── 写作大纲 / 分卷进度 ─────────────────────────────── */}
          <section className="novel-dash-card novel-outline-panel" aria-label="写作大纲与阶段">
            <header className="novel-dash-card-head">
              <h3><Layers3 size={14} aria-hidden="true" /> 写作大纲与阶段</h3>
              <span className="ws-meta">{volumeRows.length} 个阶段</span>
            </header>
            {volumeRows.length > 0 ? (
              <ol className="novel-outline-list">
                {volumeRows.map((volume, index) => {
                  const share = stats.words > 0 ? (volume.words / stats.words) * 100 : 0;
                  return (
                    <li key={volume.id} className="novel-outline-row">
                      <span className="novel-outline-index">{index + 1}</span>
                      <div className="novel-outline-main">
                        <div className="novel-outline-head">
                          <strong>{volume.title}</strong>
                          <span className="ws-meta">{volume.chapters} 章 · {formatWords(volume.words)}</span>
                          <span className="novel-outline-share">{share.toFixed(1)}%</span>
                        </div>
                        <div
                          className="novel-outline-bar"
                          role="progressbar"
                          aria-label={`${volume.title}占全书字数`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(share)}
                        >
                          <span style={{ width: `${Math.min(100, share)}%` }} />
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : (
              <p className="novel-dash-empty">尚未分卷。可先在正文里新建卷，或从未分卷章节开始。</p>
            )}
            {detailError && (
              <div className="novel-dash-error" role="alert">
                <span>章节 / 分卷明细读取失败：{detailError}</span>
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => void loadDetails(projectRef.current)}
                >
                  重试
                </button>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
