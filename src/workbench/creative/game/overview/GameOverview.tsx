import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronRight, GitBranch, Layers, Link2, Milestone, RefreshCw } from "lucide-react";
import type { WorkspaceProject } from "../../../../lib/bridge";
import { errorMessage } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import type { CreativeModuleId } from "../../types";
import GameContentDialog from "../GameContentDialog";
import GameRequirementsEntry from "../requirements/GameRequirementsEntry";
import { getLifecycle, stageLabel, type Lifecycle } from "../lifecycle/api";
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

export default function GameOverview({ project, ctx, onSwitchModule, onOpenItem, onOpenDevWorkbench }: Props) {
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
  const pending = stage?.gate.requirements.filter((requirement) => !requirement.met) ?? [];
  const completedLinks = ctx.links.filter((link) => link.status === "completed").length;

  return <section className="game-overview" aria-label="游戏项目概览">
    <section className="go-stage" aria-label="当前研发阶段">
      <div className="go-stage-main">
        <div className="go-stage-label"><Milestone size={16} aria-hidden="true" /> 当前研发阶段
          {stage && <span>第 {stage.iteration} 轮</span>}
        </div>
        {stage ? <>
          <h2>{stageLabel(stage, stage.stage)}</h2>
          <div className="go-stage-description">
            {stage.gate.nextStage && (stage.gate.nextStage === stage.stage
              ? <span>本阶段评审 <strong>{stage.gate.reviewLabel}</strong></span>
              : <span>下一阶段 <strong>{stageLabel(stage, stage.gate.nextStage)}</strong></span>)}
            {pending.length > 0
              ? <span>待补齐 <strong>{pending[0].label}</strong>{pending.length > 1 && ` 等 ${pending.length} 项`}</span>
              : stage.gate.ready && <span>阶段依据已齐备</span>}
          </div>
        </> : null}
        {(!current || current.loading) && <p role="status">{stage ? "正在刷新研发阶段…" : "正在读取研发阶段…"}</p>}
        {stageError && <p role="alert">{stage ? "刷新失败，仍显示上次读取的阶段" : "阶段读取失败"}：{stageError} <button type="button" className="ws-btn ws-btn-quiet"
          onClick={() => { requestedRefresh.current += 1; setAttempt((value) => value + 1); }}>重试读取阶段</button></p>}
      </div>
      <div className="go-stage-actions">
        <GameRequirementsEntry projectId={project.id} archived={archived} onSwitchModule={onSwitchModule} />
        <button type="button" className="ws-btn" onClick={() => onSwitchModule("gameLifecycle")}>查看研发生命周期 <ArrowRight size={14} /></button>
        <button type="button" className="ws-btn ws-btn-quiet" aria-label="刷新概览" data-tip="刷新概览"
          onClick={() => { requestedRefresh.current += 1; setRefreshKey((value) => value + 1); void ctx.reload(); }}><RefreshCw size={15} /></button>
      </div>
    </section>
    <div className="go-columns">
      <GameProductionOverview ctx={ctx} onOpenItem={onOpenItem} onOpenItems={() => onSwitchModule("items")} />
      <GameQualityOverview projectId={project.id} refreshKey={refreshKey} onOpenBuilds={() => onSwitchModule("builds")} onOpenAssets={() => onSwitchModule("assets")} />
    </div>
    <div className="go-support">
      <button type="button" className="go-support-link" aria-label="游戏内容对象" onClick={() => setContentOpen(true)}>
        <Layers size={17} /><span>游戏内容对象<small>系统、机制与关卡设计</small></span><ChevronRight size={15} />
      </button>
      <button type="button" className="go-support-link" aria-label="查看关联任务" onClick={() => onSwitchModule("links")}>
        <Link2 size={17} /><span>关联任务<small>{ctx.linksStatus === "error" ? "读取失败，查看任务关联" :
          ctx.linksStatus !== "ready" ? "正在读取…" : ctx.links.length ? `已完成 ${completedLinks} / ${ctx.links.length}` : "暂无关联任务"}</small></span><ChevronRight size={15} />
      </button>
      {project.devProjectId && <button type="button" className="go-support-link" onClick={onOpenDevWorkbench}>
        <GitBranch size={17} /><span>开发工作台</span><ChevronRight size={15} /></button>}
    </div>
    <p className="go-dates">创建于 {formatLocalizedDateTime(project.createdAt)}<span>项目更新于 {formatLocalizedDateTime(project.updatedAt)}</span></p>
    {contentOpen && <GameContentDialog open projectId={project.id} archived={archived} onClose={() => setContentOpen(false)} />}
  </section>;
}
