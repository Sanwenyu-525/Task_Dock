import { useState } from "react";
import { queryLifecycleObject, type EntityRef } from "../lib/developmentLifecycle";
import { errorMessage } from "../lib/errors";
import { useLifecycleResource } from "./creative/development/lifecycle/useLifecycleResource";

export function TaskIssueBlockers({ workspaceProjectId, taskId, onOpen }: {
  workspaceProjectId: string; taskId: string; onOpen?: (ref: EntityRef) => void;
}) {
  const [refresh, setRefresh] = useState(0);
  const result = useLifecycleResource(JSON.stringify([workspaceProjectId, taskId]), async () => {
    const detail = await queryLifecycleObject({ workspaceProjectId, kind: "task", id: taskId, planningProjectId: null });
    if (detail.item.ref.workspaceProjectId !== workspaceProjectId || detail.item.ref.id !== taskId
        || detail.relations.some((relation) => relation.ref.workspaceProjectId !== workspaceProjectId)) {
      throw new Error("阻塞关系与当前项目不一致，请重新读取");
    }
    if (detail.relationsUnavailable) throw new Error("阻塞关系暂时无法读取，请刷新阻塞关系");
    return detail;
  }, true, refresh);
  const blockers = result.data?.relations.filter((relation) => relation.ref.kind === "issue"
    && ["reverse:fixed_by", "reverse:handled_by"].includes(relation.relation)) ?? [];
  return <section aria-label="阻塞任务解除的需求与 Bug">
    <p>先打开具体需求或 Bug，在追溯关系中解除对应关系，再返回任务关联手动重试。不会自动解除其他关系。</p>
    {result.busy && <p role="status">正在读取阻塞需求与 Bug…</p>}
    {result.error && <p role="alert">{errorMessage(result.error)}</p>}
    <ul>{blockers.map((relation) => <li key={`${relation.relation}:${relation.ref.id}`}>
      <button className="btn ghost small" type="button" disabled={!onOpen || Boolean(result.error)}
        onClick={() => onOpen?.(relation.ref)}>{relation.title}</button>
      <span>{relation.relation === "reverse:fixed_by" ? "修复的 Bug" : "处理的需求"}</span>
    </li>)}</ul>
    {result.data && !blockers.length && <p>当前读取范围内没有阻塞需求或 Bug；关系可能已变化，请刷新后返回任务关联核对。</p>}
    {result.data?.relationsTruncated && <p role="status">关联对象已截断，当前列表不是全部关系，请通过研发工作项继续核对。</p>}
    <button className="btn small" type="button" disabled={result.busy} onClick={() => setRefresh((value) => value + 1)}>刷新阻塞关系</button>
  </section>;
}
