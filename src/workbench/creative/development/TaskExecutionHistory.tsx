import type { ReactNode } from "react";
import { InlineDisclosure } from "../../../components/ui";
import type { TaskExecutionPage, TaskExecutionQuery, TaskHandoff, TaskWorkReport } from "../../../lib/developmentTaskExecution";
import { resultLabels } from "./TaskExecutionForms";
import { formatDateTime } from "./ui";
import { GitReviewButton } from "./GitReviewButton";
import type { GitReviewReceipt } from "../../../lib/developmentGitReview";

export function claimLabel(item: TaskHandoff) {
  if (item.claimActor === "local") return "本机代领";
  if (item.claimActor === "agent") return "Agent 已接手";
  return "已领取（来源未核实）";
}

function status(item: TaskHandoff) {
  return { pending: "待领取", accepted: claimLabel(item), completed: "交接已完成",
    rejected: "已拒绝", cancelled: "已取消" }[item.status];
}

function Facts({ item }: { item: TaskHandoff | TaskWorkReport }) {
  const rows: [string, string[]][] = [
    ["已完成事项", item.completed_items], ["待办事项", item.pending_items],
    ["evidence" in item ? "报告列出的材料" : "材料", item.files_changed], ["风险", item.risks],
  ];
  if ("next_steps" in item) rows.unshift(["执行计划", item.next_steps]);
  if ("evidence" in item) rows.push(["报告附件（未核验）", item.evidence.map(value =>
    typeof value === "string" ? value : JSON.stringify(value))]);
  return <div className="task-execution-facts">
    <p>{item.summary}</p>
    {rows.map(([label, values]) => values.length > 0 && <div key={label}>
      <strong>{label}</strong><ul>{values.map((value, index) => <li key={index}>{value}</li>)}</ul>
    </div>)}
  </div>;
}

function Pages({ label, total, offset, locked, move }: {
  label: string; total: number; offset: number; locked: boolean; move: (offset: number) => void;
}) {
  if (total <= 10 && !offset) return null;
  return <div className="task-execution-actions">
    <button type="button" className="btn sm" disabled={locked || !offset} onClick={() => move(Math.max(0, offset - 10))}>上一页{label}</button>
    <span>第 {offset / 10 + 1} / {Math.ceil(total / 10)} 页</span>
    <button type="button" className="btn sm" disabled={locked || offset + 10 >= total} onClick={() => move(offset + 10)}>下一页{label}</button>
  </div>;
}

export type HistoryQuery = Omit<TaskExecutionQuery, "workspaceProjectId" | "taskId">;

export function ExecutionHistory({ page, current, locked, load, children, readOnly, onReviewSaved }: {
  page: TaskExecutionPage; current?: TaskHandoff; locked: boolean; load: (query: HistoryQuery) => void; children: ReactNode;
  readOnly: boolean; onReviewSaved: (receipt: GitReviewReceipt) => void;
}) {
  const agentName = (item: TaskHandoff) => {
    const name = item.targetAvailable && page.agents.find(agent => agent.agentId === item.to_agent_id)?.displayName;
    return name ? `${name} · ${item.to_agent_id}` : item.to_agent_id;
  };
  return <section className="task-execution-grid" aria-label="交接历史">
    {page.total > 1 && <>
      <h4>交接历史 · {page.total}</h4>
      <div className="task-execution-list task-execution-grid" key={page.offset}>
      {page.handoffs.map(item => <button key={item.id} className="btn sm" type="button" disabled={locked}
        aria-pressed={item.id === current?.id} aria-label={`查看交接：${item.id}`}
        onClick={() => load({ offset: page.offset, handoffId: item.id })}>
        {current?.id === item.id && "已选 · "}{status(item)} · {agentName(item)} · {formatDateTime(item.updated_at)} · {item.id}
      </button>)}
      </div>
      <Pages label="交接" total={page.total} offset={page.offset} locked={locked} move={offset => load({ offset })} />
    </>}
    {current && <>
      <div className="task-execution-grid">
        <strong>{status(current)} · 目标 Agent · {agentName(current)}</strong>
        <span>交接 ID · <code>{current.id}</code> · 版本 {current.revision} · 更新于 {formatDateTime(current.updated_at)}</span>
        {current.accepted_at && <span>{current.status !== "accepted" && `${claimLabel(current)} · `}领取时间 · {formatDateTime(current.accepted_at)}</span>}
        {!page.reportOffset && page.reports.length > 0 && <span>最近报告 · {resultLabels[page.reports[0].result]}</span>}
        {current.rejection_reason && <p>拒绝原因 · {current.rejection_reason}</p>}
        <div role="region" aria-label="任务摘要与执行计划" tabIndex={0} className="task-execution-list">
          <Facts item={current} />
        </div>
        {(current.status === "pending" || current.status === "accepted") &&
          <InlineDisclosure key={current.id} title="外部 Agent 如何接续">
            <p>让已授权的目标 Agent 通过 MCP 调用 <code>taskdock_get_handoff</code>，按上方交接 ID 读取最新版本。</p>
            {current.status === "pending" && <p>用 <code>taskdock_transition_handoff</code> 提交 accept 和最新 base_revision 领取。</p>}
            <p>继续工作时使用原交接 ID 调用 <code>taskdock_submit_work_report</code> 提交报告。</p>
          </InlineDisclosure>}
      </div>
      {children}
      <h4>工作报告 · {page.reportTotal}</h4>
      {!page.reportTotal && <p>还没有工作报告。</p>}
      <Pages label="报告" total={page.reportTotal} offset={page.reportOffset} locked={locked}
        move={reportOffset => load({ offset: page.offset, handoffId: current.id, reportOffset })} />
      {page.reportTotal > 0 && <div key={`${current.id}-${page.reportOffset}`} className="task-execution-list task-execution-grid"
        role="region" aria-label="工作报告列表" tabIndex={0}>
        {page.reports.map(report => <article key={report.id}>
          <strong>{resultLabels[report.result]}</strong> · {report.authorKind === "local" ? "本机人工记录" :
            report.authorKind === "agent" ? `Agent 提交 · ${report.agent_id}` : `来源未核实 · ${report.agent_id}`} · {formatDateTime(report.created_at)}
          <Facts item={report} />
          <div className="task-execution-actions">
            <GitReviewButton taskTitle={page.taskTitle} reportSummary={report.summary} count={report.gitReviewCount}
              target={{ workspaceProjectId: page.workspaceProjectId, taskId: page.taskId, handoffId: current.id, reportId: report.id }}
              readOnly={readOnly} disabled={locked} onSaved={onReviewSaved} />
            <InlineDisclosure title="报告编号与来源">
              <span>报告 ID · <code>{report.id}</code> · 渠道 {report.source}</span>
            </InlineDisclosure>
          </div>
        </article>)}
      </div>}
    </>}
  </section>;
}
