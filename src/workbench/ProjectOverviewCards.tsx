//! 项目概览的通用卡片渲染（项目信息 / 事项 / 关联任务 / 开发项目 / Git / Agent /
//! 验收入口 / 剧集进度 / 未接入能力）。从 ProjectWorkspacePanel 拆出：只渲染壳层
//! 已持有的上下文与快照，不自行发起 IPC；颜色沿用项目语义 Token。

import { useMemo } from "react";
import {
  ArrowUpRight,
  FolderOpen,
  GitBranch,
  Loader2,
  RefreshCw,
} from "lucide-react";

import type { WorkspaceProject } from "../lib/bridge";
import { formatLocalizedDateTime } from "../i18n/format";
import type {
  WorkspaceDevContext,
  WorkspaceProjectContext,
} from "../workspace/useWorkspaceProjectContext";
import {
  CAPABILITY_STATE_LABEL,
  WORKSPACE_CAPABILITIES,
  canInvokeCapability,
  type WorkspaceCard,
  type WorkspaceProfile,
} from "../workspace/workspaceProfiles";
import { ITEM_STATUS_LABEL } from "./projectPanelText";

/** 概览「Agent 实时快照」卡片的只读统计（运行中 / 等待 / 失败）。 */
export interface AgentSummary {
  running: number;
  waiting: number;
  failed: number;
  truncated: boolean;
  at: string;
}

export interface ProjectOverviewCardsProps {
  card: WorkspaceCard;
  ctx: WorkspaceProjectContext;
  project: WorkspaceProject;
  profile: WorkspaceProfile;
  devContext: WorkspaceDevContext;
  /** Git 探测摘要，父级按 devContext 统一计算，卡片只负责展示。 */
  gitSummary: { tone: "ok" | "warn" | "error" | "muted"; text: string };
  agents: AgentSummary | null;
  agentLoading: boolean;
  agentError: string | null;
  onReloadAgents: () => void;
  onOpenFolder: (path: string) => void;
  onSwitchModule: (id: string) => void;
  onOpenDevWorkbench: () => void;
  onNavigateWorkbench: () => void;
}

export default function ProjectOverviewCards({
  card,
  ctx,
  project,
  profile,
  devContext,
  gitSummary,
  agents,
  agentLoading,
  agentError,
  onReloadAgents,
  onOpenFolder,
  onSwitchModule,
  onOpenDevWorkbench,
  onNavigateWorkbench,
}: ProjectOverviewCardsProps) {
  const itemCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const it of ctx.items) counts[it.status] = (counts[it.status] ?? 0) + 1;
    return counts;
  }, [ctx.items]);

  const cardBody = (card: WorkspaceCard) => {
    const cap = WORKSPACE_CAPABILITIES[card.capability];
    const contextReadFailed = (label: string, hasStaleData: boolean) => {
      const reason = ctx.error ?? "未知错误";
      return (
        <div className="ws-state" data-tone={hasStaleData ? "warn" : "error"}>
          <span className="ws-flex">
            {hasStaleData
              ? `上次成功数据；本次刷新失败：${reason}`
              : `${label}读取失败：${reason}`}
          </span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void ctx.reload()}>
            重试
          </button>
        </div>
      );
    };
    // 「后续创作功能」是纯说明卡片：只列该类型 planned/unavailable 的能力，
    // 不带任何动作，因此在 planned 状态下也允许渲染；其余卡片仍受
    // canInvokeCapability 闸门约束（planned/unavailable 不得给出可点击入口）。
    if (card.body === "roadmap") {
      const pending = profile.capabilities
        .map((id) => WORKSPACE_CAPABILITIES[id])
        .filter((c) => c.state === "planned" || c.state === "unavailable");
      return (
        <>
          {pending.length === 0 && <div className="ws-empty">本类型暂无登记的计划能力</div>}
          {pending.map((c) => (
            <div key={c.id} className="ws-row">
              <span className="ws-flex">{c.label}</span>
              <span className="ws-badge">{CAPABILITY_STATE_LABEL[c.state]}</span>
            </div>
          ))}
          <div className="ws-meta">
            本阶段只接入项目类型与既有事项/任务关联；以上能力尚无适配器，不提供可点击入口。
          </div>
        </>
      );
    }
    const usable = canInvokeCapability(profile.kind, card.capability);
    if (!usable) {
      return (
        <div className="ws-state" data-tone="muted">
          <span className="ws-badge">{CAPABILITY_STATE_LABEL[cap.state]}</span>
          <span>{cap.fallback ?? "该能力当前不可用"}</span>
        </div>
      );
    }
    switch (card.body) {
      case "project":
        if (!project) return null;
        return (
          <>
            <div className="ws-row"><span>类型</span><strong>{profile.label}</strong></div>
            <div className="ws-row"><span>状态</span><strong>{project.status === "archived" ? "已归档" : "进行中"}</strong></div>
            <div className="ws-row"><span>事项</span><strong>{ctx.status === "ready" ? ctx.items.length : "—"}</strong></div>
            <div className="ws-row"><span>关联任务</span><strong>{ctx.status === "ready" ? ctx.links.length : "—"}</strong></div>
            <div className="ws-row">
              <span>工作目录</span>
              <span className="ws-path">{project.rootPath || "未设置"}</span>
              {project.rootPath && project.rootExists && (
                <button className="ws-btn" onClick={() => void onOpenFolder(project.rootPath)}>
                  <FolderOpen size={12} /> 打开
                </button>
              )}
            </div>
            {project.rootPath && !project.rootExists && (
              <div className="ws-state" data-tone="error">工作目录不存在（登记仍保留，可重新指定路径）</div>
            )}
          </>
        );
      case "note":
        if (!project) return null;
        return project.note ? (
          <div className="ws-meta">{project.note}</div>
        ) : (
          <div className="ws-empty">未填写项目简介；可在「项目设置」的备注里补充。</div>
        );
      case "items": {
        const hasItems = ctx.items.length > 0;
        return (
          <>
            {(ctx.status === "loading" || ctx.status === "idle") && (
              <div className="ws-state" data-tone="muted">
                <Loader2 size={12} className="ws-spin" /> 正在加载事项…
              </div>
            )}
            {ctx.status === "error" && contextReadFailed(card.title, hasItems)}
            {ctx.status === "ready" && !hasItems && (
              <div className="ws-empty">暂无事项</div>
            )}
            {hasItems && ctx.items.slice(0, 6).map((it) => (
              <div key={it.id} className="ws-row">
                <span className="ws-flex" title={it.title}>{it.title}</span>
                {it.stage && <span className="ws-badge">{it.stage}</span>}
                <span className="ws-badge">{ITEM_STATUS_LABEL[it.status] ?? it.status}</span>
              </div>
            ))}
            {hasItems && (
              <div className="ws-meta">
                {Object.entries(itemCounts).map(([k, v]) => `${ITEM_STATUS_LABEL[k] ?? k} ${v}`).join(" · ")}
              </div>
            )}
          </>
        );
      }
      case "links": {
        const hasLinks = ctx.links.length > 0;
        return (
          <>
            {(ctx.status === "loading" || ctx.status === "idle") && (
              <div className="ws-state" data-tone="muted">
                <Loader2 size={12} className="ws-spin" /> 正在加载关联任务…
              </div>
            )}
            {ctx.status === "error" && contextReadFailed(card.title, hasLinks)}
            {ctx.status === "ready" && !hasLinks && (
              <div className="ws-empty">暂无关联任务</div>
            )}
            {hasLinks && ctx.links.slice(0, 6).map((l) => (
              <div key={l.taskId} className="ws-row">
                <span className="ws-flex" title={l.title}>{l.title}</span>
                <span className="ws-badge">{l.status}</span>
              </div>
            ))}
            {hasLinks && ctx.links.length > 6 && (
              <div className="ws-meta">共 {ctx.links.length} 条关联</div>
            )}
          </>
        );
      }
      case "devProject": {
        if (!project?.devProjectId) {
          return (
            <div className="ws-state" data-tone="muted">
              <span>未关联开发项目</span>
              <button className="ws-btn" onClick={() => void onSwitchModule("settings")}>去关联</button>
            </div>
          );
        }
        return (
          <>
            <div className="ws-fact-list">
              <div className="ws-fact">
                <span>状态</span>
                <strong>{project.status === "archived" ? "已归档" : "进行中"}</strong>
              </div>
              <div className="ws-fact">
                <span>关联仓库</span>
                <strong>{devContext.devProject?.name ?? project.devProjectName ?? "（已失效）"}</strong>
              </div>
              <div className="ws-fact">
                <span>工作目录</span>
                {project.rootPath ? (
                  <span className="ws-path ws-path-clamp" data-tip={project.rootPath}>{project.rootPath}</span>
                ) : (
                  <strong>未设置</strong>
                )}
              </div>
              <div className="ws-fact">
                <span>最近更新</span>
                <strong>{formatLocalizedDateTime(project.updatedAt)}</strong>
              </div>
            </div>
            {devContext.status === "missing" && (
              <div className="ws-state" data-tone="error">{devContext.reason}</div>
            )}
            {devContext.status === "error" && (
              <div className="ws-state" data-tone="error">读取开发项目失败：{devContext.error}</div>
            )}
            {devContext.devProject && !devContext.devProject.exists && (
              <div className="ws-state" data-tone="error">开发项目根目录不存在</div>
            )}
            <div className="ws-dev-actions">
              <button className="ws-btn ws-btn-primary" onClick={() => onOpenDevWorkbench()}>
                <GitBranch size={12} /> 在开发工作台打开
              </button>
              {devContext.status === "ready" && (
                <button className="ws-btn" onClick={() => void devContext.refresh()}>
                  <RefreshCw size={12} /> 重新探测
                </button>
              )}
            </div>
          </>
        );
      }
      case "git": {
        const probe = devContext.probe;
        if (probe?.status === "ok") {
          const branchText = probe.detached ? "detached HEAD" : probe.branch ?? "（未知）";
          return (
            <>
              <div className="ws-fact-list">
                <div className="ws-fact">
                  <span>当前分支</span>
                  <strong>{branchText}</strong>
                </div>
                <div className="ws-fact">
                  <span>当前 HEAD</span>
                  <strong className="ws-fact-num">{probe.headSha ? probe.headSha.slice(0, 8) : "未读取"}</strong>
                </div>
                <div className="ws-fact">
                  <span>未提交改动</span>
                  <strong className={probe.dirtyCount !== null && probe.dirtyCount > 0 ? "ws-fact-warn" : undefined}>
                    {probe.dirtyCount === null ? "未统计" : `${probe.dirtyCount} 处`}
                  </strong>
                </div>
              </div>
              <div className="ws-meta">
                只读探测 · {new Date(probe.probedAt).toLocaleTimeString()}
                {probe.isWorktree ? " · linked worktree" : ""}
                {devContext.devProject ? ` · ${devContext.devProject.rootPath}` : ""}
              </div>
            </>
          );
        }
        return (
          <>
            <div className="ws-state" data-tone={gitSummary.tone}>{gitSummary.text}</div>
            {devContext.probe && (
              <div className="ws-meta">
                探测于 {new Date(devContext.probe.probedAt).toLocaleTimeString()}
                {devContext.devProject ? ` · ${devContext.devProject.rootPath}` : ""}
              </div>
            )}
          </>
        );
      }
      case "agents":
        return (
          <>
            {agentLoading && (
              <div className="ws-state" data-tone="muted"><Loader2 size={12} className="ws-spin" /> 正在读取 Agent 实时快照…</div>
            )}
            {agentError && <div className="ws-state" data-tone="error">读取失败：{agentError}</div>}
            {agents && !agentLoading && (
              <>
                <div className="ws-agent-grid">
                  <div><strong>{agents.running}</strong><span>运行中</span></div>
                  <div><strong>{agents.waiting}</strong><span>等待</span></div>
                  <div><strong>{agents.failed}</strong><span>失败</span></div>
                </div>
                <div className="ws-meta">
                  来源：AgentHub 实时快照（只读）· {agents.at}
                  {agents.truncated ? " · 明细已截断，计数为全量" : ""}
                </div>
              </>
            )}
            <button className="ws-btn" onClick={() => void onReloadAgents()} disabled={agentLoading}>
              <RefreshCw size={12} /> 刷新
            </button>
          </>
        );
      case "acceptance":
        return (
          <>
            <div className="ws-state" data-tone="muted">{cap.fallback}</div>
            <button className="ws-btn" onClick={() => onNavigateWorkbench()}>
              <ArrowUpRight size={12} /> 去开发工作台验收
            </button>
          </>
        );
      case "progress": {
        const episodes = ctx.items.filter((it) => it.stage.toLowerCase() === "episode");
        const shots = ctx.items.filter((it) => it.stage.toLowerCase() === "shot");
        return (
          <>
            <div className="ws-row"><span>剧集（stage=episode）</span><strong>{episodes.length}</strong></div>
            <div className="ws-row"><span>镜头（stage=shot）</span><strong>{shots.length}</strong></div>
            {shots.length === 0 && episodes.length === 0 && (
              <div className="ws-empty">在「剧集与镜头」里用阶段 episode / shot 建条目</div>
            )}
            {shots.slice(0, 6).map((it) => (
              <div key={it.id} className="ws-row">
                <span className="ws-flex" title={it.title}>{it.title}</span>
                <span className="ws-badge">{ITEM_STATUS_LABEL[it.status] ?? it.status}</span>
              </div>
            ))}
            <div className="ws-meta">{cap.fallback}</div>
          </>
        );
      }
      case "build":
      case "assets":
      case "characters":
      case "generate":
      default:
        return (
          <div className="ws-state" data-tone="muted">
            <span className="ws-badge">{CAPABILITY_STATE_LABEL[cap.state]}</span>
            <span>{cap.fallback ?? "未接入"}</span>
          </div>
        );
    }
  };
  return cardBody(card);
}
