//! 从 `models.ts` 拆出的行动中心契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export type ActionCategory = "intervention" | "notification" | "history";

export type ActionKind =
  | "failed"
  | "authorization"
  | "waiting_input"
  | "running"
  | "completed"
  | "disconnected"
  | "reminder";

export interface ActionItem {
  /** 稳定 ID：`run:<轮次>` / `notification:<通知>` */
  id: string;
  category: ActionCategory;
  kind: ActionKind;
  /** 0=P0 最高 … 3=P3 */
  priority: number;
  source_id: string;
  source_name: string;
  session_external_id: string;
  run_row_id: string | null;
  run_external_id: string | null;
  task_id: string | null;
  task_title: string | null;
  title: string;
  message: string;
  occurred_at: string;
  acked: boolean;
  /** 「需授权」是关键词推断，UI 必须标注 */
  authorization_inferred: boolean;
}

export interface ActionCoverage {
  source_id: string;
  display_name: string;
  enabled: boolean;
  verified: boolean;
  transport_verified: boolean;
  /** 仅 enabled && transport_verified 才算真正接入监控 */
  monitored: boolean;
  last_event_at: string | null;
  /** live | stale | no-events | disabled | not-configured */
  level: string;
  explanation: string;
  note: string;
}

export interface ActionCounts {
  /** 需介入：当前失败（未确认） */
  failed: number;
  /** 需介入：等待授权（关键词推断，未确认） */
  authorization: number;
  /** 需介入：等待输入（未确认） */
  waiting_input: number;
  /** 未读任务提醒 */
  reminder: number;
  /** 通知总数（提醒 + 未被当前状态代表的失败） */
  notification: number;
  /** 历史：运行中 */
  running: number;
  /** 历史：已完成 */
  completed: number;
  /** 历史：连接中断 */
  disconnected: number;
  /** 历史总轮次（最近 30 天） */
  history: number;
  /** 需介入总数 */
  intervention: number;
  /** 徽标数 = 需介入 + 通知（两者不重叠） */
  total: number;
}

export interface ActionFeed {
  items: ActionItem[];
  /** 全局计数：与筛选、分页、当前分类均无关 */
  counts: ActionCounts;
  coverage: ActionCoverage[];
  generated_at: string;
  category: ActionCategory;
  /** 该分类在数据库中的总条数（与筛选无关） */
  db_total: number;
  /** 当前筛选命中的总条数（与分页无关） */
  filtered_total: number;
  /** 当前返回页已加载条数 */
  loaded: number;
  has_more: boolean;
  next_cursor: string | null;
  /** 模块开关：关闭时为 false，items 必为空 */
  enabled: boolean;
}

export interface ActionFilter {
  source_id?: string;
  task_id?: string;
  kind?: ActionKind;
  priority?: number;
  include_acked?: boolean;
  category?: ActionCategory;
  cursor?: string;
  limit?: number;
}
