//! 游戏项目概览：阶段驾驶舱（当前阶段 + 下一阶段门禁 + 研发顺序轨道）、
//! 制作推进、质量与资源、内容对象与关联任务快捷入口。所有数字与文案来自真实数据源。

import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, ChevronRight, Layers, Link2, RefreshCw } from "lucide-react";
import type { WorkspaceProject } from "../../../../lib/bridge";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import type { CreativeModuleId } from "../../types";
import GameContentDialog from "../GameContentDialog";
import GameRequirementsEntry from "../requirements/GameRequirementsEntry";
import { getLifecycle, stageLabel, type Lifecycle } from "../lifecycle/api";
import StageRail from "./StageRail";
import GameProductionOverview from "./GameProductionOverview";
import GameQualityOverview from "./GameQualityOverview";
import "./overview.css";

interface Props {
  project: WorkspaceProject;
  ctx: WorkspaceProjectContext;
  onSwitchModule: (id: CreativeModuleId) => void;
  onOpenItem: (id: string) => void;
  onOpenDevWorkbench: () => void;
}

interface LifecycleViewState {
  projectId: string;
  stage: Lifecycle | null;
  loading: boolean;
  error: string | null;
}

export default function GameOverview({ project, ctx, onSwitchModule, onOpenItem }: Props) {
  const [lifecycle, setLifecycle] = useState<LifecycleViewState | null>(null);
  const requestedRefresh = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const [refreshKey, setRefreshKey] = useState(0);
  const [contentOpen, setContentOpen] = useState(false);
  const archived = project.status === "archived";
  const projectId = project.id;

  useEffect(() => {
    let active = true;
    const request = requestedRefresh.current;
    const isCurrent = () => active && request === requestedRefresh.current;
    setLifecycle((previous) => ({
      projectId, stage: previous?.projectId === projectId ? previous.stage : null, loading: true, error: null,
    }));
    void getLifecycle(projectId).then((data) => {
      if (!isCurrent()) return;
      if (data.projectId !== projectId) throw new Error("研发阶段数据与当前项目不匹配");
      setLifecycle({ projectId, stage: data, loading: false, error: null });
    }).catch((err) => {
      if (!isCurrent()) return;
      setLifecycle((previous) => ({
        projectId, stage: previous?.projectId === projectId ? previous.stage : null, loading: false, error: errorMessage(err),
      }));
    });
    return () => { active = false; };
  }, [projectId, attempt, refreshKey]);

  // A render for a new project can happen before the previous effect is cleaned up.
  // Only a snapshot explicitly owned by this project may contribute to its UI.
  const current = lifecycle?.projectId === projectId ? lifecycle : null;
  const stage = current?.stage ?? null;
  const stageError = current?.error;

  const requirements = stage?.gate.requirements ?? [];
  const pending = requirements.filter((requirement) => !requirement.met);
  const metCount = requirements.length - pending.length;
  const gatePercent = requirements.length ? Math.round((metCount * 100) / requirements.length) : 0;
  const evidenceForCurrent = stage ? stage.evidence.filter((record) => record.stage === stage.stage).length : 0;

  const completedLinks = ctx.links.filter((link) => link.status === "completed").length;
  const linksPercent = ctx.links.length ? Math.round((completedLinks * 100) / ctx.links.length) : 0;
  const linksSubtitle =
    ctx.linksStatus === "error" ? "读取失败，查看任务关联"
      : ctx.linksStatus !== "ready" ? "正在读取…"
        : ctx.links.length === 0 ? "暂无关联任务"
          : `已完成 ${completedLinks} / ${ctx.links.length} · ${ctx.links.length - completedLinks} 项仍在推进`;

  const refresh = () => {
    requestedRefresh.current += 1;
    setRefreshKey((value) => value + 1);
    void ctx.reload();
  };

  return <section className="game-overview" aria-label="游戏项目概览">
    <section className="hero-card" aria-label="当前研发阶段与下一阶段门禁">
      <div className="hero-top">
        <div className="hero-main">
          <div className="hero-kicker">
            <span className="live-dot" aria-hidden="true" />
            <span>当前研发阶段</span>
            {stage && <span className="kicker-sep" aria-hidden="true" />}
            {stage && <span className="kicker-iter">第 {stage.iteration} 轮</span>}
          </div>

          {stage ? (
            <>
              <div className="hero-title-row">
                <h2 className="hero-title">{stageLabel(stage, stage.stage)}</h2>
                <span className="stage-now">进行中</span>
              </div>
              <p className="hero-desc">
                {pending.length > 0
                  ? <>待补齐 <strong>{pending[0].label}</strong>{pending.length > 1 ? ` 等 ${pending.length} 项` : ""}</>
                  : stage.gate.ready ? "阶段依据已齐备" : (stage.gate.reviewLabel ? `本阶段评审 ${stage.gate.reviewLabel}` : "")}
              </p>
              <div className="hero-meta">
                <span>阶段证据 {evidenceForCurrent} 项</span>
                {stage.gate.reviewLabel && <span>评审：{stage.gate.reviewLabel}</span>}
              </div>
            </>
          ) : null}

          {(!current || current.loading) && <p role="status">{stage ? "正在刷新研发阶段…" : "正在读取研发阶段…"}</p>}
          {stageError && <p role="alert">
            {stage ? "刷新失败，仍显示上次读取的阶段" : "阶段读取失败"}：{stageError}
            <button type="button" className="ws-btn ws-btn-quiet" onClick={() => { requestedRefresh.current += 1; setAttempt((value) => value + 1); }}>
              重试读取阶段
            </button>
          </p>}

          <div className="hero-actions">
            <GameRequirementsEntry projectId={project.id} archived={archived} onSwitchModule={onSwitchModule} />
            <button type="button" className="ws-btn" onClick={() => onSwitchModule("gameLifecycle")}>
              查看研发阶段 <ArrowRight size={14} aria-hidden="true" />
            </button>
            <button type="button" className="ws-btn ws-btn-quiet" aria-label="刷新概览" data-tip="刷新概览（阶段、门禁、事项、质量与资源）" onClick={refresh}>
              <RefreshCw size={15} aria-hidden="true" />
            </button>
          </div>
        </div>

        {stage && (
          <aside className="gate-panel" aria-label="下一阶段门禁">
            <div className="gate-head">
              <div className="gate-head-copy">
                <div className="gate-overline">{stage.gate.nextStage ? "下一阶段" : "当前阶段评审"}</div>
                <h3 className="gate-title">
                  {stage.gate.nextStage ? stageLabel(stage, stage.gate.nextStage) : stageLabel(stage, stage.stage)}
                </h3>
              </div>
              <div className="gate-fraction" aria-label={`阶段门禁已满足 ${metCount} 项，共 ${requirements.length} 项`}>
                <strong>{metCount}</strong><span> / {requirements.length}</span>
              </div>
            </div>
            <div
              className="gate-bar"
              role="progressbar"
              aria-label="阶段门禁完成度"
              aria-valuemin={0}
              aria-valuemax={requirements.length}
              aria-valuenow={metCount}
            >
              <i style={{ width: `${gatePercent}%` }} />
            </div>
            <p className="gate-caption">
              {requirements.length === 0 ? "暂无门禁要求"
                : pending.length > 0 ? `还有 ${pending.length} 项待补齐，全部满足后可申请阶段评审`
                  : "阶段依据已齐备，可申请阶段评审"}
            </p>
            {pending.length > 0 && (
              <ul className="gate-list">
                {pending.map((requirement) => {
                  const blocker = requirement.blockers?.[0];
                  const copy = (
                    <>
                      <span className="gate-item-ic" aria-hidden="true"><AlertTriangle size={13} /></span>
                      <span className="gate-item-copy">
                        <strong>{requirement.label}</strong>
                        {requirement.reason && <small>{requirement.reason}</small>}
                      </span>
                      {blocker && <ChevronRight size={13} className="gate-chev" aria-hidden="true" />}
                    </>
                  );
                  return (
                    <li key={`${requirement.kind}:${requirement.label}`}>
                      {blocker ? (
                        <button type="button" className="gate-item" onClick={() => onOpenItem(blocker.id)}>
                          {copy}
                        </button>
                      ) : (
                        <div className="gate-item">{copy}</div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </aside>
        )}
      </div>

      {stage && <StageRail lifecycle={stage} onSwitchModule={onSwitchModule} />}
    </section>

    <div className="overview-grid">
      <GameProductionOverview ctx={ctx} onOpenItem={onOpenItem} onOpenItems={() => onSwitchModule("items")} />
      <GameQualityOverview
        projectId={project.id}
        refreshKey={refreshKey}
        onOpenBuilds={() => onSwitchModule("builds")}
        onOpenAssets={() => onSwitchModule("assets")}
      />
    </div>

    <div className="quick-bar">
      <button type="button" className="quick-item" aria-label="游戏内容对象" onClick={() => setContentOpen(true)}>
        <span className="quick-icon" aria-hidden="true"><Layers size={16} /></span>
        <span className="quick-copy">
          <strong>游戏内容对象</strong>
          <small>系统、机制与关卡设计基线</small>
        </span>
        <ChevronRight size={15} className="quick-chev" aria-hidden="true" />
      </button>
      <span className="quick-divider" aria-hidden="true" />
      <button type="button" className="quick-item" aria-label="查看关联任务" onClick={() => onSwitchModule("links")}>
        <span className="quick-icon" aria-hidden="true"><Link2 size={16} /></span>
        <span className="quick-copy">
          <strong>关联任务</strong>
          <small>{linksSubtitle}</small>
        </span>
        <span className="quick-progress" role="img" aria-label={`关联任务完成 ${completedLinks} / ${ctx.links.length}`}>
          <i style={{ width: `${linksPercent}%` }} />
        </span>
        <ChevronRight size={15} className="quick-chev" aria-hidden="true" />
      </button>
    </div>

    <p className="dates">
      <span>创建于 {formatLocalizedDateTime(project.createdAt)}</span>
      <span>项目更新于 {formatLocalizedDateTime(project.updatedAt)}</span>
    </p>

    {contentOpen && <GameContentDialog open projectId={project.id} archived={archived} onClose={() => setContentOpen(false)} />}
  </section>;
}
