//! 从 `models.ts` 拆出的任务、提醒与任务统计契约。
//!
//! 本文件只含类型，不放运行时代码；由 `models.ts` barrel 汇总，外部继续从 `contracts/models` 导入。

export interface RecurrenceRule {
  id: string;
  freq: "daily" | "weekly" | "monthly";
  interval: number;
  by_weekday: number[];
  by_monthday: number | null;
  /** 每月第 N 个星期X（1..=5）或最后一个（-1）；v20 新增，旧数据为 null */
  by_setpos?: number | null;
  until: string | null;
  anchor: string;
}

export interface Task {
  id: string;
  title: string;
  description: string;
  priority: number;
  status: "pending" | "completed";
  category: string;
  tags: string[];
  due_at: string | null;
  remind_at: string | null;
  advance_minutes: number;
  recurrence: RecurrenceRule | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  linked_agents: number;
  /** 最早未触发提醒时间（task_reminders 聚合；展示真实下次通知时间） */
  next_remind_at?: string | null;
}

export interface TaskInput {
  title: string;
  description?: string;
  priority?: number;
  category?: string;
  tags?: string[];
  due_at?: string | null;
  remind_at?: string | null;
  advance_minutes?: number;
  recurrence?: RecurrenceRuleInput | null;
}

export interface RecurrenceRuleInput {
  freq: string;
  interval: number;
  by_weekday: number[];
  by_monthday: number | null;
  /** 每月第 N 个星期X（1..=5）或最后一个（-1）；仅 monthly + by_weekday 有效 */
  by_setpos?: number | null;
}

/** 延后实际改动的一条提醒（撤销按 (id, snoozed_to) 条件恢复） */
export interface SnoozeChange {
  id: string;
  snoozedTo: string;
  restoreTo: string;
}

/** snooze_reminder 返回：前端据此展示真实下次通知时间与「撤销」 */
export interface SnoozeResult {
  taskId: string;
  taskTitle: string;
  changed: SnoozeChange[];
  insertedId: string | null;
  nextRemindAt: string;
}

/** 倒计时数据源：未触发提醒 + 任务信息（active_reminders 命令） */
export interface ActiveReminder {
  reminderId: string;
  taskId: string;
  taskTitle: string;
  remindAt: string;
  occurrence: string;
  kind: string;
  snoozed: boolean;
  taskStatus: string;
  hasRecurrence: boolean;
}

export interface TaskFilter {
  view?: string;
  status?: string;
  category?: string;
  tag?: string;
  priority?: number;
  search?: string;
  sort?: string;
  /**
   * 返回条数上限（后端 clamp 1..=200，缺省 = 原行为不变）。
   * 胶囊轻量列表用它把 payload 压到面板实际展示的量；完整页不传。
   */
  limit?: number;
}

export interface ParsedInput {
  title: string;
  due_at: string | null;
  recurrence: RecurrenceRuleInput | null;
  advance_minutes: number | null;
  matched: string[];
  has_explicit_time: boolean;
  date_only: boolean;
}

/** 全局任务统计（跨所有筛选视图）。 */
export interface TaskStats {
  pending: number;
  overdue: number;
  due_today: number;
  completed_today: number;
  next_due_at: string | null;
}

/** apply_window_material 的返回。 */
export interface MaterialResult {
  material: string;
  /** 玻璃渲染已生效（CSS 或原生都算） */
  applied: boolean;
  /** 原生模糊真正生效（仅 mica/acrylic/blur）；旧后端可能缺省 */
  native?: boolean;
  /** 实际命中的效果名：mica / acrylic / blur / css / none */
  effect: string;
  os_version: string;
}

export interface TaskAgentLink {
  id: string;
  task_id: string;
  source_id: string;
  session_external_id: string;
  run_external_id: string | null;
  created_at: string;
  available: boolean;
}
