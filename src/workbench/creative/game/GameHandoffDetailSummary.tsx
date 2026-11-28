//! W6 交接详情摘要：状态、时效警告、目标/边界、验收标准与授权引用。
import { AlertTriangle, ClipboardList } from "lucide-react";

import { gameHandoffStatusLabel } from "./types";
import type { GameHandoff, GameHandoffContextSnapshot } from "./types";
import { formatTime, statusTone } from "./handoffModel";

interface GameHandoffDetailSummaryProps {
  selected: GameHandoff;
  selectedStale: boolean;
  context: GameHandoffContextSnapshot | null;
}

export default function GameHandoffDetailSummary({
  selected,
  selectedStale,
  context,
}: GameHandoffDetailSummaryProps) {
  return (
    <>
              <div className="gc-handoff-detail-head">
                <span
                  className={`gc-handoff-status gc-handoff-status-${statusTone(
                    selected.status,
                  )}`}
                >
                  {gameHandoffStatusLabel(selected.status)}
                </span>
                <div>
                  <b>{selected.summary}</b>
                  <p className="gc-muted">
                    {selected.targetAgentId
                      ? `执行方：${selected.targetAgentId}`
                      : "执行方：未指派（人工交接）"}
                    {` · 交接人：${selected.createdBy}`}
                    {` · revision ${selected.revision}`}
                    {` · ${formatTime(selected.createdAt)}`}
                  </p>
                </div>
              </div>

              {selected.objectArchived ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} /> 对象已归档；本交接只读，不能再回执或核验。
                </p>
              ) : selectedStale ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} />
                  对象在装配后已从 revision {selected.objectRevision} 变为{" "}
                  {selected.objectCurrentRevision}；旧交接已过期，必须重新装配后再交给 Agent。
                </p>
              ) : null}
              {!selected.taskItemExists ? (
                <p className="gc-handoff-warning">
                  <AlertTriangle size={13} /> 交接任务已被删除；回执仍可追溯，但不能再据此验收。
                </p>
              ) : null}

              <div className="gc-handoff-meta">
                <span>
                  交接任务 <b>{selected.taskTitle || "已删除"}</b>
                </span>
                <span>
                  设计版本{" "}
                  <b>
                    {selected.designVersionNo
                      ? `v${selected.designVersionNo}`
                      : "缺失"}
                  </b>
                </span>
                <span>
                  对象 revision <b>{selected.objectRevision}</b>
                </span>
                <span>
                  上下文预算 <b>{selected.contextBudget}</b>
                </span>
                <span>
                  回执 <b>{selected.reportCount}</b>
                </span>
              </div>

              <div className="gc-handoff-columns">
                <div className="gc-handoff-panel">
                  <h5>目标与边界</h5>
                  <ul className="gc-handoff-bullets">
                    {selected.goals.length === 0 ? (
                      <li className="gc-muted">未填写目标</li>
                    ) : (
                      selected.goals.map((goal) => <li key={goal}>{goal}</li>)
                    )}
                    {selected.nonGoals.map((goal) => (
                      <li key={`non-${goal}`} className="gc-muted">
                        非目标：{goal}
                      </li>
                    ))}
                    {selected.allowedScope.map((scope) => (
                      <li key={`scope-${scope}`}>
                        <code>{scope}</code>
                      </li>
                    ))}
                    {selected.forbiddenActions.map((action) => (
                      <li key={`forbidden-${action}`} className="gc-handoff-danger">
                        禁止：{action}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="gc-handoff-panel">
                  <h5>验收标准</h5>
                  <ul className="gc-handoff-bullets">
                    {selected.acceptanceCriteria.map((criterion) => (
                      <li key={criterion}>{criterion}</li>
                    ))}
                  </ul>
                  <h6>上下文摘要</h6>
                  {context ? (
                    <p className="gc-handoff-context">
                      <ClipboardList size={13} />
                      {`${context.counts.returnedRelations}/${context.counts.relations} 条一跳关系 · `}
                      {`${context.counts.activeTestCases} 个有效用例 · `}
                      {`${context.counts.implementationRefs} 条实现引用`}
                      {context.truncated.relations ? " · 关系已按预算截断" : ""}
                    </p>
                  ) : (
                    <p className="gc-muted">上下文快照不可读。</p>
                  )}
                </div>
              </div>

              <div className="gc-handoff-refs-readonly">
                <h6>授权工程引用</h6>
                {selected.authorizedRefs.length === 0 ? (
                  <p className="gc-muted">未授权任何工程引用。</p>
                ) : (
                  <ul>
                    {selected.authorizedRefs.map((ref) => (
                      <li key={ref.linkId}>
                        <b>{ref.name}</b>
                        <span className="gc-muted">
                          {ref.role || ref.kind} · {ref.relativePath || "相对路径缺失"}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
    </>
  );
}
