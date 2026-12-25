//! Agent 接续（2026-11-28 按效果图重构）。
//!
//! 真实数据链：`dws_development_summary`（关联任务）→ 逐任务 `dws_task_handoff`
//! （交接包 / Agent 轮次候选 / 人工验收记录）。外部 Agent 执行交接独立登记，不触发 Agent 运行、
//! 不自动判定验收通过。
//!
//! 与效果图的差异（模型没有对应字段，不用演示数据补）：
//! - 没有「Agent 角色 / 负责范围 / 工作分支 / 心跳」字段：列改为「会话 / 轮次任务 /
//!   状态 / 最近更新 / 人工验收」，全部来自真实会话与轮次候选。
//! - 交接包正文是 Markdown（`contentMd`），没有结构化的「修改文件 / 接口 / 未解决问题」
//!   分区：整段正文可读，分区标签不伪造。

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  ClipboardList,
  Clock,
  Copy,
  GitBranch,
  Hourglass,
  Info,
  Plus,
  RefreshCw,
  ShieldCheck,
  Users,
  XCircle,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import DevHandoffSection from "../../../components/devwork/DevHandoffSection";
import DevAcceptanceSection from "../../../components/devwork/DevAcceptanceSection";
import Spinner from "../../../components/ui/Spinner";
import LoadingState from "../../../components/ui/LoadingState";
import { InlineDisclosure } from "../../../components/ui";
import { openAgentSession } from "../../../lib/bridge";
import { copyText } from "../../../lib/clipboard";
import { ambiguousTaskTitles } from "../../../components/roadmap/FeatureTaskCreateDialog";
import { errorMessage } from "../../../lib/errors";
import { AgentConsoleActivity, type AgentConsoleEvent } from "./AgentConsoleActivity";
import { AgentConsoleTasks } from "./AgentConsoleTasks";
import AgentConsoleSessions, { agentConsoleStatus } from "./AgentConsoleSessions";
import { dwsDevelopmentSummary, dwsTaskHandoff } from "./ipc";
import type { DwsTaskHandoff, DwsTaskRef } from "./types";
import { VERDICT_LABELS } from "./types";
import { TaskExecutionButton, executionTaskStatus } from "./TaskExecutionButton";
import { D1Card, D1Chip, D1Empty, D1Note, D1Stat, formatDateTime, relativeTime, verdictTone } from "./ui";
import { DevModuleHead } from "./DevModuleHead";
import "../../../components/workbench/devWorkbenchPanel.css";
import "./d1.css";
import "./agents-console.css";
import "./agentsPanel.css";

const TASK_SOURCE_LABELS: Record<string, string> = {
  plan: "计划阶段",
  workspace_link: "工作空间关联",
  manual: "开发手工关联",
};

function taskSourceLabel(origin: string): string {
  return TASK_SOURCE_LABELS[origin] ?? origin;
}

/** 单页最多读取多少个任务的接续记录：超过上限时如实标注覆盖范围。 */
const TASK_READ_CAP = 6;

interface HandoffState {
  loading: boolean;
  error: string | null;
  handoff: DwsTaskHandoff | null;
}

export default function AgentsPanel(props: CreativeModuleProps) {
  return <ProjectAgentsPanel key={props.projectId} {...props} />;
}

function ProjectAgentsPanel({
  projectId,
  archived: projectArchived,
  rootPath,
  onNotice,
  switchModule,
  devProjectId,
  onOpenDevWorkbench,
}: CreativeModuleProps) {
  const [tasks, setTasks] = useState<DwsTaskRef[]>([]);
  const [filter, setFilter] = useState("");
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [summaryArchived, setSummaryArchived] = useState(false);
  const archived = projectArchived || summaryArchived;
  const [loadingCount, setLoadingCount] = useState(0);
  const [summaryPhase, setSummaryPhase] = useState<"list" | "handoffs" | "idle">("list");
  const loadingSummary = summaryPhase !== "idle";
  const [handoffs, setHandoffs] = useState<Record<string, HandoffState>>({});
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [packChoice, setPackChoice] = useState<{ taskId: string; packId: string } | null>(null);
  const seqRef = useRef(0);
  const batchInFlight = useRef<"summary-list" | "summary" | "more" | null>(null);
  const taskInFlight = useRef(new Map<string, number>());
  const mountedRef = useRef(true);
  const taskDetailRef = useRef<HTMLDivElement>(null);
  const roundsRef = useRef<HTMLDivElement>(null);
  const handoffRef = useRef<HTMLDivElement>(null);
  const acceptanceRef = useRef<HTMLDivElement>(null);
  const handoffFormRef = useRef<HTMLDivElement>(null);
  const [jump, setJump] = useState<{ target: "task" | "rounds" | "handoff" | "acceptance"; taskId: string } | null>(null);
  const [activeSection, setActiveSection] = useState<"handoff" | "rounds" | "acceptance">("handoff");

  // 会话和最近动态也可以跳到任务，显式跳转时解除与目标不符的搜索。
  const pickTask = (taskId: string) => {
    if (taskId !== selectedTaskId) setPackChoice(null);
    if (filter && !matches.some(task => task.taskId === taskId)) setFilter("");
    setSelectedTaskId(taskId);
  };

  const locate = (target: "task" | "rounds" | "handoff" | "acceptance", taskId: string) => {
    pickTask(taskId);
    setActiveSection(target === "acceptance" ? "acceptance" : target === "rounds" ? "rounds" : "handoff");
    setJump({ target, taskId });
  };

  useEffect(() => {
    if (!jump || selectedTaskId !== jump.taskId) return;
    const ref = jump.target === "acceptance"
      ? acceptanceRef
      : jump.target === "handoff"
        ? handoffRef
        : jump.target === "rounds"
          ? roundsRef
          : taskDetailRef;
    const node = ref.current;
    setJump(null);
    if (!node) return;
    node.focus({ preventScroll: true });
    node.scrollIntoView?.({ block: "start" });
  }, [jump, selectedTaskId]);

  async function copyRoot() {
    if (!rootPath) return;
    try {
      if (await copyText(rootPath)) onNotice("ok", "已复制工作目录");
      else onNotice("error", "复制工作目录失败，请检查剪贴板权限。");
    } catch (error) {
      onNotice("error", `复制工作目录失败：${errorMessage(error)}`);
    }
  }

  async function copyPackMarkdown(contentMd: string) {
    try {
      if (await copyText(contentMd)) onNotice("ok", "已复制交接包 Markdown");
      else onNotice("error", "复制交接包失败，请检查剪贴板权限。");
    } catch (error) {
      onNotice("error", `复制交接包失败：${errorMessage(error)}`);
    }
  }

  /** 页头「追加报告」只做真实定位与展开：滚到交接表单、展开编辑态并聚焦标题输入框。 */
  function openAppendReportForm() {
    const scope = handoffFormRef.current;
    if (!scope) return;
    const section = scope.querySelector<HTMLElement>("#dev-handoff") ?? scope;
    section.scrollIntoView?.({ block: "start" });
    if (section.querySelector(".wb-handoff-body.is-collapsed")) {
      section.querySelector<HTMLButtonElement>(".wb-section-head button")?.click();
    }
    const input = section.querySelector<HTMLInputElement>('label.field input[aria-label]')
      ?? section.querySelector<HTMLInputElement>("input[aria-label]");
    (input ?? section).focus?.();
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const readHandoff = useCallback(async (taskId: string, seq: number) => {
    if (taskInFlight.current.get(taskId) === seq) return;
    taskInFlight.current.set(taskId, seq);
    setHandoffs((prev) => ({
      ...prev,
      [taskId]: { loading: true, error: null, handoff: prev[taskId]?.handoff ?? null },
    }));
    try {
      const { handoff } = await dwsTaskHandoff(projectId, taskId);
      if (seq !== seqRef.current || !mountedRef.current) return;
      setHandoffs((prev) => ({ ...prev, [taskId]: { loading: false, error: null, handoff } }));
    } catch (e) {
      if (seq !== seqRef.current || !mountedRef.current) return;
      setHandoffs((prev) => ({
        ...prev,
        [taskId]: { loading: false, error: errorMessage(e), handoff: null },
      }));
    } finally {
      if (taskInFlight.current.get(taskId) === seq) taskInFlight.current.delete(taskId);
    }
  }, [projectId]);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    // 刷新接管分页；旧分页回执既不能写入，也不能清理当前批次的忙态。
    batchInFlight.current = "summary-list";
    setLoadingCount(0);
    setSummaryPhase("list");
    setSummaryError(null);
    try {
      const { summary } = await dwsDevelopmentSummary(projectId);
      if (seq !== seqRef.current || !mountedRef.current) return;
      if (summary.projectId !== projectId || summary.kind !== "development") throw new Error("协作任务与当前开发项目不一致");
      const list = summary.tasks ?? [];
      batchInFlight.current = "summary";
      setSummaryPhase("handoffs");
      setTasks(list);
      if (list.length < 2) setFilter("");
      setSummaryArchived(summary.archived);
      setSelectedTaskId((prev) => (prev && list.some((t) => t.taskId === prev) ? prev : list[0]?.taskId ?? null));

      const slice = list.slice(0, TASK_READ_CAP);
      setHandoffs((prev) => {
        const next: Record<string, HandoffState> = {};
        for (const task of slice) next[task.taskId] = prev[task.taskId] ?? { loading: true, error: null, handoff: null };
        return next;
      });

      await Promise.allSettled(slice.map((task) => readHandoff(task.taskId, seq)));
    } catch (e) {
      if (seq !== seqRef.current || !mountedRef.current) return;
      setSummaryError(errorMessage(e));
      setTasks([]);
      setHandoffs({});
      setSelectedTaskId(null);
    } finally {
      if (seq === seqRef.current && mountedRef.current) {
        batchInFlight.current = null;
        setSummaryPhase("idle");
      }
    }
  }, [projectId, readHandoff]);

  /** 单个任务的重试：只重读该任务的接续记录，不重复拉任务清单。 */
  const loadOne = useCallback(async (taskId: string) => {
    // 刷新尚未确认归属时，不从旧列表启动读取；同批其他任务可独立失败和重试。
    if (batchInFlight.current === "summary-list") return;
    await readHandoff(taskId, seqRef.current);
  }, [readHandoff]);

  const nextTasks = useMemo(
    () => tasks.filter(task => !handoffs[task.taskId]).slice(0, TASK_READ_CAP),
    [tasks, handoffs],
  );
  /** 懒加载下一批任务接续：只读取新增窗口，不重拉已加载任务的交接包。 */
  const loadMore = useCallback(async () => {
    if (batchInFlight.current || nextTasks.length === 0) return;
    batchInFlight.current = "more";
    const seq = seqRef.current;
    setLoadingCount(nextTasks.length);
    try {
      await Promise.allSettled(nextTasks.map((task) => readHandoff(task.taskId, seq)));
    } finally {
      if (seq === seqRef.current && mountedRef.current) {
        batchInFlight.current = null;
        setLoadingCount(0);
      }
    }
  }, [nextTasks, readHandoff]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (selectedTaskId && tasks.some((task) => task.taskId === selectedTaskId)
      && !handoffs[selectedTaskId] && !loadingSummary) {
      void loadOne(selectedTaskId);
    }
  }, [handoffs, loadOne, loadingSummary, selectedTaskId, tasks]);

  async function openSession(sourceId: string, sessionExternalId: string) {
    try {
      const result = await openAgentSession(sourceId, sessionExternalId);
      if (!mountedRef.current) return;
      if (!result.success || result.fallback_used) {
        onNotice(result.success ? "info" : "error", result.reason
          ? `未能定位到指定会话：${result.reason}`
          : "未能定位到指定会话。");
      }
    } catch (error) {
      if (mountedRef.current) onNotice("error", `打开 Agent 会话失败：${errorMessage(error)}`);
    }
  }

  const selectedTask = tasks.find((task) => task.taskId === selectedTaskId) ?? null;
  const selected = selectedTaskId ? handoffs[selectedTaskId] : null;
  const search = tasks.length > 1 ? filter.trim().toLowerCase() : "";
  const duplicateTitles = useMemo(() => ambiguousTaskTitles(tasks.map(task => [task.title, task.taskId])), [tasks]);
  const matches = tasks.filter(task => [task.title, task.taskId].some(value => value.toLowerCase().includes(search)));
  const filteredOut = selectedTask !== null && !matches.includes(selectedTask);
  const labelFor = useCallback((task: DwsTaskRef) => duplicateTitles.has(task.title)
    ? `${task.title} · ${task.taskId}` : task.title, [duplicateTitles]);
  const taskLabel = selectedTask && labelFor(selectedTask);
  const taskRows = matches.map(task => duplicateTitles.has(task.title) || (search && task.taskId.toLowerCase().includes(search))
    ? { ...task, title: `${task.title} · ${task.taskId}` } : task);
  const handoff = selected?.handoff ?? null;
  const packs = handoff?.packs ?? [];
  const readHint = selected?.error ? "接续记录未读取，请在协作任务中重试。" : !handoff ? "正在读取记录…" : null;
  const candidates = handoff?.agentCandidates ?? [];
  const records = handoff?.acceptanceRecords ?? [];

  const loadingHandoffs = useMemo(
    () => Object.values(handoffs).some((state) => state.loading),
    [handoffs],
  );
  const scope = useMemo(
    () => tasks.filter(task => handoffs[task.taskId]),
    [handoffs, tasks],
  );
  const { sessionRows, events, acceptanceCount } = useMemo(() => {
    const sessionRows: { candidate: DwsTaskHandoff["agentCandidates"][number]; taskId: string; taskTitle: string }[] = [];
    const events: AgentConsoleEvent[] = [];
    let acceptanceCount = 0;
    for (const task of scope) {
      const result = handoffs[task.taskId]?.handoff;
      if (!result) continue;
      const taskInfo = { taskId: task.taskId, taskTitle: labelFor(task) };
      for (const candidate of result.agentCandidates) sessionRows.push({ candidate, ...taskInfo });
      for (const pack of result.packs) {
        events.push({ kind: "handoff", id: pack.id, at: pack.createdAt, title: pack.title, ...taskInfo });
      }
      for (const record of result.acceptanceRecords) {
        events.push({ kind: "acceptance", id: record.id, at: record.createdAt, verdict: record.verdict, ...taskInfo });
      }
      acceptanceCount += result.acceptanceRecords.length;
    }
    return { sessionRows, events, acceptanceCount };
  }, [handoffs, scope, labelFor]);
  const readCount = scope.filter((task) => handoffs[task.taskId]?.handoff).length;
  const failureCount = scope.filter((task) => handoffs[task.taskId]?.error).length;
  const pendingTasks = scope.filter((task) => {
    const result = handoffs[task.taskId]?.handoff;
    return result && !result.latestAcceptanceVerdict && (result.packs.length > 0 || result.agentCandidates.length > 0);
  });

  const firstAcceptanceTask = scope.find((task) => handoffs[task.taskId]?.handoff?.acceptanceRecords.length);
  const reading = loadingSummary || loadingHandoffs;
  const metricsUnknown = summaryError !== null || (readCount === 0 && (reading || failureCount > 0));

  // 仅当前任务的显式选择有效；其他任务异步返回时不重置已选交接包。
  const selectedPackId = packChoice && packChoice.taskId === selectedTaskId ? packChoice.packId : null;
  const selectedPack = packs.find((pack) => pack.id === selectedPackId) ?? packs[0] ?? null;

  /** 四步流程只由真实事实推导：有包 = 已拆分，有轮次 = 并行执行，有记录 = 验收。 */
  const flow = [
    {
      key: "split",
      label: "任务拆分",
      sub: packs.length > 0 ? `${packs.length} 个交接包` : "无交接包",
      state: packs.length > 0 ? "done" : "todo",
    },
    {
      key: "run",
      label: "执行记录",
      sub: candidates.length > 0
        ? `${candidates.filter((c) => c.runStatus === "completed").length}/${candidates.length} 轮已完成`
        : "无 Agent 轮次",
      state: candidates.length > 0 ? "done" : "todo",
    },
    {
      key: "merge",
      label: "交接汇总",
      sub: packs.length > 0 ? `已登记 ${packs.length} 个包` : "待汇总",
      state: packs.length > 0 ? "done" : "todo",
    },
    {
      key: "accept",
      label: "主 Agent 集成验收",
      sub: handoff?.latestAcceptanceVerdict
        ? VERDICT_LABELS[handoff.latestAcceptanceVerdict] ?? handoff.latestAcceptanceVerdict
        : `待人工验收（${records.length} 条记录）`,
      state: handoff?.latestAcceptanceVerdict === "pass"
        ? "done"
        : handoff?.latestAcceptanceVerdict === "fail" || handoff?.latestAcceptanceVerdict === "blocked"
          ? "failed"
          : "active",
    },
  ] as const;

  const attention = useMemo(() => {
    const items: Array<{ id: string; title: string; sub: string; tone: "danger" | "warning" | "info"; taskId: string; target: "task" | "acceptance" }> = [];
    for (const task of scope) {
      const state = handoffs[task.taskId];
      if (!state) continue;
      if (state.error) {
        items.push({
          id: `err-${task.taskId}`,
          taskId: task.taskId,
          target: "task",
          title: `接续记录读取失败：${labelFor(task)}`,
          sub: state.error,
          tone: "danger",
        });
        continue;
      }
      if (!state.handoff) continue;
      if (state.handoff.agentSelfReportedCompleted && !state.handoff.latestAcceptanceVerdict) {
        items.push({
          id: `self-${task.taskId}`,
          taskId: task.taskId,
          target: "acceptance",
          title: `Agent 自述完成但未验收：${labelFor(task)}`,
          sub: `${state.handoff.packs.length} 个交接包 · 请人工核对证据`,
          tone: "warning",
        });
      }
      for (const candidate of state.handoff.agentCandidates) {
        if (candidate.runStatus === "failed") {
          items.push({
            id: `fail-${task.taskId}-${candidate.sourceId}-${candidate.runExternalId}`,
            taskId: task.taskId,
            target: "task",
            title: `Agent 轮次失败：${candidate.sessionTitle}`,
            sub: candidate.runTaskTitle ?? "轮次任务未知",
            tone: "danger",
          });
        }
      }
    }
    return items;
  }, [handoffs, scope, labelFor]);

  return (
    <div className="d1-page d1-metrics-page d1-agent-console d1-agent-page" aria-label="Agent 接续">
      <DevModuleHead
        title="Agent 接续"
        actions={
          <>
            {rootPath ? (
              <button type="button" className="d1-icon-btn" aria-label="复制工作目录" data-tip="复制工作目录"
                onClick={() => void copyRoot()}>
                <Copy size={15} aria-hidden="true" />
              </button>
            ) : null}
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void load()} disabled={loadingSummary}>
              <RefreshCw size={13} aria-hidden="true" /> 刷新
            </button>
            <button type="button" className="d1-btn" data-variant="primary" aria-label="前往追加报告"
              data-tip="定位到交接报告登记表单" disabled={!selectedTaskId || archived || filteredOut}
              onClick={openAppendReportForm}>
              <Plus size={14} aria-hidden="true" /> 追加报告
            </button>
          </>
        }
      />

      <div className="d1-metrics" data-count="4" role="group" aria-label="接续统计">
        <D1Stat size="sm" icon={Users} tone="brand" label="Agent 轮次候选" value={metricsUnknown ? "—" : sessionRows.length} />
        <D1Stat size="sm" icon={Hourglass} tone="neutral" label="等待调度" value={<span className="d1-agent-stat-unavailable">未接入</span>} />
        <D1Stat size="sm" icon={ClipboardList} tone="info" label="待人工验收任务" value={metricsUnknown ? "—" : pendingTasks.length}
          onClick={!metricsUnknown && pendingTasks[0] ? () => locate("acceptance", pendingTasks[0].taskId) : undefined} />
        <D1Stat size="sm" icon={ShieldCheck} tone="success" label="人工验收记录" value={metricsUnknown ? "—" : acceptanceCount}
          onClick={!metricsUnknown && firstAcceptanceTask ? () => locate("acceptance", firstAcceptanceTask.taskId) : undefined} />
      </div>

      {!summaryError ? (
        <div className="d1-agent-coverage">
          <details>
            <summary>
              <ChevronRight size={14} className="d1-agent-coverage-chevron" aria-hidden="true" />
              <span className="d1-agent-coverage-label">统计口径</span>
              <span className="d1-agent-coverage-summary">
                已查询 {scope.length} / {tasks.length} 个关联任务 · 成功读取 {readCount} 个
                {failureCount > 0 ? <span className="d1-agent-coverage-failed"> · {failureCount} 个失败</span> : null}
                {reading ? " · 读取中" : ""}
                {" · 不代表项目实时运行状态"}
              </span>
            </summary>
            <div className="d1-agent-coverage-detail">
              <p>统计仅覆盖成功读取的任务。每个任务最多读取 20 条轮次候选、50 个交接包和 50 条验收记录。</p>
              <p>轮次候选按各任务返回的记录累计，同一轮次可能出现在多个任务中。待人工验收任务已有交接或轮次，但尚无任务级验收结论。项目调度尚未接入。</p>
            </div>
          </details>
          {loadingCount > 0 || nextTasks.length > 0 ? (
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void loadMore()} disabled={loadingSummary || loadingCount > 0}>
              {loadingCount > 0 ? <Spinner size={12} /> : <ChevronRight size={12} aria-hidden="true" />}
              再加载 {loadingCount || nextTasks.length} 个
            </button>
          ) : null}
        </div>
      ) : null}

      {summaryError ? (
        <D1Note
          tone="danger"
          icon={AlertTriangle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void load()}>
              <RefreshCw size={12} /> 重试
            </button>
          }
        >
          关联任务加载失败：{summaryError}
        </D1Note>
      ) : null}

      {!summaryError && <AgentConsoleSessions rows={sessionRows} loading={loadingSummary || reading} partial={readCount < tasks.length}
        onPickTask={(id) => locate("task", id)} onOpenSession={(source, session) => void openSession(source, session)} />}

      {!tasks.length && !loadingSummary && !summaryError ? (
        <D1Card title="协作任务" ariaLabel="协作任务" icon={ClipboardList} className="d1-agent-console-task-card"
          headExtra={<D1Chip tone="neutral" plain size="sm">0 项</D1Chip>}>
          <div className="d1-agent-compact-empty">
            <span className="d1-agent-compact-empty-icon" aria-hidden="true"><ClipboardList size={18} aria-hidden="true" /></span>
            <div className="d1-agent-compact-empty-text">
              <strong>还没有关联任务</strong>
              <span>关联后可查看对应会话、交接和人工验收。</span>
            </div>
            <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("links")}>
              <ClipboardList size={14} aria-hidden="true" /> 关联现有任务
            </button>
          </div>
        </D1Card>
      ) : summaryError ? null : loadingSummary && !tasks.length ? (
        <D1Note tone="brand" icon={Info}>正在读取关联任务…</D1Note>
      ) : (
        <div className="d1-agent-proto-main">
          <div className="d1-agent-proto-side">
            <AgentConsoleTasks tasks={taskRows} handoffs={handoffs} selectedTaskId={selectedTaskId}
              onSelectTask={(id) => locate("task", id)} onManage={() => void switchModule("links")}
              headingLabel="关联任务"
              searchSlot={tasks.length > 1 ? (
                <div className="task-execution-picker d1-agent-task-search">
                  <label>
                    <span className="sr-only">搜索协作任务</span>
                    <input type="search" className="input" value={filter} placeholder="搜索任务、来源或任务 ID"
                      onChange={event => setFilter(event.target.value)} />
                  </label>
                  {filteredOut && <div role="status" className="d1-agent-paused">
                    <span>{matches.length ? "请选择搜索结果中的任务。" : "没有匹配的任务。"}
                      {archived ? "清空搜索可查看原任务。" : <>「{taskLabel}」的交接和验收已暂停。清空搜索可继续编辑原草稿。</>}</span>
                    <button type="button" className="d1-btn" data-size="sm" onClick={() => setFilter("")}>
                      清空搜索
                    </button>
                  </div>}
                </div>
              ) : null} />
          </div>

          <div className="d1-agent-proto-detail">
            <section aria-label="当前任务接续详情" className="d1-agent-console-detail">
              <div ref={taskDetailRef} tabIndex={-1} className="d1-agent-console-target d1-agent-overview-wrap">
                <D1Card
                  title={selectedTask ? labelFor(selectedTask) : "协作任务"}
                  ariaLabel="协作任务"
                  icon={Bot}
                  className="d1-agent-task-overview"
                  headExtra={
                    selectedTask ? (
                      <>
                        <D1Chip tone={selectedTask.status === "completed" ? "success" : selectedTask.status === "in_progress" ? "info" : "neutral"} plain size="sm">
                          {executionTaskStatus(selectedTask.status)}
                        </D1Chip>
                        {selectedTask.planPhaseId ? (
                          <D1Chip tone={selectedTask.planPhaseCurrent ? "success" : "neutral"} size="sm">
                            {selectedTask.planPhaseCurrent ? "当前计划阶段" : "历史计划阶段"}
                          </D1Chip>
                        ) : null}
                        {selected?.loading ? <D1Chip tone="info" size="sm">读取中</D1Chip> : null}
                        <span className="d1-agent-task-code" data-tip={selectedTask.taskId}>{selectedTask.taskId}</span>
                      </>
                    ) : undefined
                  }
                >
                  {selectedTask ? (
                    <p className="d1-agent-source-summary">
                      来源：{(selectedTask.linkOrigins?.length ? selectedTask.linkOrigins : [selectedTask.linkOrigin]).map(taskSourceLabel).join(" / ")}
                      {" · "}交接包 {packs.length} 个 · 轮次 {candidates.length} 个 · 人工验收记录 {records.length} 条
                    </p>
                  ) : null}

                  <div className="d1-agent-jumpbar" role="group" aria-label="接续详情分区">
                    <button type="button" className={activeSection === "handoff" ? "on" : undefined}
                      aria-pressed={activeSection === "handoff"}
                      onClick={() => { setActiveSection("handoff"); if (selectedTaskId) locate("handoff", selectedTaskId); }}>
                      <ClipboardList size={14} aria-hidden="true" />交接包
                      <span className="d1-agent-jumpbar-count" aria-hidden="true">{packs.length}</span>
                    </button>
                    <button type="button" className={activeSection === "rounds" ? "on" : undefined}
                      aria-pressed={activeSection === "rounds"}
                      onClick={() => { setActiveSection("rounds"); if (selectedTaskId) locate("rounds", selectedTaskId); }}>
                      <Bot size={14} aria-hidden="true" />轮次与报告
                      <span className="d1-agent-jumpbar-count" aria-hidden="true">{candidates.length}</span>
                    </button>
                    <button type="button" className={activeSection === "acceptance" ? "on" : undefined}
                      aria-pressed={activeSection === "acceptance"}
                      onClick={() => { setActiveSection("acceptance"); if (selectedTaskId) locate("acceptance", selectedTaskId); }}>
                      <ShieldCheck size={14} aria-hidden="true" />人工验收
                      <span className="d1-agent-jumpbar-count" aria-hidden="true">{records.length}</span>
                    </button>
                  </div>

                  {selectedTask ? <div className="task-execution-actions d1-agent-task-exec-row">
                    <TaskExecutionButton workspaceProjectId={projectId} taskId={selectedTask.taskId}
                      title={selectedTask.title} readOnly={archived} disabled={loadingSummary || filteredOut} />
                    <span>外部 Agent 的领取和报告单独登记，不计入下方本机轮次与人工验收。</span>
                  </div> : null}
                </D1Card>
              </div>

              <div className="d1-agent-detail-grid">
                <div ref={handoffRef} tabIndex={-1} className="d1-agent-console-target d1-agent-handoff-cell">
                  <D1Card
                    title={selectedPack ? `交接包：${selectedPack.title}` : "交接包详情"}
                    ariaLabel="交接包详情"
                    className="d1-agent-handoff-card"
                    headExtra={selectedPack ? <D1Chip tone="neutral" plain size="sm">v{selectedPack.version}</D1Chip> : undefined}
                  >
                    {!selectedPack ? (
                      <D1Empty>{readHint ?? (archived || filteredOut ? "该任务还没有登记交接包。" : "可在下方「任务交接包」创建首个版本。")}</D1Empty>
                    ) : (
                      <>
                        {packs.length > 1 ? (
                          <div className="d1-agent-pack-pills" role="group" aria-label="切换交接包">
                            {packs.map((pack) => (
                              <button key={pack.id} type="button" className="d1-agent-pack-pill"
                                aria-pressed={selectedPack.id === pack.id}
                                onClick={() => selectedTaskId && setPackChoice({ taskId: selectedTaskId, packId: pack.id })}>
                                {`v${pack.version} · ${pack.title}`}
                              </button>
                            ))}
                          </div>
                        ) : null}
                        <div className="d1-fields d1-agent-detail-kv">
                          <div className="d1-field">
                            <span className="d1-field-label"><Users size={14} aria-hidden="true" /> 绑定会话</span>
                            <span className="d1-field-value" data-muted={!selectedPack.agentSessionTitle}>
                              {selectedPack.agentSessionTitle ?? "未绑定"}
                            </span>
                          </div>
                          <div className="d1-field">
                            <span className="d1-field-label"><Clock size={14} aria-hidden="true" /> 创建时间</span>
                            <span className="d1-field-value">{formatDateTime(selectedPack.createdAt)}</span>
                          </div>
                          <div className="d1-field">
                            <span className="d1-field-label"><ShieldCheck size={14} aria-hidden="true" /> 敏感扫描</span>
                            <span className="d1-field-value" data-tip={selectedPack.secretScan}>
                              {selectedPack.secretScan || "未登记扫描结论"}
                            </span>
                          </div>
                          <div className="d1-field">
                            <span className="d1-field-label"><ClipboardList size={14} aria-hidden="true" /> 当前版本</span>
                            <span className="d1-field-value">v{selectedPack.version}</span>
                          </div>
                        </div>
                        <div className="d1-agent-pack-body" tabIndex={0} role="region" aria-label="交接包正文">
                          {selectedPack.contentMd.trim() || "交接包正文为空。"}
                        </div>
                        <div className="d1-agent-pack-actions">
                          <button type="button" className="d1-btn" data-size="sm"
                            onClick={() => void copyPackMarkdown(selectedPack.contentMd)}>
                            <Copy size={12} aria-hidden="true" /> 复制 Markdown
                          </button>
                          <button type="button" className="d1-btn" data-size="sm" data-variant="soft"
                            disabled={archived || filteredOut} onClick={openAppendReportForm}>
                            <Plus size={12} aria-hidden="true" /> 去交接表单登记
                          </button>
                        </div>
                        <D1Note tone="brand" icon={Info}>
                          以上为交接包原文。请到「仓库与风险」核对实际改动的文件。
                        </D1Note>
                      </>
                    )}
                  </D1Card>
                </div>

                <div className="d1-agent-console-stack">
                  <D1Card title="交接包清单" ariaLabel="交接包清单" className="d1-agent-pack-list-card" pad="tight">
                    {packs.length === 0 ? (
                      <D1Empty>{readHint ?? "所选任务还没有交接包。"}</D1Empty>
                    ) : (
                      <div className="d1-agent-console-scroll" tabIndex={0} role="region" aria-label="当前任务交接包列表">
                        {packs.map((pack) => (
                          <button
                            key={pack.id}
                            type="button"
                            className="d1-next-row"
                            onClick={() => {
                              if (selectedTaskId) setPackChoice({ taskId: selectedTaskId, packId: pack.id });
                            }}
                            aria-pressed={selectedPack?.id === pack.id}
                          >
                            <span className="d1-sev" data-level="low" style={{ alignSelf: "center" }}>包</span>
                            <span className="d1-flag-main">
                              <span className="d1-flag-title">{pack.title}</span>
                              <D1Chip tone="neutral" plain size="sm">v{pack.version}</D1Chip>
                              <span className="d1-flag-sub">
                                来自 {pack.agentSessionTitle ?? "未绑定会话"} · {relativeTime(pack.createdAt)}
                              </span>
                            </span>
                            <ChevronRight size={14} className="d1-next-chevron" aria-hidden="true" />
                          </button>
                        ))}
                      </div>
                    )}
                  </D1Card>

                  <D1Card
                    title="待接续 / 需要关注"
                    ariaLabel="待接续 / 需要关注"
                    className="d1-agent-attention-card"
                    headExtra={<D1Chip tone="warning" size="sm">{attention.length}</D1Chip>}
                    pad="tight"
                  >
                    {attention.length === 0 ? (
                      <D1Empty>
                        {loadingHandoffs ? "正在核对…" : "没有失败轮次或未验收的自述完成。注意：未读取到记录不等于没有问题。"}
                      </D1Empty>
                    ) : (
                      <div className="d1-agent-console-scroll" tabIndex={0} role="region" aria-label="需要关注的任务列表">
                        {attention.map((item) => (
                          <button type="button" className="d1-flag d1-agent-console-flag" key={item.id} onClick={() => locate(item.target, item.taskId)}>
                            <span className="d1-sev" data-level={item.tone === "danger" ? "high" : "mid"}>
                              {item.tone === "danger" ? "高" : "中"}
                            </span>
                            <span className="d1-flag-main">
                              <span className="d1-flag-title">{item.title}</span>
                              <span className="d1-flag-sub">{item.sub}</span>
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </D1Card>
                </div>
              </div>

              <div className="d1-agent-rounds-acceptance-grid">
                <div ref={roundsRef} tabIndex={-1} className="d1-agent-console-target d1-agent-subpanel">
                  <div className="d1-agent-subpanel-title"><Bot size={14} aria-hidden="true" /> 轮次执行与验收流程</div>
                  {handoff ? <div className="d1-flow" aria-label="接续流程">
                    {flow.map((step, index) => (
                      <Fragment key={step.key}>
                        <div className="d1-flow-node">
                          <span className="d1-flow-icon" data-state={step.state}>
                            {step.state === "done" ? (
                              <CheckCircle2 size={15} />
                            ) : step.state === "failed" ? (
                              <XCircle size={15} />
                            ) : step.state === "active" ? (
                              <CircleDashed size={15} />
                            ) : (
                              <span style={{ fontSize: "var(--font-size-micro)", fontWeight: 600 }}>{index + 1}</span>
                            )}
                          </span>
                          <span className="d1-flow-label">{step.label}</span>
                          <span className="d1-flow-sub">{step.sub}</span>
                        </div>
                        {index < flow.length - 1 ? <span className="d1-flow-link" aria-hidden="true" /> : null}
                      </Fragment>
                    ))}
                  </div> : null}

                  {selected?.loading ? (
                    <LoadingState density="inline" title="正在加载接续记录…" />
                  ) : selected?.error ? (
                    <D1Note
                      tone="danger"
                      icon={AlertTriangle}
                      actions={
                        <button
                          type="button"
                          className="d1-btn"
                          data-size="sm"
                          disabled={summaryPhase === "list"}
                          onClick={() => selectedTask && void loadOne(selectedTask.taskId)}
                        >
                          <RefreshCw size={12} /> 重试
                        </button>
                      }
                    >
                      接续记录加载失败（{taskLabel ?? "未知任务"}）：{selected.error}
                    </D1Note>
                  ) : loadingSummary && !selected ? (
                    <LoadingState density="inline" title="正在加载关联任务…" />
                  ) : !handoff ? (
                    <D1Empty>正在读取当前任务的接续记录…</D1Empty>
                  ) : candidates.length > 0 ? (
                    <InlineDisclosure className="d1-agent-console-rounds"
                      title={`轮次验收 · ${candidates.filter((candidate) => !candidate.acceptedVerdict).length} 条无人工验收记录`}>
                      <ul className="d1-agent-console-scroll d1-agent-console-events" aria-label="当前任务轮次验收" tabIndex={0}>
                        {candidates.map((candidate) => {
                          const runStatus = agentConsoleStatus(candidate.runStatus);
                          return <li key={JSON.stringify([candidate.sourceId, candidate.sessionExternalId, candidate.runExternalId])}
                            className="d1-agent-console-event">
                            <strong>{candidate.runTaskTitle || candidate.sessionTitle}</strong>
                            <D1Chip tone={runStatus.tone} size="sm">{runStatus.label}</D1Chip>
                            <D1Chip tone={verdictTone(candidate.acceptedVerdict)} size="sm">
                              {candidate.acceptedVerdict ? VERDICT_LABELS[candidate.acceptedVerdict] ?? candidate.acceptedVerdict : "待人工验收"}
                            </D1Chip>
                            <time dateTime={candidate.updatedAt}>{formatDateTime(candidate.updatedAt)}</time>
                          </li>;
                        })}
                      </ul>
                    </InlineDisclosure>
                  ) : null}
                </div>

                <div ref={acceptanceRef} tabIndex={-1} className="d1-agent-console-target d1-agent-acceptance-cell">
                  <D1Card
                    title="人工验收记录"
                    ariaLabel="人工验收记录"
                    className="d1-agent-acceptance-card"
                    headExtra={handoff ? <D1Chip tone="neutral" plain size="sm">{records.length} 条</D1Chip> : undefined}
                  >
                    {records.length === 0 ? (
                      <D1Empty>
                        {readHint ?? "所选任务还没有人工验收记录。"}
                      </D1Empty>
                    ) : (
                      <div className="d1-agent-console-scroll" tabIndex={0} role="region" aria-label="当前任务人工验收列表">
                        {records.map((record) => (
                          <div className="d1-flag" key={record.id}>
                            <D1Chip tone={verdictTone(record.verdict)} size="sm">{VERDICT_LABELS[record.verdict] ?? record.verdict}</D1Chip>
                            <span className="d1-flag-main">
                              <span className="d1-flag-title">{record.summary || "（未填写结论摘要）"}</span>
                              <span className="d1-flag-sub">
                                {formatDateTime(record.createdAt)}
                                {record.evidence.length > 0 ? ` · 证据 ${record.evidence.length} 项` : " · 未登记证据"}
                              </span>
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </D1Card>
                </div>
              </div>

              {archived ? (
                <D1Note tone="warning" icon={Info}>
                  项目已归档：交接包与验收记录只读展示，登记写入口已关闭。
                </D1Note>
              ) : selectedTask ? (
                <div hidden={filteredOut}>
                  <p className="d1-agent-target">交接与验收仅关联本页所选协作任务「{taskLabel}」，不切换全局当前任务。</p>
                  <div className="d1-agent-ops-grid" aria-label="交接与验收操作">
                    <div ref={handoffFormRef} className="d1-agent-ops-handoff">
                      <DevHandoffSection
                        taskId={selectedTask.taskId}
                        linkedTaskLabel="本页协作任务"
                        projectId={null}
                        devProjectId={devProjectId ?? null}
                      />
                    </div>
                    <div className="d1-agent-ops-acceptance">
                      <DevAcceptanceSection taskId={selectedTask.taskId} />
                    </div>
                  </div>
                </div>
              ) : null}
              <D1Note tone="brand" icon={Info}>
                Agent 完成轮次不等于验收通过。Agent 自述完成、构建成功或检查通过都不能替代人工验收。
                <div className="d1-toolbar d1-agent-console-more">
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("builds")}>
                    去构建与验收 <ArrowRight size={12} aria-hidden="true" />
                  </button>
                  {devProjectId && onOpenDevWorkbench ? (
                    <button type="button" className="d1-btn" data-size="sm" onClick={() => onOpenDevWorkbench(devProjectId)}>
                      <GitBranch size={12} aria-hidden="true" /> 打开开发工作台
                    </button>
                  ) : null}
                </div>
              </D1Note>
            </section>
          </div>
        </div>
      )}

      {!summaryError && <AgentConsoleActivity events={events} loading={loadingSummary || reading} partial={readCount < tasks.length}
        onSelectTask={(id) => locate("task", id)} />}
    </div>
  );
}
