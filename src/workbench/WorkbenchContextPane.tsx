//! 工作台右侧上下文栏（U0）：当前任务 / 项目 / 开发项目 / Agent / 需要处理的
//! 真实状态。
//!
//! 2026-11-15：右栏升级为「页面级详情优先、通用上下文兜底」。
//! 外壳把详情栏宿主节点（`detailSlot`）放在本栏最前面；当前页面若有选中对象，
//! 由 `pageDetail.tsx` 的 portal 把详情卡投送进去，通用上下文整块由 CSS 相邻
//! 选择器隐去（`.wb-detail-slot:not(:empty) + .wb-context-generic`）。
//! 因此本组件仍只负责通用上下文，不复制各页面的详情视图；没有项目/当前任务时
//! 如实降级，不显示假数据。
//!
//! 2026-11-30（整改第二轮）：数据源与状态必须真实——
//! - 「需要处理」独立调用 `actionsFeed`（固定 intervention + include_acked=false），
//!   不再借用行动中心的全局 feed；加载/错误/空态/数据四态分开，失败保留旧数据；
//! - 当前任务区分「未设置 / 加载 / 失效 / 正常 / 错误」，失效按 `NOT_FOUND` 错误码判定；
//! - Agent 快照为 null 时不显示假 0；读取失败保留旧快照并提供重试。

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Loader2,
  PlayCircle,
  RefreshCw,
  Settings2,
} from "lucide-react";
import { useActionsStore } from "../store/useActionsStore";
import { openPath as openSystemPath } from "@tauri-apps/plugin-opener";
import type { ReactNode } from "react";

import AgentIcon from "../components/ui/AgentIcon";
import { useLocale } from "../hooks/useLocale";
import { useAgentsStore } from "../store/useAgentsStore";
import { useTasksStore } from "../store/useTasksStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useWorkspaceDevContext } from "../workspace/useWorkspaceProjectContext";
import { resolveWorkspaceProfile } from "../workspace/workspaceProfiles";
import { priorityLabelKey } from "../lib/commandPhrases";
import { formatLocalizedDateTime, formatLocalizedRelative } from "../i18n/format";
import { errorMessage, normalizeError } from "../lib/errors";
import {
  actionsFeed,
  actionsOpenSession,
  fetchTask,
  type ActionItem,
  type Task,
  type WorkspaceProject,
} from "../lib/bridge";

interface Props {
  project: WorkspaceProject | null;
  onOpenProject: () => void;
  onOpenProjectSettings: () => void;
  onOpenDevWorkbench: () => void;
  onOpenTask: () => void;
  /** 打开行动中心（「需要处理」的「查看全部」真实入口）。 */
  onOpenActions: () => void;
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
  /** 页面级详情宿主节点：紧邻通用上下文之前，非空时由 CSS 隐去通用块。 */
  detailSlot?: ReactNode;
}

/** 右栏待处理事项：只取少量干预事件，避免复制行动中心的完整列表。 */
const PENDING_LIMIT = 4;

type PendingState =
  | { status: "loading"; items: ActionItem[]; error: null }
  | { status: "ready"; items: ActionItem[]; error: null }
  | { status: "error"; items: ActionItem[]; error: string };

/** 当前任务五态：未设置 / 加载 / 失效 / 正常 / 错误（失效与错误必须分开）。 */
type CurrentTaskState =
  | { status: "loading"; task: null; error: null }
  | { status: "unset"; task: null; error: null }
  | { status: "missing"; task: null; error: null }
  | { status: "error"; task: null; error: string }
  | { status: "ready"; task: Task; error: null };

function Unavailable({ text }: { text: string }) {
  return <p className="wb-muted">{text}</p>;
}
export default function WorkbenchContextPane({
  project,
  onOpenProject,
  onOpenProjectSettings,
  onOpenDevWorkbench,
  onOpenTask,
  onOpenActions,
  onNotice,
  detailSlot,
}: Props) {
  const { t } = useLocale();
  const snapshot = useAgentsStore((s) => s.snapshot);
  const snapshotError = useAgentsStore((s) => s.snapshotError);
  const loadAgents = useAgentsStore((s) => s.load);
  const dev = useWorkspaceDevContext(project?.devProjectId ?? null);

  const [agentsRetrying, setAgentsRetrying] = useState(false);
  const [pending, setPending] = useState<PendingState>({ status: "loading", items: [], error: null });
  const [pendingReload, setPendingReload] = useState(0);
  /** 行动中心的刷新信号：事件聚合/确认/恢复都会推进它，而不是只靠错误重试。 */
  const externalRevision = useActionsStore((s) => s.externalRevision);
  const pendingRequestSeq = useRef(0);
  const pendingFirstLoad = useRef(true);
  const [jumpingId, setJumpingId] = useState<string | null>(null);

  // 当前任务：设置键指向真实任务时才显示详情；失效/未设置如实降级。
  const settings = useSettingsStore((s) => s.settings);
  const settingsLoadError = useSettingsStore((s) => s.loadError);
  const currentTaskId = settings?.workbench_current_task ?? "";
  const cachedTask = useTasksStore((s) =>
    currentTaskId ? s.tasks.find((task) => String(task.id) === currentTaskId) : undefined,
  );
  const tasksLoading = useTasksStore((s) => s.loading);
  const [taskState, setTaskState] = useState<CurrentTaskState>({ status: "loading", task: null, error: null });

  // 固定 intervention + include_acked=false；首次立即查询，后续由窗口级事件推进的
  // externalRevision 或错误重试触发。初始 load() 只推进 lastLoadedAt，不触发这里。
  // 短时间重复信号只保留最后一次，避免请求风暴；每次请求有独立序号，
  // 旧响应晚到也不会覆盖新结果。
  useEffect(() => {
    let alive = true;
    const request = ++pendingRequestSeq.current;
    setPending((prev) => ({ status: "loading", items: prev.items, error: null }));
    const delay = pendingFirstLoad.current ? 0 : 120;
    pendingFirstLoad.current = false;
    const timer = window.setTimeout(() => {
      actionsFeed({ category: "intervention", include_acked: false, limit: PENDING_LIMIT })
        .then((feed) => {
          if (!alive || request !== pendingRequestSeq.current) return;
          setPending({ status: "ready", items: feed.items, error: null });
        })
        .catch((cause) => {
          if (!alive || request !== pendingRequestSeq.current) return;
          // 失败不清空上一次成功结果：让用户看到旧数据 + 明确错误与重试。
          setPending((prev) => ({ status: "error", items: prev.items, error: errorMessage(cause) }));
        });
    }, delay);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [pendingReload, externalRevision]);

  // 当前任务解析：设置未就绪→加载；未配置→未设置；缓存命中→正常；
  // 列表可能被筛选截断，未命中时按 ID 权威读取，NOT_FOUND 才是「失效」。
  useEffect(() => {
    let alive = true;
    if (!settings) {
      setTaskState(
        settingsLoadError
          ? { status: "error", task: null, error: settingsLoadError }
          : { status: "loading", task: null, error: null },
      );
      return () => {
        alive = false;
      };
    }
    if (!currentTaskId) {
      setTaskState({ status: "unset", task: null, error: null });
      return () => {
        alive = false;
      };
    }
    if (cachedTask) {
      setTaskState({ status: "ready", task: cachedTask, error: null });
      return () => {
        alive = false;
      };
    }
    if (tasksLoading) {
      setTaskState({ status: "loading", task: null, error: null });
      return () => {
        alive = false;
      };
    }
    setTaskState({ status: "loading", task: null, error: null });
    fetchTask(currentTaskId)
      .then((task) => {
        if (!alive) return;
        setTaskState({ status: "ready", task, error: null });
      })
      .catch((cause) => {
        if (!alive) return;
        const normalized = normalizeError(cause);
        setTaskState(
          normalized.code === "NOT_FOUND"
            ? { status: "missing", task: null, error: null }
            : { status: "error", task: null, error: normalized.message },
        );
      });
    return () => {
      alive = false;
    };
  }, [settings, settingsLoadError, currentTaskId, cachedTask, tasksLoading]);

  const profile = resolveWorkspaceProfile(project?.kind);
  // 快照缺失时不用 0 冒充真实计数：只有拿到快照才展示数字，否则显示「—」。
  const sums = snapshot?.live_summary;
  const running = sums?.running ?? (snapshot ? snapshot.runs.filter((r) => r.status === "running").length : null);
  const waiting = sums?.waiting ?? (snapshot ? snapshot.sessions.filter((s) => s.status === "waiting").length : null);
  const failed = sums?.failed ?? (snapshot ? snapshot.runs.filter((r) => r.status === "failed").length : null);
  const metric = (value: number | null) => (value === null ? "—" : String(value));

  const retryAgents = async () => {
    setAgentsRetrying(true);
    try {
      await loadAgents();
    } finally {
      setAgentsRetrying(false);
    }
  };

  const openRoot = async (path: string) => {
    try {
      await openSystemPath(path);
    } catch (e) {
      onNotice("error", `打开目录失败：${errorMessage(e)}`);
    }
  };

  /** 可关联事项跳转到真实 Agent 会话；后端拒绝或失败必须如实提示。 */
  const openActionItem = async (item: ActionItem) => {
    if (!item.session_external_id || jumpingId) return;
    setJumpingId(item.id);
    try {
      const result = await actionsOpenSession(item.source_id, item.session_external_id);
      if (!result.success) {
        onNotice("error", result.reason || t("workbench.contextOpenItemFailed"));
      }
    } catch (cause) {
      onNotice("error", t("workbench.contextOpenItemFailedWith", { error: errorMessage(cause) }));
    } finally {
      setJumpingId(null);
    }
  };

  return (
    <aside className="wb-context" aria-label={t("workbench.context")}>
      {detailSlot}
      <div className="wb-context-generic">
        <header className="wb-context-head">
          <h3>{t("workbench.context")}</h3>
        </header>

      <section className="wb-context-block" aria-labelledby="wb-context-task">
        <h4 id="wb-context-task">{t("workbench.contextCurrentTask")}</h4>
        <p className="wb-context-scope">{t("workbench.contextScopeTask")}</p>
        {taskState.status === "loading" && (
          <p className="wb-muted">
            <Loader2 size={12} className="ws-spin" aria-hidden="true" /> {t("workbench.contextTaskLoading")}
          </p>
        )}
        {taskState.status === "unset" && (
          <div className="wb-context-empty-action">
            <p className="wb-muted">{t("workbench.contextNoTask")}</p>
            <button type="button" className="btn sm" onClick={onOpenTask}>
              <PlayCircle size={12} aria-hidden="true" /> {t("workbench.contextOpenTaskPage")}
            </button>
          </div>
        )}
        {taskState.status === "missing" && (
          <div className="wb-inline-warn">
            <p>{t("workbench.contextTaskMissing")}</p>
            <button type="button" className="btn sm" onClick={onOpenTask}>
              <Settings2 size={12} aria-hidden="true" /> {t("workbench.contextResetTask")}
            </button>
          </div>
        )}
        {taskState.status === "error" && (
          <p className="wb-inline-warn">
            {t("workbench.contextTaskError", { error: taskState.error })}
          </p>
        )}
        {taskState.status === "ready" && (
          <>
            <p className="wb-context-task-name">{taskState.task.title}</p>
            <dl className="wb-context-facts">
              <dt>{t("workbench.contextTaskStatus")}</dt>
              <dd>
                {taskState.task.status === "completed"
                  ? t("workbench.taskStatusCompleted")
                  : t("workbench.taskStatusPending")}
              </dd>
              <dt>{t("workbench.contextPriority")}</dt>
              <dd>{t(priorityLabelKey(taskState.task.priority))}</dd>
              <dt>{t("workbench.contextDue")}</dt>
              <dd>
                {taskState.task.due_at
                  ? formatLocalizedDateTime(taskState.task.due_at)
                  : t("workbench.taskNoDue")}
              </dd>
            </dl>
            <div className="wb-context-task-actions">
              <button type="button" className="btn sm" onClick={onOpenTask}>
                <PlayCircle size={12} aria-hidden="true" /> {t("nav.tasks")}
              </button>
            </div>
          </>
        )}
      </section>

      <section className="wb-context-block" aria-labelledby="wb-context-project">
        <h4 id="wb-context-project">{t("workbench.projectsTitle")}</h4>
        <p className="wb-context-scope">{t("workbench.contextScopeProject")}</p>
        {!project && <p className="wb-muted">{t("workbench.noProject")}</p>}
        {project && (
          <>
            <div className="wb-context-project">
              <strong>{project.name}</strong>
              <span className="ws-badge ws-badge-soft">{profile.label}</span>
              {project.status === "archived" && (
                <span className="ws-badge ws-badge-planned">已归档</span>
              )}
            </div>
            <dl className="wb-context-facts">
              <dt>{t("workbench.projectKind")}</dt>
              <dd>{profile.label}</dd>
              <dt>{t("workbench.projectRoot")}</dt>
              <dd className="wb-path" title={project.rootPath || undefined}>
                {project.rootPath || "—"}
                {project.rootPath && project.rootExists && (
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label={t("common.open")}
                    data-tip={t("common.open")}
                    onClick={() => void openRoot(project.rootPath)}
                  >
                    <FolderOpen size={12} aria-hidden="true" />
                  </button>
                )}
              </dd>
            </dl>
            {project.rootPath && !project.rootExists && (
              <p className="wb-inline-warn">工作目录不存在（登记仍保留）</p>
            )}
            <div className="wb-context-actions">
              <button type="button" className="btn sm" onClick={onOpenProject}>
                <PlayCircle size={12} aria-hidden="true" /> 打开项目页
              </button>
              <button type="button" className="btn sm" onClick={onOpenProjectSettings}>
                <Settings2 size={12} aria-hidden="true" /> {t("workbench.openProjectSettings")}
              </button>
            </div>
          </>
        )}
      </section>

      {project?.devProjectId && (
        <section className="wb-context-block" aria-labelledby="wb-context-dev">
          <h4 id="wb-context-dev">开发项目</h4>
          {dev.status === "loading" && (
            <p className="wb-muted">
              <Loader2 size={12} className="ws-spin" aria-hidden="true" /> 正在读取…
            </p>
          )}
          {dev.status === "missing" && <p className="wb-inline-warn">{dev.reason}</p>}
          {dev.status === "error" && (
            <p className="wb-inline-warn">读取失败：{dev.error}</p>
          )}
          {dev.devProject && (
            <>
              <div className="wb-context-project">
                <strong>{dev.devProject.name}</strong>
              </div>
              <p className="wb-path" title={dev.devProject.rootPath}>
                {dev.devProject.rootPath}
              </p>
              {dev.probe?.status === "ok" && (
                <p className="wb-muted">
                  <GitBranch size={12} aria-hidden="true" />{" "}
                  {dev.probe.detached ? "detached HEAD" : `分支 ${dev.probe.branch ?? "（未知）"}`}
                  {dev.probe.dirtyCount === null ? "" : ` · 未提交 ${dev.probe.dirtyCount}`}
                </p>
              )}
              {dev.probe?.status === "not_a_repo" && (
                <p className="wb-inline-warn">根目录不是 Git 仓库</p>
              )}
              {dev.probe?.status === "git_unavailable" && (
                <p className="wb-inline-warn">未检测到可用的 Git 命令</p>
              )}
              {dev.probe?.status === "path_missing" && (
                <p className="wb-inline-warn">开发项目根目录不存在</p>
              )}
              <div className="wb-context-actions">
                <button type="button" className="btn sm" onClick={onOpenDevWorkbench}>
                  <GitBranch size={12} aria-hidden="true" /> 开发工作台
                </button>
              </div>
            </>
          )}
        </section>
      )}

      <section className="wb-context-block" aria-labelledby="wb-context-agents">
        <h4 id="wb-context-agents">
          <AgentIcon size={13} aria-hidden="true" /> Agent
        </h4>
        <p className="wb-context-scope">{t("workbench.contextScopeAgents")}</p>
        {!snapshot && !snapshotError && (
          <p className="wb-muted">
            <Loader2 size={12} className="ws-spin" aria-hidden="true" /> {t("workbench.agentSnapshotLoading")}
          </p>
        )}
        {snapshotError && (
          <div className="wb-inline-warn" role="alert">
            <p>
              <AlertTriangle size={12} aria-hidden="true" />{" "}
              {snapshot && snapshotError
                ? t("workbench.agentSnapshotStale", { error: snapshotError })
                : t("workbench.agentSnapshotError", { error: snapshotError })}
            </p>
            <button
              type="button"
              className="btn sm"
              onClick={() => void retryAgents()}
              disabled={agentsRetrying}
            >
              {agentsRetrying ? (
                <Loader2 size={12} className="ws-spin" aria-hidden="true" />
              ) : (
                <RefreshCw size={12} aria-hidden="true" />
              )}{" "}
              {t("common.retry")}
            </button>
          </div>
        )}
        <div className="wb-agent-grid">
          <div>
            <strong>{metric(running)}</strong>
            <span>运行</span>
          </div>
          <div>
            <strong>{metric(waiting)}</strong>
            <span>{t("workbench.agentWaiting")}</span>
          </div>
          <div>
            <strong>{metric(failed)}</strong>
            <span>{t("workbench.agentFailed")}</span>
          </div>
        </div>
        {!snapshot && snapshotError && (
          <Unavailable text={t("workbench.agentSnapshotEmpty")} />
        )}
      </section>

      <section className="wb-context-block" aria-labelledby="wb-context-activity">
        <h4 id="wb-context-activity">{t("workbench.contextRecentActivity")}</h4>
        <p className="wb-context-scope">{t("workbench.contextScopePending")}</p>
        {pending.status === "loading" && pending.items.length === 0 && (
          <p className="wb-muted">
            <Loader2 size={12} className="ws-spin" aria-hidden="true" /> {t("workbench.contextPendingLoading")}
          </p>
        )}
        {pending.status === "ready" && pending.items.length === 0 && (
          <p className="wb-muted">{t("workbench.contextActivityEmpty")}</p>
        )}
        {pending.items.length > 0 && (
          <div>
            {pending.items.slice(0, PENDING_LIMIT).map((item) => (
              <div key={item.id} className="wb-activity-row">
                <span
                  className={`wb-activity-dot${item.priority <= 1 ? "" : " is-muted"}`}
                  aria-hidden="true"
                />
                <span className="wb-activity-body">
                  <span className="wb-activity-title">{item.title}</span>
                  <span className="wb-activity-meta">
                    {formatLocalizedRelative(item.occurred_at)}
                  </span>
                </span>
                {item.session_external_id && (
                  <button
                    type="button"
                    className="wb-icon-btn"
                    aria-label={t("workbench.contextOpenItem", { title: item.title })}
                    data-tip={t("workbench.contextOpenItemHint")}
                    disabled={jumpingId === item.id}
                    onClick={() => void openActionItem(item)}
                  >
                    {jumpingId === item.id ? (
                      <Loader2 size={12} className="ws-spin" aria-hidden="true" />
                    ) : (
                      <ExternalLink size={12} aria-hidden="true" />
                    )}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {pending.status === "error" && (
          <div className="wb-inline-warn" role="alert">
            <p>{t("workbench.contextPendingError", { error: pending.error })}</p>
            <button type="button" className="btn sm" onClick={() => setPendingReload((n) => n + 1)}>
              <RefreshCw size={12} aria-hidden="true" /> {t("common.retry")}
            </button>
          </div>
        )}
        <div className="wb-context-actions">
          <button type="button" className="btn sm" onClick={onOpenActions}>
            <PlayCircle size={12} aria-hidden="true" /> {t("workbench.contextViewAllActions")}
          </button>
        </div>
      </section>
      </div>
    </aside>
  );
}
