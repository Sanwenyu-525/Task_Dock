//! tasks 域的 IPC 封装：任务、子任务与提醒调度。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { Task, TaskInput, RecurrenceRuleInput, SnoozeChange, SnoozeResult, ActiveReminder, TaskFilter, ParsedInput, TaskStats, TaskAgentLink, TaskContext, ReminderLinkKind, TaskReminderLink } from "../contracts/models";
// ── 任务 ──
export const listTasks = (filter: TaskFilter) => invoke<Task[]>("list_tasks", { filter });

/** 按 ID 读取单个任务；用于微件点击时主窗当前筛选列表未加载该任务的场景。 */
export const fetchTask = (id: string) => invoke<Task>("fetch_task", { id });

export const taskStats = () => invoke<TaskStats>("task_stats");

export const createTask = (input: TaskInput, traceId?: string | null) =>
  invoke<Task>("create_task", { input, traceId: traceId ?? null });

export const updateTask = (id: string, input: TaskInput) => invoke<Task>("update_task", { id, input });

/** 带 CAS 的更新：`expectedUpdatedAt` 与任务当前值不一致时后端返回 CONFLICT。 */
export const updateTaskChecked = (
  id: string,
  input: TaskInput,
  expectedUpdatedAt: string,
) => invoke<Task>("update_task_cas", { id, input, expectedUpdatedAt });

export const toggleTask = (id: string) => invoke<Task>("toggle_task", { id });

export const deleteTask = (id: string) => invoke<void>("delete_task", { id });

export const undoTaskCompletion = (task: Pick<Task, "id" | "updated_at">) =>
  invoke<Task>("undo_task_completion", { id: task.id, updatedAt: task.updated_at });

export const parseQuickAdd = (text: string) => invoke<ParsedInput>("parse_quick_add", { text });

export const createFromQuickAdd = (
  text: string,
  dueAt: string | null,
  recurrence: RecurrenceRuleInput | null,
  advanceMinutes: number | null,
) => invoke<Task>("create_from_quick_add", { text, dueAt, recurrence, advanceMinutes });

export const snoozeReminder = (taskId: string, minutes: number) =>
  invoke<SnoozeResult>("snooze_reminder", { taskId, minutes });

export const undoSnooze = (
  taskId: string,
  changes: SnoozeChange[],
  insertedId: string | null,
) => invoke<[number, number]>("undo_snooze", { taskId, changes, insertedId });

export const activeReminders = () => invoke<ActiveReminder[]>("active_reminders");

export const cancelReminders = (taskId: string) => invoke<number>("cancel_reminders", { taskId });

export const linkTaskAgent = (
  taskId: string,
  sourceId: string,
  sessionExternalId: string,
  runExternalId?: string,
) => invoke<TaskAgentLink>("link_task_agent", { taskId, sourceId, sessionExternalId, runExternalId });

export const unlinkTaskAgent = (linkId: string) => invoke<void>("unlink_task_agent", { linkId });

export const listTaskLinks = (taskId: string) => invoke<TaskAgentLink[]>("list_task_links", { taskId });

export const pendingItemsToTasks = (items: string[]) =>
  invoke<Task[]>("pending_items_to_tasks", { items });

export const taskContext = (taskId: string) => invoke<TaskContext>("task_context", { taskId });

/** 一个任务最多一条联动；set 覆盖既有关联，目标已删除时拒绝。 */
export const taskReminderLinkGet = (taskId: string) =>
  invoke<TaskReminderLink | null>("task_reminder_link_get", { taskId });

export const taskReminderLinkSet = (
  taskId: string,
  targetKind: ReminderLinkKind,
  targetId: string,
) => invoke<TaskReminderLink>("task_reminder_link_set", { taskId, kind: targetKind, targetId });

export const taskReminderLinkClear = (taskId: string) =>
  invoke<void>("task_reminder_link_clear", { taskId });
