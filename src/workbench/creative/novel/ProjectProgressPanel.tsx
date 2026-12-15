//! 小说「项目推进 / 项目总览」面板（执行汇总与写作活动入口）。
//!
//! 诚实降级原则：
//! - 正文进度（字数 / 目标字数）、章节完成（字数 > 0 的章节数 / 总章节数）、
//!   场景总数、写作事项完成数、近 7 天更新字数与章节数、最近更新章节全部来自既有 IPC，
//!   不写示例数字；本页不前端自算「完成率趋势」「AI 预测」或预估完稿日期；
//! - 全书目标未设置（`targetWords` 为空或 ≤ 0）时不计算完成率，避免 0 分母假百分比；
//! - 「近 7 天更新」是近 7 天有保存记录的章节及其当前字数，不是按日增量，
//!   界面文案不写「本周新增」，也不展示 ±% 环比；
//! - 项目计划摘要（阶段 / 里程碑 / 功能 / 交付物）来自 `project_hub_get_project` 计划快照，
//!   只读展示，不复制项目管理的计划编辑器；编辑操作通过真实导航前往项目管理；
//! - 写作日历独立读取成功保存的净增量；章节更新时间统计保留原口径；
//! - 本周重点、日均与完稿预估仍不推算，不填示例数据；
//! - 归档项目只读：保留归档横幅，本页不提供任何写入口。
//!
//! 布局（2026-11-29 UI 治理）：整体进度 Hero 为视觉主体；四项指标统一为 DataCard 网格；
//! 写作统计 / 近期动态 / 计划摘要用紧凑面板；未提供能力收进小卡网格。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { History } from "lucide-react";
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
import { projectHubGetProject, workspaceItemList } from "../../../lib/bridge";
import type { ProjectHubSnapshot, WorkspaceItem } from "../../../lib/bridge";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import { errorText, LoadError, ArchivedBanner } from "./shared";
import { formatLocalizedDate, formatLocalizedDateTime } from "../../../i18n/format";
import { WritingActivityCalendar } from "./WritingActivityCalendar";
import "./projectProgress.css";

/** 字数本地化：千分位，与概览 / 出版总览面板同一口径。 */
function formatCount(value: number): string {
  return Math.max(0, Math.round(value)).toLocaleString("zh-CN");
}

/** 目标字数未设置（null / 0）时不计算完成率，避免 0 分母假百分比。 */
function wordCompletionRate(stats: NovelOverviewStats | null): number | null {
  if (!stats || !stats.targetWords || stats.targetWords <= 0) return null;
  const words = stats.words ?? 0;
  return Math.min(100, Math.max(0, (words / stats.targetWords) * 100));
}

/** 阶段 / 里程碑摘要最多展示条数，其余引导前往项目管理查看。 */
const PLAN_PREVIEW_LIMIT = 3;

export function ProjectProgressPanel({
  projectId,
  projectName,
  archived,
  switchModule,
}: CreativeModuleProps) {
  // ── 主统计（整页首载 / 首载失败 / 后台刷新保留旧数据）──────────────
  const [stats, setStats] = useState<NovelOverviewStats | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "error">("loading");
  const [firstError, setFirstError] = useState<string | null>(null);
  const [staleError, setStaleError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // ── 局部维度：失败只降级对应卡片，不顶替整页统计 ──────────────────
  const [chapterWindow, setChapterWindow] = useState<{ rows: NovelChapterSummary[]; truncated: boolean }>(
    { rows: [], truncated: false },
  );
  const [chaptersError, setChaptersError] = useState<string | null>(null);
  const [sceneCount, setSceneCount] = useState(0);
  const [sceneError, setSceneError] = useState<string | null>(null);
  const [genre, setGenre] = useState<string[]>([]);
  const [genreError, setGenreError] = useState<string | null>(null);
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [plan, setPlan] = useState<ProjectHubSnapshot | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);

  const statsRef = useRef<NovelOverviewStats | null>(null);
  const mountedRef = useRef(true);
  const seqRef = useRef(0);
  // 本轮 reload 是否处于「已有数据后的后台刷新」语境：刷新失败时分区保留上次数值，
  // 仅挂弱化提示；首载失败（无任何数据）仍走分区错误态，不伪造数值。
  const [reloadHadData, setReloadHadData] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const resetState = useCallback(() => {
    statsRef.current = null;
    setStats(null);
    setChapterWindow({ rows: [], truncated: false });
    setChaptersError(null);
    setSceneCount(0);
    setSceneError(null);
    setGenre([]);
    setGenreError(null);
    setItems([]);
    setItemsError(null);
    setPlan(null);
    setPlanError(null);
    setFirstError(null);
    setStaleError(null);
    setRefreshing(false);
    setReloadHadData(false);
    setPhase("loading");
  }, []);

  const reload = useCallback(
    (id: string) => {
      const token = ++seqRef.current;
      const hadData = statsRef.current !== null;
      setReloadHadData(hadData);
      if (hadData) {
        // 后台刷新：保留旧数据，轻提示更新中；失败走 stale-error，不清空。
        setRefreshing(true);
        setStaleError(null);
      } else {
        setPhase("loading");
        setFirstError(null);
      }

      const track = <T,>(
        promise: Promise<T>,
        onOk: (value: T) => void,
        onErr: (error: unknown) => void,
      ) =>
        promise
          .then((value) => {
            if (mountedRef.current && token === seqRef.current) onOk(value);
          })
          .catch((error) => {
            if (mountedRef.current && token === seqRef.current) onErr(error);
          });

      const handleStatsFailure = (error: unknown) => {
        const message = errorText(error);
        if (hadData) {
          // 后台刷新失败：保留旧统计，只叠加过期提示，不清空正文。
          setStaleError(message);
        } else {
          setPhase("error");
          setFirstError(message);
        }
      };

      const pending: Promise<unknown>[] = [
        track(
          novelOverviewStats(id),
          (value) => {
            // 主统计解析为 null/undefined 按主数据失败处理，不当作空页渲染。
            if (value == null) {
              handleStatsFailure(new Error("项目统计返回为空"));
              return;
            }
            statsRef.current = value;
            setStats(value);
            setPhase("ready");
            setFirstError(null);
          },
          handleStatsFailure,
        ),
        track(
          novelChapterList(id),
          (value) => {
            if (!value || !Array.isArray(value.chapters)) {
              setChaptersError("章节数据返回为空");
              return;
            }
            setChapterWindow({ rows: value.chapters, truncated: value.truncated === true });
            setChaptersError(null);
          },
          (error) => setChaptersError(errorText(error)),
        ),
        track(
          novelScenePlanningSnapshot(id),
          (value) => {
            if (!value || !Array.isArray(value.scenes)) {
              setSceneError("场景数据返回为空");
              return;
            }
            setSceneCount(value.scenes.length);
            setSceneError(null);
          },
          (error) => setSceneError(errorText(error)),
        ),
        track(
          novelStoryPlanningSnapshot(id),
          (value) => {
            const genreList = value?.brief === null ? [] : value?.brief?.genre;
            if (!Array.isArray(genreList)) {
              setGenreError("题材数据返回为空");
              return;
            }
            setGenre(genreList);
            setGenreError(null);
          },
          (error) => setGenreError(errorText(error)),
        ),
        track(
          workspaceItemList(id),
          (value) => {
            if (!value || !Array.isArray(value.items)) {
              setItemsError("事项数据返回为空");
              return;
            }
            setItems(value.items);
            setItemsError(null);
          },
          (error) => setItemsError(errorText(error)),
        ),
        track(
          projectHubGetProject(id),
          (value) => {
            // 快照归属校验：项目不一致或快照缺失时不展示，避免串项目计划摘要。
            if (!value || !value.project || value.project.id !== id) {
              setPlanError("计划快照返回为空");
              return;
            }
            setPlan(value);
            setPlanError(null);
          },
          (error) => setPlanError(errorText(error)),
        ),
      ];

      void Promise.allSettled(pending).then(() => {
        if (mountedRef.current && token === seqRef.current) setRefreshing(false);
      });
    },
    [],
  );

  useEffect(() => {
    // 切项目先清空旧状态，避免上一个项目的统计闪现在新项目页。
    resetState();
    reload(projectId);
  }, [projectId, reload, resetState]);

  const retry = useCallback(() => reload(projectId), [projectId, reload]);

  // ── 派生口径（全部来自上面的真实字段，不补算趋势 / 预测）──────────
  const targetWords =
    stats && stats.targetWords && stats.targetWords > 0 ? stats.targetWords : null;
  const wordRate = wordCompletionRate(stats);

  const { rows: chapters, truncated: chaptersTruncated } = chapterWindow;
  const totalChapters = chapters.length;
  const writtenChapters = useMemo(
    () => chapters.filter((chapter) => chapter.wordCount > 0).length,
    [chapters],
  );
  const chapterRate =
    !chaptersTruncated && totalChapters > 0
      ? Math.min(100, Math.max(0, (writtenChapters / totalChapters) * 100))
      : null;

  const activeItems = items.filter((item) => item.status !== "archived");
  const doneItems = activeItems.filter((item) => item.status === "done").length;

  const planPhases = plan?.phases ?? [];
  const planMilestones = plan?.milestones ?? [];
  const planFeatures = plan?.features ?? [];
  const planDeliverables = plan?.deliverables ?? [];
  const planHasContent =
    planPhases.length + planMilestones.length + planFeatures.length + planDeliverables.length > 0;
  const featuresDone = planFeatures.filter((feature) => feature.status === "completed").length;
  const deliverablesAccepted = planDeliverables.filter(
    (deliverable) => deliverable.status === "accepted" || deliverable.acceptedAt != null,
  ).length;

  const genreLabel = genre.filter(Boolean).join(" · ");
  const lastChapter = stats?.lastChapter ?? null;

  // 后台刷新失败：分区保留上次数值，只挂弱化提示；首载失败才用「—」顶替数值。
  const chapterValue = chapterRate !== null && (!chaptersError || reloadHadData)
    ? `${writtenChapters} / ${totalChapters} 章`
    : "—";
  const chapterDescription = chaptersError
    ? reloadHadData && !chaptersTruncated
      ? "本次刷新失败，显示上次数据"
      : `章节数据读取失败：${chaptersError}`
    : chaptersTruncated
      ? "章节列表未完整返回，暂不统计全书章节完成率"
      : chapterRate !== null
        ? `按章节字数 > 0 统计 · 完成 ${Math.round(chapterRate)}%`
        : "还没有章节，暂不统计完成率";
  const chapterTone = chapterRate === null || (chaptersError && !reloadHadData) ? "muted" : "default";

  const sceneValue = sceneError
    ? reloadHadData
      ? `${sceneCount} 个`
      : "—"
    : `${sceneCount} 个`;
  const sceneDescription = sceneError
    ? reloadHadData
      ? "本次刷新失败，显示上次数据"
      : `场景数据读取失败：${sceneError}`
    : "来自场景规划快照";
  const sceneTone = sceneError && !reloadHadData ? "muted" : "default";

  const itemValue = itemsError
    ? reloadHadData
      ? `${doneItems} / ${activeItems.length}`
      : "—"
    : `${doneItems} / ${activeItems.length}`;
  const itemDescription = itemsError
    ? reloadHadData
      ? "本次刷新失败，显示上次数据"
      : `事项数据读取失败：${itemsError}`
    : "已完成 / 进行中事项（不含已归档）";
  const itemTone = itemsError && !reloadHadData ? "muted" : "default";

  const emptyProject =
    stats !== null &&
    (stats.words ?? 0) === 0 &&
    totalChapters === 0 &&
    !chaptersTruncated &&
    sceneCount === 0 &&
    activeItems.length === 0 &&
    !planHasContent &&
    !chaptersError &&
    !sceneError &&
    !itemsError &&
    !planError &&
    !lastChapter;

  const coverChar = projectName.trim().slice(0, 1) || "书";

  /**
   * 前往项目管理：项目管理是壳层内置模块（与 `WorkspaceModuleId` 同名 id 共用），
   * 壳层 switchModule 运行时按 `WorkspaceModuleId` 分发（见 ProjectWorkspacePanel 装配），
   * 这里沿用同一导航事务，不新增私有导航通道。
   */
  const goProjectManagement = () => void switchModule("projectManagement");
  const goManuscript = () => void switchModule("manuscript");
  const goCharacters = () => void switchModule("characters");
  const goItems = () => void switchModule("items");

  return (
    <section className="novel-prog" aria-label="项目推进 · 项目总览">
      <PageHeader
        title="项目推进"
        subtitle="汇总正文、章节、场景、写作事项与项目计划的真实进展；写作日历记录成功保存的每日净增。"
        secondary={
          <button type="button" className="novel-btn novel-btn-ghost" onClick={retry}>
            刷新
          </button>
        }
        testId="project-progress-header"
      />

      {archived && <ArchivedBanner />}

      {phase === "loading" && !stats ? (
        <WorkspaceState
          kind="loading"
          title="正在汇总项目进展…"
          hint="读取正文、章节、场景、事项与计划快照"
          testId="progress-loading"
        />
      ) : null}

      {phase === "error" && !stats ? (
        <LoadError message={firstError ?? "项目进展加载失败"} onRetry={retry} />
      ) : null}

      {stats && phase === "ready" && staleError ? (
        <WorkspaceState
          kind="stale-error"
          density="inline"
          title="更新失败，正在显示上次数据"
          hint={staleError}
          action={
            <button type="button" className="novel-prog-link" onClick={retry}>
              重试
            </button>
          }
          testId="progress-stale-error"
        />
      ) : null}

      {stats && refreshing && !staleError ? (
        <WorkspaceState
          kind="refreshing"
          density="inline"
          title="正在更新…"
          testId="progress-refreshing"
        />
      ) : null}

      {stats && !emptyProject ? (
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
                {genreError && !reloadHadData ? (
                  <>
                    题材读取失败{" "}
                    <button type="button" className="novel-prog-link" onClick={retry}>
                      重试
                    </button>
                  </>
                ) : (
                  <>
                    {genreLabel || "题材暂未提供"}
                    {genreError && reloadHadData ? (
                      <span className="novel-prog-hero-note">本次刷新失败</span>
                    ) : null}
                  </>
                )}
              </p>

              <div className="novel-prog-hero-progress">
                <div className="novel-prog-hero-progress-row">
                  <span className="novel-prog-field-label">整体进度</span>
                  <span className="novel-prog-field-value">
                    {targetWords
                      ? `${formatCount(stats.words ?? 0)} / ${formatCount(targetWords)} 字`
                      : `${formatCount(stats.words ?? 0)} 字`}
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
                    <span style={{ width: `${wordRate}%` }} className="novel-prog-bar-fill" />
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
                  ? `${formatCount(stats.words ?? 0)} / ${formatCount(targetWords)} 字`
                  : `${formatCount(stats.words ?? 0)} 字`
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
              value={chapterValue}
              description={chapterDescription}
              tone={chapterTone}
              action={
                chaptersError ? (
                  <button type="button" className="novel-prog-link" onClick={retry}>
                    重试
                  </button>
                ) : totalChapters > 0 || chaptersTruncated ? (
                  <button type="button" className="novel-prog-link" onClick={goManuscript}>
                    查看正文
                  </button>
                ) : undefined
              }
              testId="progress-chapters"
            />
            <DataCard
              label="场景总数"
              value={sceneValue}
              description={sceneDescription}
              tone={sceneTone}
              action={
                sceneError ? (
                  <button type="button" className="novel-prog-link" onClick={retry}>
                    重试
                  </button>
                ) : undefined
              }
              testId="progress-scenes"
            />
            <DataCard
              label="写作事项"
              value={itemValue}
              description={itemDescription}
              tone={itemTone}
              action={
                itemsError ? (
                  <button type="button" className="novel-prog-link" onClick={retry}>
                    重试
                  </button>
                ) : activeItems.length > 0 ? (
                  <button type="button" className="novel-prog-link" onClick={goItems}>
                    查看事项
                  </button>
                ) : undefined
              }
              testId="progress-items"
            />
          </div>

          {/* ── 有真实数据的区块：写作统计 / 近期动态 ──────────────────── */}
          <div className="novel-prog-detail">
            <WorkspacePanel
              title="写作统计"
              subtitle="近 7 天有保存记录的章节及其当前字数；不是按日增量。"
              testId="progress-stats"
            >
              <ul className="novel-prog-stats">
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新字数</span>
                  <span className="novel-prog-field-value">
                    {formatCount(stats.recentWords ?? 0)} 字
                  </span>
                </li>
                <li className="novel-prog-stat-row">
                  <span className="novel-prog-field-label">近 7 天更新章节</span>
                  <span className="novel-prog-field-value">{stats.recentChapters ?? 0} 章</span>
                </li>
              </ul>
              <p className="novel-prog-caption novel-meta">
                每日净增与本月产出见下方写作日历；日均与预估完稿日期不推算。
              </p>
            </WorkspacePanel>

            <WorkspacePanel title="近期动态" testId="progress-feed">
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

          {/* ── 项目计划摘要：只读，来自计划快照 ──────────────────────── */}
          <WorkspacePanel
            title="项目计划摘要"
            subtitle="阶段、里程碑、功能与交付物来自项目管理计划快照；本页只读，编辑在项目管理中进行。"
            actions={
              <button type="button" className="novel-prog-link" onClick={goProjectManagement}>
                前往项目管理
              </button>
            }
            testId="progress-plan"
          >
            {planError && !(reloadHadData && planHasContent) ? (
              <WorkspaceState
                kind="error"
                title="计划摘要读取失败"
                hint={planError}
                action={
                  <button type="button" className="novel-prog-link" onClick={retry}>
                    重试
                  </button>
                }
              />
            ) : !planHasContent ? (
              <WorkspaceState
                kind="no-data"
                title="当前项目还没有阶段、里程碑或交付物记录"
                hint="可在项目管理中维护计划阶段与里程碑；本页只做只读汇总。"
                action={
                  <button type="button" className="novel-prog-link" onClick={goProjectManagement}>
                    前往项目管理
                  </button>
                }
              />
            ) : (
              <div className="novel-prog-plan">
                {planError ? (
                  <p className="novel-prog-plan-stale novel-meta">本次刷新失败，显示上次数据</p>
                ) : null}
                <p className="novel-prog-plan-summary novel-meta">
                  阶段 {planPhases.length} · 里程碑 {planMilestones.length} · 功能{" "}
                  {featuresDone}/{planFeatures.length} · 交付物 {deliverablesAccepted}/
                  {planDeliverables.length}
                </p>
                {planPhases.length > 0 ? (
                  <ul className="novel-prog-plan-list" aria-label="阶段">
                    {planPhases.slice(0, PLAN_PREVIEW_LIMIT).map((phaseItem) => (
                      <li key={phaseItem.id} className="novel-prog-plan-item">
                        <span className="novel-prog-plan-name">
                          {phaseItem.name || "未命名阶段"}
                        </span>
                        <span className="novel-prog-plan-meta">
                          任务 {phaseItem.completedTaskCount}/{phaseItem.taskCount} · 功能{" "}
                          {phaseItem.completedFeatureCount}/{phaseItem.featureCount}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {planMilestones.length > 0 ? (
                  <ul className="novel-prog-plan-list" aria-label="里程碑">
                    {planMilestones.slice(0, PLAN_PREVIEW_LIMIT).map((milestone) => (
                      <li key={milestone.id} className="novel-prog-plan-item">
                        <span className="novel-prog-plan-name">
                          {milestone.name || "未命名里程碑"}
                        </span>
                        <span className="novel-prog-plan-meta">
                          {milestone.targetDate ? formatLocalizedDate(milestone.targetDate) : "未排期"}
                          {" · "}功能 {milestone.completedFeatureCount}/{milestone.featureCount}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="novel-prog-plan-note novel-meta">
                  完整计划、甘特排期与编辑操作在项目管理中进行；本摘要不复制计划编辑器。
                </p>
              </div>
            )}
          </WorkspacePanel>

          {/* ── 未提供能力：紧凑小卡，不占整块空态 ────────────────────── */}
          <div className="novel-prog-pending-grid" aria-label="暂未提供的统计能力">
            <article className="novel-prog-pending" aria-label="当前重点">
              <h4 className="novel-prog-pending-title">当前重点（本周）</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="重点事项尚未接入"
                hint="暂无本周重点事项勾选清单模型，重点列表暂不展示。"
              />
            </article>
            <article className="novel-prog-pending" aria-label="字数预估">
              <h4 className="novel-prog-pending-title">日均字数与完稿预估</h4>
              <WorkspaceState
                kind="unavailable"
                density="inline"
                title="暂未提供完稿预估"
                hint="本页不推算日均字数或预估完稿日期。"
              />
            </article>
          </div>
        </>
      ) : stats && emptyProject ? (
        <EmptyState
          framed
          size="lg"
          title="还没有可汇总的项目进展"
          hint="创建章节、场景并开始写作后，这里会汇总正文、章节、场景与事项进度。先回正文写下第一章，或到人物档案建立角色。"
          action={
            <button type="button" className="novel-btn" onClick={goManuscript}>
              前往正文创建章节
            </button>
          }
          secondaryAction={
            <button type="button" className="novel-btn-ghost" onClick={goCharacters}>
              去人物档案
            </button>
          }
        />
      ) : null}
      <WritingActivityCalendar projectId={projectId} archived={archived} />
    </section>
  );
}
