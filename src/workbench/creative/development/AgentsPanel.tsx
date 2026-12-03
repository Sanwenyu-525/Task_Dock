//! Agent 接续（2026-11-28 按效果图重构）。
//!
//! 真实数据链：`dws_development_summary`（关联任务）→ 逐任务 `dws_task_handoff`
//! （交接包 / Agent 轮次候选 / 人工验收记录）。全部只读，不触发 Agent 运行、
//! 不自动判定验收通过。
//!
//! 与效果图的差异（模型没有对应字段，不用演示数据补）：
//! - 没有「Agent 角色 / 负责范围 / 工作分支 / 心跳」字段：列改为「会话 / 轮次任务 /
//!   状态 / 最近更新 / 人工验收」，全部来自真实会话与轮次候选。
//! - 交接包正文是 Markdown（`contentMd`），没有结构化的「修改文件 / 接口 / 未解决问题」
//!   分区：整段正文可读，分区标签不伪造。

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  CircleDashed,
  ClipboardList,
  Clock,
  Crown,
  GitBranch,
  Hourglass,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Users,
  XCircle,
} from "lucide-react";
import type { CreativeModuleProps } from "../types";
import DevHandoffSection from "../../../components/devwork/DevHandoffSection";
import DevAcceptanceSection from "../../../components/devwork/DevAcceptanceSection";
import { errorMessage } from "../../../lib/errors";
import { dwsDevelopmentSummary, dwsTaskHandoff } from "./ipc";
import type { DwsTaskHandoff, DwsTaskRef } from "./types";
import { VERDICT_LABELS } from "./types";
import { D1Card, D1Chip, D1Empty, D1Note, D1Stat, formatDateTime, relativeTime, verdictTone } from "./ui";
import "../../../components/workbench/devWorkbenchPanel.css";
import "./d1.css";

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

function runStatusMeta(status: string): { label: string; tone: "success" | "info" | "warning" | "danger" | "neutral" } {
  switch (status) {
    case "running":
      return { label: "进行中", tone: "info" };
    case "completed":
      return { label: "已完成", tone: "success" };
    case "failed":
      return { label: "失败", tone: "danger" };
    case "waiting":
    case "queued":
      return { label: "排队中", tone: "warning" };
    case "cancelled":
      return { label: "已取消", tone: "neutral" };
    default:
      return { label: status || "未知", tone: "neutral" };
  }
}

export default function AgentsPanel({
  projectId,
  projectName,
  archived,
  switchModule,
  devProjectId,
  onOpenDevWorkbench,
}: CreativeModuleProps) {
  const [tasks, setTasks] = useState<DwsTaskRef[]>([]);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [readLimit, setReadLimit] = useState(TASK_READ_CAP);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [handoffs, setHandoffs] = useState<Record<string, HandoffState>>({});
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [selectedPackId, setSelectedPackId] = useState<string | null>(null);
  const seqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      seqRef.current += 1;
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoadingSummary(true);
    setSummaryError(null);
    try {
      const { summary } = await dwsDevelopmentSummary(projectId);
      if (seq !== seqRef.current || !mountedRef.current) return;
      const list = summary.tasks ?? [];
      setTasks(list);
      setReadLimit(TASK_READ_CAP);
      setTruncated(list.length > TASK_READ_CAP);
      setSelectedTaskId((prev) => (prev && list.some((t) => t.taskId === prev) ? prev : list[0]?.taskId ?? null));

      const slice = list.slice(0, TASK_READ_CAP);
      setHandoffs((prev) => {
        const next: Record<string, HandoffState> = {};
        for (const task of slice) next[task.taskId] = prev[task.taskId] ?? { loading: true, error: null, handoff: null };
        return next;
      });

      await Promise.allSettled(
        slice.map(async (task) => {
          try {
            const { handoff } = await dwsTaskHandoff(projectId, task.taskId);
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHandoffs((prev) => ({
              ...prev,
              [task.taskId]: { loading: false, error: null, handoff },
            }));
          } catch (e) {
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHandoffs((prev) => ({
              ...prev,
              [task.taskId]: { loading: false, error: errorMessage(e), handoff: null },
            }));
          }
        }),
      );
    } catch (e) {
      if (seq !== seqRef.current || !mountedRef.current) return;
      setSummaryError(errorMessage(e));
      setTasks([]);
    } finally {
      if (seq === seqRef.current && mountedRef.current) setLoadingSummary(false);
    }
  }, [projectId]);

  /** 单个任务的重试：只重读该任务的接续记录，不重复拉任务清单。 */
  const loadOne = useCallback(
    async (taskId: string) => {
      const seq = seqRef.current;
      setHandoffs((prev) => ({ ...prev, [taskId]: { loading: true, error: null, handoff: null } }));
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
      }
    },
    [projectId],
  );

  /** 懒加载下一批任务接续：只读取新增窗口，不重拉已加载任务的交接包。 */
  const loadMore = useCallback(async () => {
    if (loadingMore || readLimit >= tasks.length) return;
    const seq = seqRef.current;
    const nextLimit = Math.min(tasks.length, readLimit + TASK_READ_CAP);
    const slice = tasks.slice(readLimit, nextLimit);
    setReadLimit(nextLimit);
    setLoadingMore(true);
    setHandoffs((prev) => {
      const next = { ...prev };
      for (const task of slice) next[task.taskId] = { loading: true, error: null, handoff: null };
      return next;
    });
    try {
      await Promise.allSettled(
        slice.map(async (task) => {
          try {
            const { handoff } = await dwsTaskHandoff(projectId, task.taskId);
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHandoffs((prev) => ({
              ...prev,
              [task.taskId]: { loading: false, error: null, handoff },
            }));
          } catch (e) {
            if (seq !== seqRef.current || !mountedRef.current) return;
            setHandoffs((prev) => ({
              ...prev,
              [task.taskId]: { loading: false, error: errorMessage(e), handoff: null },
            }));
          }
        }),
      );
    } finally {
      if (seq === seqRef.current && mountedRef.current) setLoadingMore(false);
    }
  }, [loadingMore, projectId, readLimit, tasks]);

  useEffect(() => {
    void load();
  }, [load]);

  // 选中任务的首个交接包：切任务时重置，不沿用上一个任务的包。
  useEffect(() => {
    const state = selectedTaskId ? handoffs[selectedTaskId] : null;
    setSelectedPackId(state?.handoff?.packs[0]?.id ?? null);
  }, [handoffs, selectedTaskId]);

  const selectedTask = tasks.find((task) => task.taskId === selectedTaskId) ?? null;
  const selected = selectedTaskId ? handoffs[selectedTaskId] : null;
  const handoff = selected?.handoff ?? null;
  const packs = handoff?.packs ?? [];
  const candidates = handoff?.agentCandidates ?? [];
  const records = handoff?.acceptanceRecords ?? [];

  const allCandidates = useMemo(
    () => Object.values(handoffs).flatMap((state) => state.handoff?.agentCandidates ?? []),
    [handoffs],
  );
  const allPacks = useMemo(
    () => Object.values(handoffs).flatMap((state) => state.handoff?.packs ?? []),
    [handoffs],
  );
  const allRecords = useMemo(
    () => Object.values(handoffs).flatMap((state) => state.handoff?.acceptanceRecords ?? []),
    [handoffs],
  );
  const loadingHandoffs = useMemo(
    () => Object.values(handoffs).some((state) => state.loading),
    [handoffs],
  );

  const runningCount = allCandidates.filter((c) => !c.endedAt && c.runStatus !== "completed").length;
  const queuedCount = allCandidates.filter((c) => c.runStatus === "waiting" || c.runStatus === "queued").length;
  const pendingPacks = useMemo(() => {
    // 待处理交接 = 还没有人工验收结论的任务里的交接包（真实口径，不按包推送）。
    let count = 0;
    for (const task of tasks.slice(0, readLimit)) {
      const state = handoffs[task.taskId];
      if (!state?.handoff) continue;
      if (!state.handoff.latestAcceptanceVerdict) count += state.handoff.packs.length;
    }
    return count;
  }, [handoffs, readLimit, tasks]);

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
      label: "并行执行",
      sub: candidates.length > 0
        ? `${candidates.filter((c) => c.runStatus === "completed").length}/${candidates.length} 轮已完成`
        : "无 Agent 轮次",
      state: candidates.some((c) => !c.endedAt) ? "active" : candidates.length > 0 ? "done" : "todo",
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
    const items: Array<{ id: string; title: string; sub: string; tone: "danger" | "warning" | "info"; go?: () => void }> = [];
    for (const task of tasks.slice(0, readLimit)) {
      const state = handoffs[task.taskId];
      if (!state) continue;
      if (state.error) {
        items.push({
          id: `err-${task.taskId}`,
          title: `接续记录读取失败：${task.title}`,
          sub: state.error,
          tone: "danger",
        });
        continue;
      }
      if (!state.handoff) continue;
      if (state.handoff.agentSelfReportedCompleted && !state.handoff.latestAcceptanceVerdict) {
        items.push({
          id: `self-${task.taskId}`,
          title: `Agent 自述完成但未验收：${task.title}`,
          sub: `${state.handoff.packs.length} 个交接包 · 请人工核对证据`,
          tone: "warning",
        });
      }
      for (const candidate of state.handoff.agentCandidates) {
        if (candidate.runStatus === "failed") {
          items.push({
            id: `fail-${candidate.runExternalId}`,
            title: `Agent 轮次失败：${candidate.sessionTitle}`,
            sub: candidate.runTaskTitle ?? "轮次任务未知",
            tone: "danger",
          });
        }
      }
    }
    return items;
  }, [handoffs, readLimit, tasks]);

  return (
    <div className="d1-page" aria-label="Agent 接续">
      <div className="d1-cols" data-cols="4" aria-label="接续统计">
        <D1Stat
          icon={Users}
          tone="brand"
          label="运行中 Agent"
          value={loadingHandoffs && allCandidates.length === 0 ? "—" : runningCount}
          note={runningCount > 0 ? "执行中" : undefined}
        />
        <D1Stat icon={Hourglass} tone="warning" label="等待调度" value={loadingHandoffs ? "—" : queuedCount} />
        <D1Stat icon={ClipboardList} tone="info" label="待处理交接" value={loadingHandoffs ? "—" : pendingPacks} />
        <D1Stat icon={ShieldCheck} tone="success" label="人工验收记录" value={loadingHandoffs ? "—" : allRecords.length} />
      </div>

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

      {truncated ? (
        <D1Note tone="warning" icon={Info}>
          关联任务共 {tasks.length} 个，已读取 {Math.min(tasks.length, readLimit)} 个任务的接续记录；统计数值只覆盖已读取范围。
          {readLimit < tasks.length ? (
            <div style={{ marginTop: "var(--space-1-5)" }}>
              <button type="button" className="d1-btn" data-size="sm" onClick={() => void loadMore()} disabled={loadingMore}>
                {loadingMore ? <Loader2 size={12} /> : <ChevronRight size={12} />} 再加载 {TASK_READ_CAP} 个
              </button>
            </div>
          ) : null}
        </D1Note>
      ) : null}

      {!tasks.length && !loadingSummary ? (
        <D1Card title="协作任务" ariaLabel="协作任务">
          <D1Empty
            actions={
              <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("links")}>
                去「任务关联」
              </button>
            }
          >
            还没有关联任务。Agent 接续以「任务」为单位：先在「任务关联」绑定任务，再登记交接包与人工验收。
          </D1Empty>
        </D1Card>
      ) : (
        <>
          <div className="d1-cols-12">
            <div className="d1-col-8">
              <D1Card
                title={selectedTask ? `协作任务：${selectedTask.title}` : "协作任务"}
                ariaLabel="协作任务"
                headExtra={
                  selectedTask ? (
                    <>
                      <D1Chip tone="neutral" plain size="sm">{selectedTask.status === "completed" ? "已完成" : "开发中"}</D1Chip>
                      {(selectedTask.linkOrigins?.length ? selectedTask.linkOrigins : [selectedTask.linkOrigin]).map((origin) => (
                        <D1Chip key={origin} tone="info" plain size="sm">{taskSourceLabel(origin)}</D1Chip>
                      ))}
                      {selectedTask.planPhaseId ? (
                        <D1Chip tone={selectedTask.planPhaseCurrent ? "success" : "neutral"} size="sm">
                          {selectedTask.planPhaseCurrent ? "当前计划阶段" : "历史计划阶段"}
                        </D1Chip>
                      ) : null}
                      {selected?.loading ? <D1Chip tone="info" size="sm">读取中</D1Chip> : null}
                    </>
                  ) : undefined
                }
                actions={
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => void load()} disabled={loadingSummary}>
                    <RefreshCw size={12} /> 刷新
                  </button>
                }
              >
                {tasks.length > 1 ? (
                  <div className="d1-toolbar" style={{ gap: "var(--space-1-5)" }}>
                    {tasks.map((task) => (
                      <button
                        key={task.taskId}
                        type="button"
                        className="d1-btn"
                        data-size="sm"
                        data-variant={task.taskId === selectedTaskId ? "soft" : "ghost"}
                        onClick={() => setSelectedTaskId(task.taskId)}
                        data-tip={task.title}
                      >
                        {task.title}
                      </button>
                    ))}
                  </div>
                ) : null}

                <div className="d1-flow" aria-label="接续流程">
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
                </div>

                {selected?.loading ? (
                  <div className="d1-table-empty">
                    <Loader2 size={12} /> 正在加载接续记录…
                  </div>
                ) : selected?.error ? (
                  <D1Note
                    tone="danger"
                    icon={AlertTriangle}
                    actions={
                      <button
                        type="button"
                        className="d1-btn"
                        data-size="sm"
                        onClick={() => selectedTask && void loadOne(selectedTask.taskId)}
                      >
                        <RefreshCw size={12} /> 重试
                      </button>
                    }
                  >
                    接续记录加载失败（{selectedTask?.title ?? "未知任务"}）：{selected.error}
                  </D1Note>
                ) : loadingSummary && !selected ? (
                  <div className="d1-table-empty">
                    <Loader2 size={12} /> 正在加载关联任务…
                  </div>
                ) : candidates.length === 0 ? (
                  <D1Empty>
                    该任务还没有可核对的 Agent 轮次候选（会话与轮次都来自本机 Agent 记录）。
                    {handoff?.agentSelfReportedCompleted ? " 检测到 Agent 自述完成，但仍需人工验收。" : ""}
                  </D1Empty>
                ) : (
                  <div className="d1-table" role="table" aria-label="Agent 轮次">
                    <div className="d1-table-head" role="row" style={{ "--d1-cols": "minmax(0,1.2fr) minmax(0,1.2fr) 92px 118px 104px" } as CSSProperties}>
                      <span>Agent 会话</span>
                      <span>轮次任务</span>
                      <span>状态</span>
                      <span>最近更新</span>
                      <span>人工验收</span>
                    </div>
                    {candidates.map((candidate) => {
                      const status = runStatusMeta(candidate.runStatus);
                      return (
                        <div
                          key={candidate.runExternalId}
                          className="d1-table-row"
                          role="row"
                          style={{ "--d1-cols": "minmax(0,1.2fr) minmax(0,1.2fr) 92px 118px 104px" } as CSSProperties}
                        >
                          <span className="d1-cell" style={{ display: "flex", alignItems: "center", gap: "var(--space-1-5)" }}>
                            {candidate.sourceId === "main" ? <Crown size={13} style={{ color: "var(--icon-violet)" }} /> : <Users size={13} />}
                            <span className="d1-cell" title={candidate.sessionTitle} style={{ minWidth: 0 }}>
                              {candidate.sessionTitle}
                            </span>
                          </span>
                          <span className="d1-cell" data-muted="true" title={candidate.runTaskTitle ?? ""}>
                            {candidate.runTaskTitle ?? "—"}
                          </span>
                          <span className="d1-cell">
                            <D1Chip tone={status.tone} size="sm">{status.label}</D1Chip>
                          </span>
                          <span className="d1-cell" data-muted="true" title={formatDateTime(candidate.updatedAt)}>
                            {relativeTime(candidate.updatedAt)}
                          </span>
                          <span className="d1-cell">
                            <D1Chip tone={verdictTone(candidate.acceptedVerdict)} size="sm">
                              {candidate.acceptedVerdict ? VERDICT_LABELS[candidate.acceptedVerdict] ?? candidate.acceptedVerdict : "待人工验收"}
                            </D1Chip>
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </D1Card>
            </div>

            <div className="d1-col-4">
              <D1Card
                title="待接续 / 需要关注"
                ariaLabel="待接续 / 需要关注"
                headExtra={<D1Chip tone="warning" size="sm">{attention.length}</D1Chip>}
              >
                {attention.length === 0 ? (
                  <D1Empty>
                    {loadingHandoffs ? "正在核对…" : "没有失败轮次或未验收的自述完成。注意：未读取到记录不等于没有问题。"}
                  </D1Empty>
                ) : (
                  <div>
                    {attention.slice(0, 8).map((item) => (
                      <div className="d1-flag" key={item.id}>
                        <span className="d1-sev" data-level={item.tone === "danger" ? "high" : "mid"}>
                          {item.tone === "danger" ? "高" : "中"}
                        </span>
                        <span className="d1-flag-main">
                          <span className="d1-flag-title">{item.title}</span>
                          <span className="d1-flag-sub">{item.sub}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </D1Card>

              <D1Card title="交接包清单" ariaLabel="交接包清单">
                {allPacks.length === 0 ? (
                  <D1Empty>已读取范围内没有交接包。</D1Empty>
                ) : (
                  <div>
                    {packs.map((pack) => (
                      <button
                        key={pack.id}
                        type="button"
                        className="d1-next-row"
                        onClick={() => setSelectedPackId(pack.id)}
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
                        <ChevronRight size={14} className="d1-next-chevron" />
                      </button>
                    ))}
                  </div>
                )}
              </D1Card>
            </div>
          </div>

          <div className="d1-cols-12">
            <div className="d1-col-7">
              <D1Card
                title={selectedPack ? `交接包：${selectedPack.title}` : "交接包详情"}
                ariaLabel="交接包详情"
                headExtra={selectedPack ? <D1Chip tone="neutral" plain size="sm">v{selectedPack.version}</D1Chip> : undefined}
              >
                {!selectedPack ? (
                  <D1Empty>该任务还没有登记交接包。</D1Empty>
                ) : (
                  <>
                    <div className="d1-fields">
                      <div className="d1-field">
                        <span className="d1-field-label"><Users size={14} /> 绑定会话</span>
                        <span className="d1-field-value" data-muted={!selectedPack.agentSessionTitle}>
                          {selectedPack.agentSessionTitle ?? "未绑定"}
                        </span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><Clock size={14} /> 创建时间</span>
                        <span className="d1-field-value">{formatDateTime(selectedPack.createdAt)}</span>
                      </div>
                      <div className="d1-field">
                        <span className="d1-field-label"><ShieldCheck size={14} /> 敏感扫描</span>
                        <span className="d1-field-value" title={selectedPack.secretScan}>
                          {selectedPack.secretScan || "未登记扫描结论"}
                        </span>
                      </div>
                    </div>
                    <div
                      style={{
                        border: "1px solid var(--color-border-subtle)",
                        borderRadius: "var(--d1-radius-sm)",
                        background: "var(--color-bg-surface-secondary)",
                        padding: "var(--space-3) var(--space-3-5)",
                        maxHeight: 260,
                        overflow: "auto",
                        fontSize: "var(--font-size-secondary)",
                        lineHeight: 1.75,
                        whiteSpace: "pre-wrap",
                        color: "var(--color-text-secondary)",
                      }}
                      tabIndex={0}
                      role="region"
                      aria-label="交接包正文"
                    >
                      {selectedPack.contentMd.trim() || "交接包正文为空。"}
                    </div>
                    <D1Note tone="brand" icon={Info}>
                      交接包正文是 Markdown 原文；「修改文件 / 接口变更 / 未解决问题」没有结构化字段，
                      本页不拆假分区。需要核对文件范围请到「仓库与风险」。
                    </D1Note>
                  </>
                )}
              </D1Card>
            </div>

            <div className="d1-col-5">
              <D1Card
                title="主 Agent 验收记录"
                ariaLabel="主 Agent 验收记录"
                headExtra={<D1Chip tone="neutral" plain size="sm">{records.length} 条</D1Chip>}
              >
                {records.length === 0 ? (
                  <D1Empty>
                    还没有人工验收记录。「Agent 自述完成」只在轮次里体现，不能当作验收结论。
                  </D1Empty>
                ) : (
                  <div>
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

              <D1Card title="记录口径" ariaLabel="记录口径" pad="tight">
                <D1Note tone="brand" icon={Info}>
                  验收结论只认人工验收记录（`latestAcceptanceVerdict`）。Agent 完成轮次不等于验收通过：Agent 自述完成、构建成功、检查通过都不能替代人工验收。
                </D1Note>
                <div className="d1-toolbar">
                  <button type="button" className="d1-btn" data-size="sm" onClick={() => switchModule("builds")}>
                    去构建与验收 <ArrowRight size={12} />
                  </button>
                  {devProjectId && onOpenDevWorkbench ? (
                    <button type="button" className="d1-btn" data-size="sm" onClick={() => onOpenDevWorkbench(devProjectId)}>
                      <GitBranch size={12} /> 打开开发工作台
                    </button>
                  ) : null}
                </div>
                {archived ? (
                  <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
                    项目已归档：本页只读，不登记新的验收记录。
                  </span>
                ) : null}
              </D1Card>
            </div>
          </div>

          {archived ? (
            <D1Note tone="warning" icon={Info}>
              项目已归档：交接包与验收记录只读展示，登记写入口已关闭。
            </D1Note>
          ) : selectedTask ? (
            <div className="d1-cols-12" aria-label="交接与验收操作">
              <div className="d1-col-7">
                <DevHandoffSection
                  taskId={selectedTask.taskId}
                  projectId={null}
                  devProjectId={devProjectId ?? null}
                />
              </div>
              <div className="d1-col-5">
                <DevAcceptanceSection taskId={selectedTask.taskId} />
              </div>
            </div>
          ) : null}
        </>
      )}

      {projectName ? (
        <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
          {projectName} · 已读取 {Math.min(tasks.length, readLimit)} / {tasks.length} 个关联任务
        </span>
      ) : null}
    </div>
  );
}
