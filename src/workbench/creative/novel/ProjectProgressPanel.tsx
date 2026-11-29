//! 小说「项目推进 / 项目总览」面板。
//!
//! 诚实降级原则：
//! - 正文进度（字数 / 目标字数）、章节完成（字数 > 0 的章节数 / 总章节数）、
//!   场景总数、近 7 天更新字数与章节数、最近更新章节全部来自既有 IPC，不写示例数字；
//! - 全书目标未设置（`targetWords` 为空或 ≤ 0）时不计算完成率，避免 0 分母假百分比；
//! - 「近 7 天更新」是近 7 天有保存记录的章节及其当前字数，不是按日增量，
//!   界面文案不写「本周新增」，也不展示 ±% 环比；
//! - 任务管理、项目阶段、写作计划（甘特）、里程碑、当前重点、创作日历暂无数据模型，
//!   一律用紧凑的「未接入」行内提示标注，控件禁用，不占整块空卡、不渲染可点击的假按钮；
//! - 归档项目只读：保留归档横幅，所有写入口保持禁用。
//!
//! 布局（2026-11-29 UI 治理）：整体进度 Hero 为视觉主体；四项指标统一为 DataCard 网格，
//! 缺失值显示「—」而不是 0；有真实数据的写作统计 / 近期动态用紧凑面板，未接入能力收进
//! 小卡网格，不再用巨大空卡占版。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Circle, Flag, History, Plus } from "lucide-react";
import {
  DataCard,
  EmptyState,
  PageHeader,
  WorkspacePanel,
  WorkspaceState,
} from "../../../components/ui";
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
  switchModule,
}: CreativeModuleProps) {
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [chaptersError, setChaptersError] = useState<string | null>(null);
  const [sceneCount, setSceneCount] = useState(0);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [genre, setGenre] = useState<string[]>([]);
  const [genreError, setGenreError] = useState<string | null>(null);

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

  /**
   * 辅助维度：题材。读取失败记录为「读取失败」并可局部重试，
   * 不落成「暂未提供」把失败伪装成缺失。
   */
  const loadGenre = useCallback(
    async (token: number) => {
      setGenreError(null);
      try {
        const snapshot = await novelStoryPlanningSnapshot(projectId);
        if (!mountedRef.current || token !== seqRef.current) return;
        setGenre(snapshot.brief?.genre ?? []);
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setGenre([]);
        setGenreError(errorText(error));
      }
    },
    [projectId],
  );

  /** 辅助维度：章节列表。失败只影响章节完成卡，不顶替整页统计。 */
  const loadChapters = useCallback(
    async (token: number) => {
      try {
        const result = await novelChapterList(projectId);
        if (!mountedRef.current || token !== seqRef.current) return;
        setChapters(result.chapters ?? []);
        setChaptersError(null);
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setChapters([]);
        setChaptersError(errorText(error));
      }
    },
    [projectId],
  );

  /** 辅助维度：场景规划快照。失败只影响场景总数卡。 */
  const loadScenes = useCallback(
    async (token: number) => {
      try {
        const result = await novelScenePlanningSnapshot(projectId);
        if (!mountedRef.current || token !== seqRef.current) return;
        setSceneCount(result.scenes?.length ?? 0);
        setSceneError(null);
      } catch (error) {
        if (!mountedRef.current || token !== seqRef.current) return;
        setSceneCount(0);
        setSceneError(errorText(error));
      }
    },
    [projectId],
  );

  const loadAll = useCallback(async () => {
    const token = ++seqRef.current;
    setLoading(true);
    setLoadError(null);
    // 切项目 / 重试先清空旧数据：失败时不能把上一个项目的统计留在新项目页。
    setStats(null);
    setChapters([]);
    setChaptersError(null);
    setSceneCount(0);
    setSceneError(null);
    setGenre([]);
    setGenreError(null);
    try {
      const [statsResult, chapterResult, sceneResult] = await Promise.allSettled([
        novelOverviewStats(projectId),
        novelChapterList(projectId),
        novelScenePlanningSnapshot(projectId),
      ]);
      if (!mountedRef.current || token !== seqRef.current) return;
      // 主统计失败才整页报错；章节 / 场景失败按区块降级并各自提供重试。
      if (statsResult.status === "rejected") {
        setLoadError(errorText(statsResult.reason));
        return;
      }
      setStats(statsResult.value);
      if (chapterResult.status === "fulfilled") {
        setChapters(chapterResult.value.chapters ?? []);
      } else {
        setChaptersError(errorText(chapterResult.reason));
      }
      if (sceneResult.status === "fulfilled") {
        setSceneCount(sceneResult.value.scenes?.length ?? 0);
      } else {
        setSceneError(errorText(sceneResult.reason));
      }

      // 次要维度：企划题材失败不阻断主信息展示，但必须如实记录。
      void loadGenre(token);
    } catch (error) {
      if (!mountedRef.current || token !== seqRef.current) return;
      setLoadError(errorText(error));
    } finally {
      if (mountedRef.current && token === seqRef.current) setLoading(false);
    }
  }, [projectId, loadGenre]);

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
    !chaptersError &&
    !sceneError &&
    !lastChapter;

  const coverChar = projectName.trim().slice(0, 1) || "书";

  return (
    <section className="novel-prog" aria-label="项目推进 · 项目总览">
      <PageHeader
        title="项目推进"
        subtitle="统筹创作计划、任务执行、里程碑与进度复盘，推动作品从构思到出版的全流程落地。"
        secondary={
          <button
            type="button"
            className="novel-prog-btn novel-prog-btn--ghost"
            disabled
            data-tip="更多操作尚未接入"
          >
            更多 <Circle size={12} aria-hidden="true" />
          </button>
        }
        primary={
          <button
            type="button"
            className="novel-prog-btn"
            disabled
            data-tip="新建任务尚未接入"
          >
            <Plus size={14} aria-hidden="true" /> 新建任务
            <span className="novel-prog-tag">未接入</span>
          </button>
        }
        testId="project-progress-header"
      />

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
          size="lg"
          title="还没有可汇总的项目进展"
          hint="创建章节、场景并开始写作后，这里会汇总正文、章节与场景进度。先回正文写下第一章，或到人物档案建立角色。"
          action={
            <button type="button" className="novel-btn" onClick={() => void switchModule("manuscript")}>
              前往正文创建章节
            </button>
          }
          secondaryAction={
            <button
              type="button"
              className="novel-btn-ghost"
              onClick={() => void switchModule("characters")}
            >
              去人物档案
            </button>
          }
        />
      ) : stats && !loadError ? (
        <>
          {/* ── Hero：整体进度是视觉主体 ─────────────────────────────── */}
          <article className="novel-prog-hero" aria-label="作品概况">
            <div className="novel-prog-cover" aria-hidden="true">
              <span className="novel-prog-cover-char">{coverChar}</span>
            </div>
            <div className="novel-prog-hero-main">
              <div className="novel-prog-hero-title-row">
                <h3 className="novel-prog-hero-title">{projectName.trim() || "未命名作品"}</h3>
                <span className="novel-prog-badge">{archived ? "已归档" : "进行中"}</span>
              </div>
              <p className="novel-prog-hero-genre">
                {genreError ? (
                  <>
                    题材读取失败{" "}
                    <button
                      type="button"
                      className="novel-prog-link"
                      onClick={() => void loadGenre(seqRef.current)}
                    >
                      重试
                    </button>
                  </>
                ) : (
                  genreLabel || "题材暂未提供"
                )}
              </p>

              <div className="novel-prog-hero-progress">
                <div className="novel-prog-hero-progress-row">
                  <span className="novel-prog-field-label">整体进度</span>
                  <span className="novel-prog-field-value">
                    {targetWords
                      ? `${formatCount(stats.words)} / ${formatCount(targetWords)} 字`
                      : `${formatCount(stats.words)} 字`}
                  </span>
                  {wordRate === null ? (
                    <span className="novel-prog-hero-note">未设置全书目标</span>
                  ) : (
                    <span className="novel-prog-hero-rate">{Math.round(wordRate)}%</span>
                  )}
                </div>
                {wordRate !== null ? (
                  <div
                    className="novel-prog-bar"
                    role="progressbar"
                    aria-label="整体进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(wordRate)}
                  >
                    <span
                      style={{ width: `${wordRate}%` }}
                      className="novel-prog-bar-fill"
                    />
                  </div>
                ) : null}
              </div>
              <p className="novel-prog-hero-latest novel-meta">
                {lastChapter
                  ? `最近更新：${lastChapter.title} · ${formatLocalizedDateTime(lastChapter.updatedAt)}`
                  : "暂无最近更新章节"}
              </p>
            </div>
          </article>

          {/* ── 四项指标：真实派生，缺失显示「—」 ───────────────────── */}
          <div className="novel-prog-metrics">
            <DataCard
              label="正文进度"
              value={
                targetWords
                  ? `${formatCount(stats.words)} / ${formatCount(targetWords)} 字`
                  : `${formatCount(stats.words)} 字`
              }
              description={
                wordRate !== null
                  ? `按全书目标字数统计 · 完成 ${Math.round(wordRate)}%`
                  : "未设置全书目标，暂不计算完成率"
              }
              tone={wordRate !== null ? "default" : "muted"}
              testId="progress-words"
            />
            <DataCard
              label="章节完成"
              value={
                chaptersError ? "—" : totalChapters > 0 ? `${writtenChapters} / ${totalChapters} 章` : "—"
              }
              description={
                chaptersError
                  ? `章节数据读取失败：${chaptersError}`
                  : totalChapters > 0
                    ? `按章节字数 > 0 统计 · 完成 ${Math.round(chapterRate ?? 0)}%`
                    : "还没有章节，暂不统计完成率"
              }
              tone={totalChapters > 0 && !chaptersError ? "default" : "muted"}
              action={
                chaptersError ? (
                  <button
                    type="button"
                    className="novel-prog-link"
                    onClick={() => void loadChapters(seqRef.current)}
                  >
                    重试
                  </button>
                ) : undefined
              }
              testId="progress-chapters"
            />
            <DataCard
              label="场景总数"
              value={sceneError ? "—" : `${sceneCount} 个`}
              description={sceneError ? `场景数据读取失败：${sceneError}` : "来自场景规划快照"}
              tone={sceneError ? "muted" : "default"}
              action={
                sceneError ? (
                  <button
                    type="button"
                    className="novel-prog-link"
                    onClick={() => void loadScenes(seqRef.current)}
                  >
                    重试
                  </button>
                ) : undefined
              }
              testId="progress-scenes"
            />
            <DataCard
              label="任务完成"
              value="—"
              description="任务管理尚未接入：小说项目暂无任务事项模型，不参与进度计算。"
              tone="muted"
              testId="progress-tasks"
            />
          </div>

          {/* ── 有真实数据的区块：写作统计 / 近期动态 ──────────────────── */}
          <div className="novel-prog-detail">
            <WorkspacePanel
              title="写作统计"
              subtitle="近 7 天有保存记录的章节及其当前字数；不是按日增量。"
              actions={
                <button
                  type="button"
                  className="novel-prog-link"
                  disabled
                  data-tip="进度统计详情尚未接入"
                >
                  查看详情 <span className="novel-prog-tag">未接入</span>
                </button>
              }
              testId="progress-stats"
            >
              <ul className="novel-prog-stats">
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新字数</span>
                  <span className="novel-prog-field-value">
                    {formatCount(stats.recentWords)} 字
                  </span>
                </li>
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新章节</span>
                  <span className="novel-prog-field-value">{stats.recentChapters} 章</span>
                </li>
              </ul>
              <p className="novel-prog-caption novel-meta">
                日均字数、本月字数与预估完稿日期暂无数据模型，暂未接入。
              </p>
            </WorkspacePanel>

            <WorkspacePanel
              title="近期动态"
              actions={
                <button
                  type="button"
                  className="novel-prog-link"
                  disabled
                  data-tip="完整动态记录尚未接入"
                >
                  全部记录 <span className="novel-prog-tag">未接入</span>
                </button>
              }
              testId="progress-feed"
            >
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
                  size="sm"
                  title="暂无近期动态"
                  hint="章节保存后，最近更新记录会在这里显示。"
                />
              )}
            </WorkspacePanel>
          </div>

          {/* ── 未接入能力：紧凑小卡，不占整块空卡 ────────────────────── */}
          <div className="novel-prog-pending-grid" aria-label="未接入的规划与复盘能力">
            <article className="novel-prog-pending" aria-label="项目阶段">
              <h4 className="novel-prog-pending-title">项目阶段</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="阶段时间轴尚未接入"
                hint="当前没有阶段模型（企划 / 大纲 / 正文 / 审校 / 交付）。"
              />
            </article>

            <article className="novel-prog-pending" aria-label="创作计划">
              <h4 className="novel-prog-pending-title">创作计划（甘特视图）</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="写作计划尚未接入"
                hint="暂无计划事项与排期数据模型，甘特条与时间区间暂不展示。"
              />
            </article>

            <article className="novel-prog-pending" aria-label="里程碑">
              <div className="novel-prog-pending-head">
                <h4 className="novel-prog-pending-title">里程碑</h4>
                <button
                  type="button"
                  className="novel-prog-link"
                  disabled
                  data-tip="新建里程碑尚未接入"
                >
                  <Flag size={13} aria-hidden="true" /> 新建里程碑
                  <span className="novel-prog-tag">未接入</span>
                </button>
              </div>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="里程碑记录尚未接入"
                hint="小说项目暂无里程碑记录模型，达成清单暂不展示。"
              />
            </article>

            <article className="novel-prog-pending" aria-label="当前重点">
              <h4 className="novel-prog-pending-title">当前重点（本周）</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="重点事项尚未接入"
                hint="暂无本周重点事项模型，勾选清单暂不展示。"
              />
            </article>

            <article className="novel-prog-pending" aria-label="创作日历">
              <h4 className="novel-prog-pending-title">创作日历</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="创作日历尚未接入"
                hint="暂无按日排期与日程记录模型，日历网格与当日事项暂不展示。"
              />
            </article>

            <article className="novel-prog-pending" aria-label="任务管理">
              <h4 className="novel-prog-pending-title">任务清单</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="任务管理尚未接入"
                hint="小说项目暂无任务事项模型，任务完成数不参与进度统计。"
              />
            </article>
          </div>
        </>
      ) : null}
    </section>
  );
}
