import { useEffect, useState } from "react";
import { Dialog } from "../../../../components/ui";
import type { Task } from "../../../../lib/bridge";
import { queryLifecycleTaskSource, type EntityRef, type LifecycleTaskSource } from "../../../../lib/developmentLifecycle";
import { errorMessage } from "../../../../lib/errors";
import { WorkbenchDetailFacts } from "../../../pageDetail";

type AgentRecords = { key: string; state: "failed"; message: string }
  | { key: string; state: "ready"; task: Task; agents: LifecycleTaskSource["agents"] };

type SourceProps = { target: EntityRef; task: Task; onClose: () => void };

/** The normal global Task drawer has mutations. Archived lifecycle navigation is a read-only projection. */
export function LifecycleArchivedTaskSource(props: SourceProps) {
  const { workspaceProjectId, planningProjectId, kind, id } = props.target;
  return <TaskSourceSession key={JSON.stringify([workspaceProjectId, planningProjectId, kind, id])} {...props} />;
}

function TaskSourceSession({ target, task, onClose }: SourceProps) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<AgentRecords | null>(null);
  const { workspaceProjectId, planningProjectId, kind, id } = target;
  const key = JSON.stringify([workspaceProjectId, planningProjectId, kind, id, attempt]);
  const visible = result?.key === key ? result : null;
  useEffect(() => {
    let current = true;
    async function load() {
      try {
        const context = await queryLifecycleTaskSource({ workspaceProjectId, planningProjectId, kind, id });
        const scope = context.scope;
        if (scope?.workspaceProjectId !== workspaceProjectId || scope.planningProjectId !== planningProjectId
            || scope.kind !== "task" || scope.id !== id || context.task.id !== id) {
          throw new Error("任务来源不属于当前项目或计划，请确认应用已更新");
        }
        if (current) setResult({ key, state: "ready", task: context.task, agents: context.agents });
      } catch (cause) {
        if (current) setResult({ key, state: "failed", message: errorMessage(cause) });
      }
    }
    void load();
    return () => { current = false; };
  }, [workspaceProjectId, planningProjectId, kind, id, key]);

  const source = visible?.state === "ready" ? visible.task : task;
  return <Dialog open title="任务来源（只读）" onClose={onClose}>
    <h3>{source.title}</h3>
    <p>{source.description || "没有任务描述"}</p>
    <WorkbenchDetailFacts rows={[
      { label: "任务状态", value: source.status === "completed" ? "已完成" : "待办" },
      { label: "截止时间", value: source.due_at ?? "未设置" },
      { label: "完成时间", value: source.completed_at ?? "未完成" },
    ]} />
    <h4>关联 Agent 会话</h4>
    {!visible && <p role="status">正在读取 Agent 记录…</p>}
    {visible?.state === "failed" && <p role="alert">{visible.message}{" "}
      <button type="button" className="btn small" onClick={() => setAttempt((value) => value + 1)}>重试读取</button></p>}
    {visible?.state === "ready" && visible.task.linked_agents > visible.agents.length &&
      <p>显示最近 {visible.agents.length} 条，共 {visible.task.linked_agents} 条。</p>}
    {visible?.state === "ready" && (visible.agents.length === 0 ? <p>当前项目没有可显示的关联 Agent 会话。</p> :
      <ul>{visible.agents.map((agent) => <li key={`${agent.source_id}:${agent.session_external_id}`}>
        {agent.title || agent.session_external_id} · {agent.source_name}{agent.last_seen_at ? ` · ${agent.last_seen_at}` : ""}
      </li>)}</ul>)}
  </Dialog>;
}
