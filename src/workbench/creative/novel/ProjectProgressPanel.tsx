//! 小说「项目推进 / 项目总览」面板。
//!
//! 诚实降级原则：
//! - 正文进度（字数 / 目标字数）、章节完成（字数 > 0 的章节数 / 总章节数）、
//!   场景总数、近 7 天更新字数与章节数、最近更新章节全部来自既有 IPC，不写示例数字；
//! - 全书目标未设置（`targetWords` 为空或 ≤ 0）时不计算完成率，避免 0 分母假百分比；
//! - 「近 7 天更新」是近 7 天有保存记录的章节及其当前字数，不是按日增量，
//!   界面文案不写「本周新增」，也不展示 ±% 环比；
//! - 任务管理、里程碑、写作计划（甘特）、创作日历、进度统计、项目复盘、风险与问题、
//!   当前重点、预估完稿日期、日均字数、阶段时间轴暂无数据模型，一律标注「未接入」，
//!   控件禁用，不渲染可点击的假按钮；
//! - 归档项目只读：保留归档横幅，所有写入口保持禁用。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Circle,
  ClipboardList,
  Flag,
  History,
  Layers,
  Map,
  Plus,
} from "lucide-react";
import { EmptyState } from "../../../components/ui";
import type { CreativeModuleProps } from "../types";
import {
  novelChapterList,
  novelOverviewStats,
  novelScenePlanningSnapshot,
  novelStoryPlanningSnapshot,
} from "./ipc";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import { errorText, LoadError, ArchivedBanner } from "./shared";
import { formatLocalizedDateTime } from "../../../i18n/format";
import "./projectProgress.css";

/** 字数本地化：千分位，与概览 / 出版总览面板同一口径。 */
function formatCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("zh-CN");
}

/** 目标字数未设置（null / 0）时不计算完成率，避免 0 分母假百分比。 */
function wordCompletionRate(stats: NovelOverviewStats | null): number | null {
  if (!stats || !stats.targetWords || stats.targetWords <= 0) return null;
  return Math.min(100, Math.max(0, (stats.words / stats.targetWords) * 100));
}

export function ProjectProgressPanel({
  projectId,
  projectName,
  archived,
}: CreativeModuleProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [sceneCount, setSceneCount] = useState(0);
  const [genre, setGenre] = useState<string[]>([]);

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
    // 切项目 / 重试先清空旧数据：失败时不能把上一个项目的统计留在新项目页。
    setStats(null);
    setChapters([]);
    setSceneCount(0);
    setGenre([]);
    try {
      const [statsResult, chapterResult, sceneResult] = await Promise.all([
        novelOverviewStats(projectId),
        novelChapterList(projectId),
        novelScenePlanningSnapshot(projectId),
      ]);
      if (!mountedRef.current || token !== seqRef.current) return;
      setStats(statsResult);
      setChapters(chapterResult.chapters ?? []);
      setSceneCount(sceneResult.scenes?.length ?? 0);

      // 次要维度：企划题材失败不阻断主信息展示。
      void novelStoryPlanningSnapshot(projectId)
        .then((snapshot) => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setGenre(snapshot.brief?.genre ?? []);
        })
        .catch(() => {
          if (!mountedRef.current || token !== seqRef.current) return;
          setGenre([]);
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

  const targetWords =
    stats && stats.targetWords && stats.targetWords > 0 ? stats.targetWords : null;

  const wordRate = wordCompletionRate(stats);

  const totalChapters = chapters.length;
  const writtenChapters = useMemo(
    () => chapters.filter((chapter) => chapter.wordCount > 0).length,
    [chapters],
  );
  const chapterRate =
    totalChapters > 0 ? Math.min(100, Math.max(0, (writtenChapters / totalChapters) * 100)) : null;

  const genreLabel = genre.filter(Boolean).join(" · ");
  const lastChapter = stats?.lastChapter ?? null;

  const emptyProject =
    stats !== null &&
    stats.words === 0 &&
    totalChapters === 0 &&
    sceneCount === 0 &&
    !lastChapter;

  const coverChar = projectName.trim().slice(0, 1) || "书";

  return (
    <section className="novel-prog" aria-label="项目推进 · 项目总览">
      <header className="novel-prog-head">
        <div className="novel-prog-head-text">
          <h2 className="novel-prog-title">项目推进</h2>
          <p className="novel-prog-subtitle">
            统筹创作计划、任务执行、里程碑与进度复盘，推动作品从构思到出版的全流程落地。
          </p>
        </div>
        <div className="novel-prog-head-actions">
          <button
            type="button"
            className="novel-prog-btn"
            disabled
            title="新建任务尚未接入"
          >
            <Plus size={14} aria-hidden="true" /> 新建任务
            <span className="novel-prog-tag">未接入</span>
          </button>
          <button
            type="button"
            className="novel-prog-btn novel-prog-btn--ghost"
            disabled
            title="更多操作尚未接入"
          >
            更多 <Circle size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {archived && <ArchivedBanner />}

      {loading && !stats ? (
        <p className="novel-prog-loading novel-meta">正在汇总项目进展…</p>
      ) : null}

      {loadError && !stats ? (
        <LoadError message={loadError} onRetry={() => void loadAll()} />
      ) : null}

      {stats && !loadError && emptyProject ? (
        <EmptyState
          framed
          title="还没有可汇总的项目进展"
          hint="创建章节、场景并开始写作后，这里会汇总正文、章节与场景进度。"
        />
      ) : stats && !loadError ? (
        <>
          {/* ── Hero 作品卡 + 四张进度卡 ─────────────────────────────── */}
          <div className="novel-prog-top">
            <article className="novel-prog-hero" aria-label="作品概况">
              <div className="novel-prog-cover" aria-hidden="true">
                <span className="novel-prog-cover-char">{coverChar}</span>
              </div>
              <div className="novel-prog-hero-main">
                <div className="novel-prog-hero-title-row">
                  <h3 className="novel-prog-hero-title">
                    {projectName.trim() || "未命名作品"}
                  </h3>
                  <span className="novel-prog-badge">
                    {archived ? "已归档" : "进行中"}
                  </span>
                </div>
                <p className="novel-prog-hero-genre">
                  {genreLabel || "题材暂未提供"}
                </p>
                <div className="novel-prog-hero-progress">
                  <div className="novel-prog-hero-progress-row">
                    <span className="novel-prog-field-label">整体进度</span>
                    <span className="novel-prog-field-value">
                      {targetWords ? (
                        <>
                          {formatCount(stats.words)} / {formatCount(targetWords)} 字
                        </>
                      ) : (
                        "未设置全书目标"
                      )}
                    </span>
                    {wordRate !== null ? (
                      <span className="novel-prog-rate">{Math.round(wordRate)}%</span>
                    ) : null}
                  </div>
                  <div className="novel-prog-bar" aria-hidden="true">
                    <span
                      style={{ width: `${wordRate ?? 0}%` }}
                      className="novel-prog-bar-fill"
                    />
                  </div>
                </div>
                <p className="novel-prog-hero-latest novel-meta">
                  {lastChapter
                    ? `最近更新：${lastChapter.title} · ${formatLocalizedDateTime(lastChapter.updatedAt)}`
                    : "暂无最近更新章节"}
                </p>
              </div>
            </article>

            {/* 正文进度 */}
            <article className="novel-prog-stat" aria-label="正文进度">
              <header className="novel-prog-stat-head">
                <BookOpen size={15} aria-hidden="true" />
                <span className="novel-prog-stat-title">正文进度</span>
              </header>
              <div className="novel-prog-stat-main">
                <strong className="novel-prog-stat-value">
                  {targetWords ? (
                    <>
                      {formatCount(stats.words)}
                      <small> / {formatCount(targetWords)} 字</small>
                    </>
                  ) : (
                    formatCount(stats.words)
                  )}
                </strong>
                {wordRate !== null ? (
                  <span className="novel-prog-rate">{Math.round(wordRate)}%</span>
                ) : null}
              </div>
              <div className="novel-prog-bar" aria-hidden="true">
                <span
                  style={{ width: `${wordRate ?? 0}%` }}
                  className="novel-prog-bar-fill"
                />
              </div>
              <p className="novel-prog-stat-caption novel-meta">
                {targetWords ? "按全书目标字数统计" : "未设置全书目标，暂不计算完成率"}
              </p>
            </article>

            {/* 章节完成 */}
            <article className="novel-prog-stat" aria-label="章节完成">
              <header className="novel-prog-stat-head">
                <Layers size={15} aria-hidden="true" />
                <span className="novel-prog-stat-title">章节完成</span>
              </header>
              <div className="novel-prog-stat-main">
                <strong className="novel-prog-stat-value">
                  {writtenChapters}
                  <small> / {totalChapters} 章</small>
                </strong>
                {chapterRate !== null ? (
                  <span className="novel-prog-rate">{Math.round(chapterRate)}%</span>
                ) : null}
              </div>
              <div className="novel-prog-bar" aria-hidden="true">
                <span
                  style={{ width: `${chapterRate ?? 0}%` }}
                  className="novel-prog-bar-fill"
                />
              </div>
              <p className="novel-prog-stat-caption novel-meta">按章节字数 &gt; 0 统计</p>
            </article>

            {/* 场景总数 */}
            <article className="novel-prog-stat" aria-label="场景总数">
              <header className="novel-prog-stat-head">
                <Map size={15} aria-hidden="true" />
                <span className="novel-prog-stat-title">场景总数</span>
              </header>
              <div className="novel-prog-stat-main">
                <strong className="novel-prog-stat-value">
                  {sceneCount}
                  <small> 个场景</small>
                </strong>
              </div>
              <p className="novel-prog-stat-caption novel-meta">来自场景规划快照</p>
            </article>

            {/* 任务完成：任务管理模型未接入 */}
            <article className="novel-prog-stat novel-prog-stat--pending" aria-label="任务完成">
              <header className="novel-prog-stat-head">
                <ClipboardList size={15} aria-hidden="true" />
                <span className="novel-prog-stat-title">任务完成</span>
                <span className="novel-prog-tag">未接入</span>
              </header>
              <EmptyState
                framed
                title="任务管理尚未接入"
                hint="小说项目暂无任务事项模型，进度计数暂不展示。"
              />
            </article>
          </div>

          {/* ── 中部三栏：阶段 / 计划 / 里程碑与重点 ────────────────────── */}
          <div className="novel-prog-mid">
            <article className="novel-prog-card novel-prog-card--lg" aria-label="项目阶段">
              <header className="novel-prog-card-head">
                <h3 className="novel-prog-card-title">项目阶段</h3>
                <span className="novel-prog-tag">未接入</span>
              </header>
              <EmptyState
                framed
                title="阶段时间轴尚未接入"
                hint="当前没有阶段模型（企划 / 大纲 / 正文 / 审校 / 交付），阶段进度暂不展示。"
              />
            </article>

            <article className="novel-prog-card novel-prog-card--lg" aria-label="创作计划">
              <header className="novel-prog-card-head">
                <h3 className="novel-prog-card-title">创作计划（甘特视图）</h3>
                <span className="novel-prog-tag">未接入</span>
              </header>
              <EmptyState
                framed
                title="写作计划尚未接入"
                hint="暂无计划事项与排期数据模型，甘特条与时间区间暂不展示。"
              />
            </article>

            <div className="novel-prog-col">
              <article className="novel-prog-card novel-prog-card--lg" aria-label="里程碑">
                <header className="novel-prog-card-head">
                  <h3 className="novel-prog-card-title">里程碑</h3>
                  <button
                    type="button"
                    className="novel-prog-link"
                    disabled
                    title="新建里程碑尚未接入"
                  >
                    <Flag size={13} aria-hidden="true" /> 新建里程碑
                    <span className="novel-prog-tag">未接入</span>
                  </button>
                </header>
                <EmptyState
                  framed
                  title="里程碑尚未接入"
                  hint="小说项目暂无里程碑记录模型，达成清单暂不展示。"
                />
              </article>

              <article className="novel-prog-card novel-prog-card--sm" aria-label="当前重点">
                <header className="novel-prog-card-head">
                  <h3 className="novel-prog-card-title">当前重点（本周）</h3>
                  <span className="novel-prog-tag">未接入</span>
                </header>
                <EmptyState
                  framed
                  title="重点事项尚未接入"
                  hint="暂无本周重点事项模型，勾选清单暂不展示。"
                />
              </article>
            </div>
          </div>

          {/* ── 底部三栏：写作统计 / 创作日历 / 近期动态 ─────────────────── */}
          <div className="novel-prog-bottom">
            <article className="novel-prog-card novel-prog-card--bottom" aria-label="写作统计">
              <header className="novel-prog-card-head">
                <h3 className="novel-prog-card-title">写作统计</h3>
                <button
                  type="button"
                  className="novel-prog-link"
                  disabled
                  title="进度统计详情尚未接入"
                >
                  查看详情 <span className="novel-prog-tag">未接入</span>
                </button>
              </header>
              <ul className="novel-prog-stats">
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新字数</span>
                  <span className="novel-prog-field-value">
                    {formatCount(stats.recentWords)} 字
                  </span>
                </li>
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新章节</span>
                  <span className="novel-prog-field-value">
                    {stats.recentChapters} 章
                  </span>
                </li>
              </ul>
              <p className="novel-prog-stat-caption novel-meta">
                近 7 天指有保存记录的章节及其当前字数；日均字数、本月字数与预估完稿日期暂无数据模型，暂未接入。
              </p>
            </article>

            <article className="novel-prog-card novel-prog-card--bottom" aria-label="创作日历">
              <header className="novel-prog-card-head">
                <h3 className="novel-prog-card-title">创作日历</h3>
                <span className="novel-prog-tag">未接入</span>
              </header>
              <EmptyState
                framed
                title="创作日历尚未接入"
                hint="暂无按日排期与日程记录模型，日历网格与当日事项暂不展示。"
              />
            </article>

            <article className="novel-prog-card novel-prog-card--bottom" aria-label="近期动态">
              <header className="novel-prog-card-head">
                <h3 className="novel-prog-card-title">近期动态</h3>
                <button
                  type="button"
                  className="novel-prog-link"
                  disabled
                  title="完整动态记录尚未接入"
                >
                  全部记录 <span className="novel-prog-tag">未接入</span>
                </button>
              </header>
              {lastChapter ? (
                <ul className="novel-prog-feed">
                  <li className="novel-prog-feed-item">
                    <History size={14} aria-hidden="true" />
                    <div className="novel-prog-feed-main">
                      <span className="novel-prog-feed-title">
                        更新了「{lastChapter.title}」
                      </span>
                      <span className="novel-prog-feed-meta novel-meta">
                        {lastChapter.volumeTitle ? `${lastChapter.volumeTitle} · ` : ""}
                        {formatCount(lastChapter.wordCount)} 字 ·{" "}
                        {formatLocalizedDateTime(lastChapter.updatedAt)}
                      </span>
                    </div>
                  </li>
                </ul>
              ) : (
                <EmptyState
                  framed
                  title="暂无近期动态"
                  hint="章节保存后，最近更新记录会在这里显示。"
                />
              )}
            </article>
          </div>
        </>
      ) : null}
    </section>
  );
}
