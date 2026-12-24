// 远程动作通道（S4.1）的类型定义。
//
// 与桌面端 `mobile_sync::remote_actions` 的稳定契约一一对应：
// 动作类型只能从这四个里选，状态只有四种，错误码是桌面端给的稳定字符串。

/** 白名单动作类型。桌面端不接受这四种之外的任何值。 */
export type ActionType =
  | "workflow.run"
  | "workflow.cancel"
  | "scenario.launch"
  | "clipboard.push";

/**
 * 动作状态：
 * - running：已受理、正在执行；
 * - succeeded：执行成功，`result` 里有产出（run_id / item_id 等）；
 * - failed：执行失败，`error` 是稳定错误码；
 * - rejected：参数或白名单不通过，没有执行。
 */
export type ActionStatus = "running" | "succeeded" | "failed" | "rejected";

export interface ActionRecord {
  /** 32 位小写 hex，桌面端生成 */
  id: string;
  type: ActionType;
  status: ActionStatus;
  result?: Record<string, unknown>;
  error?: string;
  reason?: string;
  createdAt: string;
  finishedAt?: string;
}

export interface SubmitActionInput {
  type: ActionType;
  /** 目标对象 ID；`clipboard.push` 必须不传 */
  id?: string;
  /** 仅 `clipboard.push` 使用：`{ text }` */
  payload?: { text: string };
  /**
   * 幂等键（8–64 位字母/数字/下划线/连字符）。
   * 网络重试必须带：否则同一次点击可能在桌面上执行两次。
   */
  idempotencyKey?: string;
}

export interface SubmitActionResult {
  action: ActionRecord;
  /** true = 命中幂等键，复用了上一次的记录，没有重复执行 */
  deduplicated: boolean;
}

/** `GET /v1/catalog` 的工作流条目：只读展示字段，桌面端不下发步骤参数。 */
export interface CatalogWorkflow {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  stepCount: number;
}

/** `GET /v1/catalog` 的场景条目：只读展示字段，桌面端不下发应用路径与网址。 */
export interface CatalogScenario {
  id: string;
  name: string;
  icon?: string;
  appCount: number;
  urlCount: number;
  folderCount: number;
}

/** 远程动作面板的数据源：桌面端当前可运行的工作流与可进入的场景。 */
export interface ActionCatalog {
  workflows: CatalogWorkflow[];
  scenarios: CatalogScenario[];
}