//! 漫剧工作空间概览：只做真实数据的生产控制台。
//!
//! 数据来源全部是既有只读 IPC：`comic_overview_stats` 聚合指标 + 剧集/镜头/
//! 角色/场景/素材/生成记录/模板/Skill 快照列表。不伪造进度、不写库、不触发生成。
//! 统计点击只做模块跳转；不额外发明筛选参数。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Clapperboard,
  FileUp,
  Film,
  History,
  Image as ImageIcon,
  Layers3,
  Sparkles,
  Users,
  Wand2,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import {
  comicCharacterList,
  comicEpisodeList,
  comicGenerationRecordList,
  comicOverviewStats,
  comicPromptTemplateList,
  comicSceneList,
  comicShotList,
  comicSkillSnapshotList,
} from "./ipc";
import {
  EPISODE_STATUS_LABELS,
  SHOT_STATUS_LABELS,
  type ComicCharacter,
  type ComicEpisode,
  type ComicGenerationRun,
  type ComicOverviewStats,
  type ComicPromptTemplate,
  type ComicScene,
  type ComicShot,
  type ComicSkillSnapshot,
} from "./types";
import { buildEpisodeShotStats } from "./shotStats";
import { errorText } from "./shared";
import {
  ComicEmpty,
  ComicMetric,
  ComicPanel,
  ComicWorkspace,
  ComicWorkspaceHeader,
} from "./workspaceUI";

interface OverviewData {
  stats: ComicOverviewStats | null;
  episodes: ComicEpisode[];
  shots: ComicShot[];
  characters: ComicCharacter[];
  scenes: ComicScene[];
  runs: ComicGenerationRun[];
  templates: ComicPromptTemplate[];
  snapshots: ComicSkillSnapshot[];
}

const EMPTY_DATA: OverviewData = {
  stats: null,
  episodes: [],
  shots: [],
  characters: [],
  scenes: [],
  runs: [],
  templates: [],
  snapshots: [],
};

type OverviewSource =
  | "stats"
  | "episodes"
  | "shots"
  | "characters"
  | "scenes"
  | "runs"
  | "templates"
  | "snapshots";

type OverviewErrors = Partial<Record<OverviewSource, string>>;

const SOURCE_LABELS: Record<OverviewSource, string> = {
  stats: "项目统计",
  episodes: "剧集",
  shots: "分镜",
  characters: "角色",
  scenes: "场景",
  runs: "最近生成",
  templates: "Prompt 模板",
  snapshots: "Skill 快照",
};

function formatTime(value: string | null): string {
  if (!value) return "暂无数据更新";
  try {
    return new Date(value).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return value;
  }
}

function progressOf(done: number, total: number): number {
  return total > 0 ? Math.round((done / total) * 100) : 0;
}

/** 单区读取失败的内联提示；只替换失败区域，不让整个控制台变成错误页。 */
function SectionUnavailable({
  label,
  onRetry,
}: {
  label: string;
  onRetry: () => void;
}) {
  return (
    <div className="comic-overview-unavailable" role="status">
      <span>{label}读取失败，当前区域数据不可用。</span>
      <button type="button" className="ws-btn ws-btn-quiet" onClick={onRetry}>
        重试
      </button>
    </div>
  );
}

export function ComicOverviewPanel({
  projectId,
  projectName,
  archived,
  switchModule,
}: CreativeModuleProps) {
  const [data, setData] = useState<OverviewData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [errors, setErrors] = useState<OverviewErrors>({});
  const requestSeq = useRef(0);

  const load = useCallback(async () => {
    // 项目切换后晚到的旧请求不得覆盖新项目数据：只允许最后一次请求提交结果。
    const seq = ++requestSeq.current;
    setLoading(true);
    setErrors({});
    const results = await Promise.allSettled([
      comicOverviewStats(projectId),
      comicEpisodeList(projectId),
      comicShotList(projectId, null),
      comicCharacterList(projectId),
      comicSceneList(projectId),
      comicGenerationRecordList(projectId),
      comicPromptTemplateList(projectId),
      comicSkillSnapshotList(projectId),
    ]);
    if (seq !== requestSeq.current) return;

    const nextErrors: OverviewErrors = {};
    const note = (source: OverviewSource, result: PromiseSettledResult<unknown>) => {
      if (result.status === "rejected") nextErrors[source] = errorText(result.reason);
    };
    const [statsResult, episodeResult, shotResult, characterResult, sceneResult, runResult, templateResult, snapshotResult] =
      results;
    note("stats", statsResult);
    note("episodes", episodeResult);
    note("shots", shotResult);
    note("characters", characterResult);
    note("scenes", sceneResult);
    note("runs", runResult);
    note("templates", templateResult);
    note("snapshots", snapshotResult);

    setData({
      stats: statsResult.status === "fulfilled" ? statsResult.value : null,
      episodes: episodeResult.status === "fulfilled" ? episodeResult.value.episodes ?? [] : [],
      shots: shotResult.status === "fulfilled" ? shotResult.value.shots ?? [] : [],
      characters: characterResult.status === "fulfilled" ? characterResult.value.characters ?? [] : [],
      scenes: sceneResult.status === "fulfilled" ? sceneResult.value.scenes ?? [] : [],
      runs: runResult.status === "fulfilled" ? runResult.value.runs ?? [] : [],
      templates: templateResult.status === "fulfilled" ? templateResult.value.templates ?? [] : [],
      snapshots: snapshotResult.status === "fulfilled" ? snapshotResult.value.snapshots ?? [] : [],
    });
    setErrors(nextErrors);
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    // 切项目时立即清空旧项目视图，并在卸载/切换时使在途请求失效。
    setData(EMPTY_DATA);
    setErrors({});
    void load();
    return () => {
      requestSeq.current += 1;
    };
  }, [load]);

  const shotStats = useMemo(() => buildEpisodeShotStats(data.shots), [data.shots]);
  const completedEpisodes = useMemo(
    () =>
      data.episodes.filter((episode) => {
        const stats = shotStats.get(episode.id);
        return stats ? stats.total > 0 && stats.done === stats.total : episode.status === "done";
      }).length,
    [data.episodes, shotStats],
  );

  const pendingEpisodes = useMemo(
    () =>
      [...data.episodes]
        .map((episode) => {
          const stats = shotStats.get(episode.id);
          return {
            episode,
            stats,
            ratio: stats ? progressOf(stats.done, stats.total) : episode.progress,
          };
        })
        .filter(({ episode, ratio }) => episode.status !== "done" && ratio < 100)
        .sort((a, b) => a.ratio - b.ratio || a.episode.sortOrder - b.episode.sortOrder)
        .slice(0, 5),
    [data.episodes, shotStats],
  );

  const recentRuns = useMemo(
    () =>
      [...data.runs]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 5),
    [data.runs],
  );

  const stats = data.stats;
  const failedSources = Object.keys(errors) as OverviewSource[];
  const metric = (fromStats: number | undefined, fallback: number | undefined) =>
    fromStats ?? fallback ?? "—";
  const adoptedMedia = metric(stats?.adoptedMediaCount, undefined);
  const shotCount = metric(
    stats?.shotCount,
    errors.shots ? undefined : data.shots.length,
  );
  const completedShots = metric(
    stats?.completedShotCount,
    errors.shots ? undefined : data.shots.filter((shot) => shot.status === "done").length,
  );
  const doingShots = metric(
    stats?.doingShotCount,
    errors.shots ? undefined : data.shots.filter((shot) => shot.status === "doing").length,
  );
  const pendingShots = metric(
    stats?.pendingShotCount,
    errors.shots ? undefined : data.shots.filter((shot) => shot.status === "todo").length,
  );
  const blockedShots = metric(
    stats?.blockedShotCount,
    errors.shots ? undefined : data.shots.filter((shot) => shot.status === "blocked").length,
  );
  const characterCount = metric(
    stats?.characterCount,
    errors.characters ? undefined : data.characters.length,
  );
  const sceneCount = metric(
    stats?.sceneCount,
    errors.scenes ? undefined : data.scenes.length,
  );
  const mediaCount = metric(stats?.mediaCount, undefined);
  const templateCount = metric(undefined, errors.templates ? undefined : data.templates.length);
  const snapshotCount = metric(undefined, errors.snapshots ? undefined : data.snapshots.length);

  return (
    <ComicWorkspace>
      <ComicWorkspaceHeader
        eyebrow="AI 漫剧 · 生产控制台"
        title={projectName || "未命名项目"}
        meta={
          <>
            <span>{loading ? "正在读取真实数据…" : `更新 ${formatTime(stats?.updatedAt ?? null)}`}</span>
            {archived ? <span>项目已归档 · 只读</span> : null}
          </>
        }
        description="从剧集、分镜和素材的真实状态出发，先处理最靠近交付的镜头；所有统计均来自数据库，不预估完成率。"
        actions={
          <>
            <button
              type="button"
              className="ws-btn ws-btn-primary"
              onClick={() => switchModule("episodes")}
            >
              <Clapperboard size={13} aria-hidden="true" /> 管理剧集
            </button>
            <button type="button" className="ws-btn" onClick={() => switchModule("shots")}>
              <Film size={13} aria-hidden="true" /> 打开分镜
            </button>
          </>
        }
      />

      {failedSources.length > 0 ? (
        <div className="comic-overview-warnings" role="alert">
          <span>
            部分数据读取失败（{failedSources.map((source) => SOURCE_LABELS[source]).join("、")}）。
            控制台保留其余可用区域，失败项显示为“—”，不当作 0。
          </span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void load()}>
            重试
          </button>
        </div>
      ) : null}

      <div className="comic-overview-metrics" aria-label="项目核心指标">
        <ComicMetric
          label="剧集"
          value={metric(stats?.episodeCount, errors.episodes ? undefined : data.episodes.length)}
          onClick={() => switchModule("episodes")}
        />
        <ComicMetric label="镜头总数" value={shotCount} onClick={() => switchModule("shots")} />
        <ComicMetric
          label="已完成镜头"
          value={completedShots}
          onClick={() => switchModule("shots")}
        />
        <ComicMetric label="制作中" value={doingShots} onClick={() => switchModule("shots")} />
        <ComicMetric label="待处理" value={pendingShots} onClick={() => switchModule("shots")} />
        <ComicMetric label="阻塞" value={blockedShots} onClick={() => switchModule("shots")} />
        <ComicMetric
          label="素材版本"
          value={mediaCount}
          onClick={() => switchModule("assets")}
        />
        <ComicMetric
          label="采用素材"
          value={adoptedMedia}
          onClick={() => switchModule("assets")}
        />
      </div>

      <div className="comic-overview-grid">
        <ComicPanel
          title="剧集制作进度"
          meta={
            loading
              ? "加载中…"
              : errors.episodes
                ? "数据读取失败"
                : `${data.episodes.length} 集 · ${completedEpisodes} 集已完成`
          }
          className="comic-overview-episodes"
          ariaLabel="剧集制作进度"
        >
          {errors.episodes ? (
            <SectionUnavailable label="剧集" onRetry={() => void load()} />
          ) : data.episodes.length === 0 ? (
            <ComicEmpty
              title="还没有剧集"
              hint="先建立第一集，再把剧集拆成可分镜的镜头。"
              action={
                <button type="button" className="ws-btn ws-btn-primary" onClick={() => switchModule("episodes")}>
                  新建剧集
                </button>
              }
            />
          ) : (
            <ul className="comic-overview-episode-list">
              {data.episodes.map((episode) => {
                const episodeStats = shotStats.get(episode.id);
                const ratio = episodeStats
                  ? progressOf(episodeStats.done, episodeStats.total)
                  : episode.progress;
                return (
                  <li key={episode.id}>
                    <button
                      type="button"
                      className="comic-overview-episode"
                      onClick={() => switchModule("episodes")}
                    >
                      <span className="comic-overview-episode-title">
                        第 {episode.episodeNo} 集 · {episode.title}
                      </span>
                      <span className="comic-overview-episode-meta">
                        {EPISODE_STATUS_LABELS[episode.status]} · {episode.shotCount} 镜头 ·
                        完成 {episodeStats?.done ?? 0}/{episodeStats?.total ?? episode.shotCount}
                      </span>
                      <span className="comic-overview-progress" aria-hidden="true">
                        <span style={{ width: `${ratio}%` }} />
                      </span>
                      <span className="comic-overview-episode-ratio">{ratio}%</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </ComicPanel>

        <ComicPanel title="镜头分布" meta="按真实状态" ariaLabel="镜头分布">
          {errors.shots ? (
            <SectionUnavailable label="分镜" onRetry={() => void load()} />
          ) : (
            <div className="comic-overview-bars">
              {(["done", "doing", "todo", "blocked"] as const).map((status) => {
                const count = data.shots.filter((shot) => shot.status === status).length;
                const total = data.shots.length;
                return (
                  <div className="comic-overview-bar-row" key={status}>
                    <span className="comic-overview-bar-label">{SHOT_STATUS_LABELS[status]}</span>
                    <span className="comic-overview-bar-track" aria-hidden="true">
                      <span
                        data-status={status}
                        style={{ width: total ? `${Math.round((count / total) * 100)}%` : "0%" }}
                      />
                    </span>
                    <strong>{count}</strong>
                  </div>
                );
              })}
            </div>
          )}
          <dl className="comic-overview-facts">
            <div>
              <dt>角色档案</dt>
              <dd>{characterCount}</dd>
            </div>
            <div>
              <dt>场景档案</dt>
              <dd>{sceneCount}</dd>
            </div>
            <div>
              <dt>已采用素材</dt>
              <dd>{adoptedMedia}</dd>
            </div>
          </dl>
        </ComicPanel>

        <ComicPanel
          title="今日重点"
          meta={
            errors.episodes || errors.shots
              ? "数据读取失败"
              : pendingEpisodes.length
                ? `${pendingEpisodes.length} 集待推进`
                : "没有滞留剧集"
          }
          ariaLabel="今日重点"
        >
          {errors.episodes || errors.shots ? (
            <SectionUnavailable label="剧集/分镜" onRetry={() => void load()} />
          ) : pendingEpisodes.length === 0 ? (
            <ComicEmpty title="没有需要立刻推进的剧集" hint="已完成的剧集不会再出现在待办里。" />
          ) : (
            <ul className="comic-overview-focus-list">
              {pendingEpisodes.map(({ episode, stats: episodeStats, ratio }) => (
                <li key={episode.id}>
                  <span className="comic-overview-focus-title">
                    第 {episode.episodeNo} 集 · {episode.title}
                  </span>
                  <span className="comic-overview-focus-meta">
                    {ratio}% 完成
                    {episodeStats && episodeStats.todo + episodeStats.doing > 0
                      ? ` · ${episodeStats.todo + episodeStats.doing} 个镜头未收口`
                      : ""}
                    {episodeStats && episodeStats.blocked > 0
                      ? ` · ${episodeStats.blocked} 个阻塞`
                      : ""}
                  </span>
                  <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("shots")}>
                    去分镜
                  </button>
                </li>
              ))}
            </ul>
          )}
        </ComicPanel>

        <ComicPanel
          title="最近活动"
          meta={errors.runs ? "数据读取失败" : `${recentRuns.length} 条外部生成记录`}
          className="comic-overview-activity"
          ariaLabel="最近活动"
        >
          {errors.runs ? (
            <SectionUnavailable label="最近生成记录" onRetry={() => void load()} />
          ) : recentRuns.length === 0 ? (
            <ComicEmpty
              title="还没有外部生成记录"
              hint="真实模型调用不在本模块内伪造；外部生成完成后到素材模块登记。"
              action={
                <button type="button" className="ws-btn" onClick={() => switchModule("assets")}>
                  打开生成登记
                </button>
              }
            />
          ) : (
            <ul className="comic-overview-activity-list">
              {recentRuns.map((run) => (
                <li key={run.id}>
                  <span className="comic-overview-activity-title">
                    {run.episodeTitle}
                    {run.shotNo ? ` · 镜头 ${run.shotNo}` : " · 整集"}
                  </span>
                  <span className="comic-overview-activity-meta">
                    {run.promptTemplateName} v{run.promptVersionNo} · {run.modelProvider}
                    {run.modelName ? ` ${run.modelName}` : ""} · {formatTime(run.createdAt)}
                  </span>
                  <span className="comic-overview-activity-output">
                    {run.outputMediaIds.length} 个产物
                  </span>
                </li>
              ))}
            </ul>
          )}
        </ComicPanel>

        <ComicPanel title="资源入口" meta="真实模块跳转" ariaLabel="资源入口">
          <div className="comic-overview-shortcuts">
            <button type="button" className="comic-overview-shortcut" onClick={() => switchModule("characters")}>
              <Users size={15} aria-hidden="true" />
              <span>
                <strong>角色与场景</strong>
                <em>{characterCount} 个角色 · {sceneCount} 个场景</em>
              </span>
            </button>
            <button type="button" className="comic-overview-shortcut" onClick={() => switchModule("assets")}>
              <ImageIcon size={15} aria-hidden="true" />
              <span>
                <strong>素材与产物</strong>
                <em>{mediaCount} 个版本 · {adoptedMedia} 个采用</em>
              </span>
            </button>
            <button type="button" className="comic-overview-shortcut" onClick={() => switchModule("prompts")}>
              <Sparkles size={15} aria-hidden="true" />
              <span>
                <strong>提示词与 Skill</strong>
                <em>{templateCount} 个模板 · {snapshotCount} 个快照</em>
              </span>
            </button>
            <button type="button" className="comic-overview-shortcut" onClick={() => switchModule("shots")}>
              <Layers3 size={15} aria-hidden="true" />
              <span>
                <strong>分镜工作台</strong>
                <em>{shotCount} 个镜头 · {completedShots} 个完成</em>
              </span>
            </button>
          </div>
        </ComicPanel>

        <ComicPanel title="角色与场景速览" meta="只读档案" ariaLabel="角色与场景速览">
          {errors.characters && errors.scenes ? (
            <SectionUnavailable label="角色与场景" onRetry={() => void load()} />
          ) : data.characters.length === 0 && data.scenes.length === 0 ? (
            <ComicEmpty
              title="还没有角色或场景档案"
              hint="角色与场景是分镜可选项的基础，不会自动从剧本猜测。"
              action={
                <button type="button" className="ws-btn" onClick={() => switchModule("characters")}>
                  建立档案
                </button>
              }
            />
          ) : (
            <div className="comic-overview-people">
              <div>
                <span className="comic-overview-people-label">角色</span>
                {errors.characters ? (
                  <span className="comic-overview-people-error">角色读取失败</span>
                ) : (
                  <ul>
                    {data.characters.slice(0, 5).map((character) => (
                      <li key={character.id}>
                        <strong>{character.name}</strong>
                        <span>{character.role || "未填写定位"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div>
                <span className="comic-overview-people-label">场景</span>
                {errors.scenes ? (
                  <span className="comic-overview-people-error">场景读取失败</span>
                ) : (
                  <ul>
                    {data.scenes.slice(0, 5).map((scene) => (
                      <li key={scene.id}>
                        <strong>{scene.name}</strong>
                        <span>{scene.description || "未填写描述"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </ComicPanel>
      </div>

      {/* 快捷工具固定在控制台底部，不占用业务面板滚动区，也不会遮住内容。 */}
      <div className="comic-overview-toolsbar" aria-label="AI 创作工具快捷入口">
        <span className="comic-overview-toolsbar-label">
          <Sparkles size={13} aria-hidden="true" /> AI 创作工具
        </span>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("prompts")}>
          <BookOpen size={13} aria-hidden="true" /> 提示词模板
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("comicWorkflow")}>
          <Layers3 size={13} aria-hidden="true" /> 工作流画布
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("prompts")}>
          <History size={13} aria-hidden="true" /> Skill 快照
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("assets")}>
          <Wand2 size={13} aria-hidden="true" /> 外部生成登记
        </button>
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => switchModule("assets")}>
          <FileUp size={13} aria-hidden="true" /> 产物导入
        </button>
      </div>
    </ComicWorkspace>
  );
}
