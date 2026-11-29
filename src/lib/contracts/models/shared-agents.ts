//! 从 `models.ts` 拆出的Agent 共享工作空间与操作生命周期契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export type AgentAccessData = Record<string, unknown>;

/** MCP 写入成功后主进程广播（v37）：payload camelCase。 */
export interface PlanningChangedEvent {
  kind:
    | "project"
    | "plan"
    | "feature"
    | "step"
    | "milestone"
    | "activity"
    | "task"
    | "note";
  /** 项目根 ID（计划事件也带所属项目根） */
  projectId?: string;
  /** 计划 ID（kind=plan 时必带）；不得用 projectId 冒充 */
  planId?: string;
  featureId?: string;
  revision?: number;
}

export type AgentOperationStatus =
  | "running"
  | "committed"
  | "failed"
  | "conflict"
  | "interrupted";

/** 可验证阶段：由入口在真实节点推进，界面不得据此推算百分比。 */
export type AgentOperationPhase = "started" | "writing" | "finalizing" | "done";

export type AgentOperationInterface = "cli" | "mcp" | "rest" | "file" | "ui" | "system";

export interface AgentOperation {
  id: string;
  /** Agent 身份快照（本机用户为 `local`，未认证文件为 `file:...`）。 */
  agentId: string;
  actorKind: "agent" | "local" | "system";
  interface: AgentOperationInterface;
  action: string;
  resourceKind: string;
  /** 新建资源在提交前为空，成功后绑定真实 ID。 */
  resourceId: string;
  projectId: string;
  status: AgentOperationStatus;
  phase: AgentOperationPhase;
  /**
   * 状态版本：后端每次**真实状态变更**（状态/阶段/资源绑定/详情追加）单调 +1。
   * 心跳不推进。前端以它优先于 `updatedAt` 判定先后，避免同一时间戳
   * 或时钟回拨让终态被旧事件覆盖。旧后端可能不返回（按 v88 之前的数据处理）。
   */
  stateRevision?: number;
  revision?: number;
  requestId: string;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  leaseExpiresAt?: string;
  errorCode: string;
  detail: string;
}

/** 复合游标：同一时间戳下用 id 继续分页，不跳行也不重复。 */
export interface AgentOperationCursor {
  updatedAt: string;
  id: string;
}

export interface AgentOperationSync {
  operations: AgentOperation[];
  cursor: AgentOperationCursor | null;
  activeCount: number;
  hasMore: boolean;
}

/** `agent-operation-changed` 事件载荷（与 AgentOperation 同构）。 */
export type AgentOperationChangeEvent = AgentOperation;
