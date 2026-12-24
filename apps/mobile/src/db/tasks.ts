// 任务仓储：所有 SQL 只出现在这一层，UI 不直接碰数据库。
// 每次写业务表与写 outbox 在同一事务内完成，保证「要么都成功，要么都不发生」。
import type { SQLiteDatabase } from "expo-sqlite";

import { advanceOccurrence, parseRecurrence } from "../domain/recurrence";
import type { NewTaskInput, Priority, Task, TaskStatus } from "../domain/types";
import { newId } from "../lib/id";

import { getDatabase } from "./database";
import { withLocalWrite } from "./localWrite";
import {
  attachBaseFields,
  pickBaseFields,
  taskBaseSnapshotFromTask,
} from "./outboxBase";
import { clampPriority, mapTaskRow, TASK_COLUMNS, type TaskDbRow } from "./taskRows";

export { updateTask } from "./taskUpdate";

/**
 * 任务三态更新补丁（docs/MOBILE_STACK.md §3.3）：
 * - 键缺失（或显式 undefined）= 不改；
 * - null = 清空（NOT NULL 列落到该列默认值：description → ''，priority → 0）；
 * - 有值 = 写入。
 *
 * 为什么必须区分「缺失」与「null」：同步协议与桌面端 TaskInput 都用 Option<Option<T>>
 * 表达同样的语义。如果这里把 null 和缺失合并成「不改」，用户永远无法清空截止时间；
 * 如果合并成「清空」，一次只改标题的更新会静默抹掉提醒与重复规则。
 */
export interface TaskPatch {
  /** 空字符串会被拒绝：标题是任务的必填展示字段 */
  title?: string;
  /** null 等价于空字符串 */
  description?: string | null;
  /** null 等价于 0（无优先级） */
  priority?: Priority | null;
  dueAt?: number | null;
  remindAt?: number | null;
  /** null 表示不提前提醒；有值时必须是 >= 0 的整数分钟 */
  advanceMinutes?: number | null;
  recurrenceRule?: string | null;
  category?: string | null;
  /** null 表示清空标签；有值时逐项 trim 并丢弃空串 */
  tags?: string[] | null;
}

/** 列表查询选项：只在调用方显式给出时才收窄，未给出的调用方保持原行为。 */
export interface ListTasksOptions {
  /** 精确匹配 tasks.category（生活页传「生活」）。 */
  category?: string | null;
  /** 最大返回条数，钳制到 1–500；生活页只取自己需要的一页。 */
  limit?: number;
}

export async function listTasks(options?: ListTasksOptions): Promise<Task[]> {
  const db = getDatabase();
  if (!options || (!options.category && options.limit == null)) {
    // 原有调用方（任务页、小组件、设置等）的语义逐字保留：不排序、不限制条数。
    const rows = await db.getAllAsync<TaskDbRow>(
      `SELECT ${TASK_COLUMNS} FROM tasks WHERE deleted_at IS NULL`,
    );
    return rows.map(mapTaskRow);
  }
  // 生活待办复用同一张 tasks 表与同一仓储：过滤/排序/限量全部下推 SQLite，
  // 不再先读全表再在 JS 里 filter。分页上限避免异常大数据拖垮页面。
  const where = ["deleted_at IS NULL"];
  const params: Array<string | number> = [];
  if (options.category) {
    where.push("category = ?");
    params.push(options.category);
  }
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit ?? 200)));
  params.push(limit);
  const rows = await db.getAllAsync<TaskDbRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks
      WHERE ${where.join(" AND ")}
      ORDER BY (status = 'pending') DESC,
               COALESCE(due_at, 9223372036854775807) ASC,
               created_at DESC, id ASC
      LIMIT ?`,
    params,
  );
  return rows.map(mapTaskRow);
}

export async function getTask(id: string): Promise<Task | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<TaskDbRow>(
    `SELECT ${TASK_COLUMNS} FROM tasks WHERE id = ? AND deleted_at IS NULL`,
    [id],
  );
  return row ? mapTaskRow(row) : null;
}

export function buildTask(input: NewTaskInput, now = Date.now()): Task {
  return {
    id: newId("t"),
    title: input.title.trim(),
    description: input.description?.trim() ?? "",
    status: "pending",
    priority: clampPriority(input.priority ?? 0),
    category: input.category ?? null,
    tags: input.tags?.map((tag) => tag.trim()).filter((tag) => tag.length > 0) ?? [],
    dueAt: input.dueAt ?? null,
    remindAt: input.remindAt ?? null,
    advanceMinutes: input.advanceMinutes ?? null,
    recurrenceRule: input.recurrenceRule ?? null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    rev: 0,
    serverRev: 0,
  };
}

/**
 * 在调用方已开启的事务内插入任务并登记 outbox。
 * 单独暴露是为了让「收集箱转任务」这类跨实体操作保持单事务。
 */
export async function insertTaskInTx(db: SQLiteDatabase, task: Task, now: number): Promise<void> {
  await db.runAsync(
    `INSERT INTO tasks (${TASK_COLUMNS})
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      task.id,
      task.title,
      task.description,
      task.status,
      task.priority,
      task.category,
      JSON.stringify(task.tags),
      task.dueAt,
      task.remindAt,
      task.advanceMinutes,
      task.recurrenceRule,
      task.createdAt,
      task.updatedAt,
      task.completedAt,
      task.rev,
      task.serverRev,
    ],
  );
  await db.runAsync(
    `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [newId("op"), "task", task.id, 0, JSON.stringify({ type: "create", title: task.title }), now],
  );
}

export async function createTask(input: NewTaskInput): Promise<Task> {
  const db = getDatabase();
  const now = Date.now();
  const task = buildTask(input, now);
  await withLocalWrite(db, () => insertTaskInTx(db, task, now));
  return task;
}

/** 切换完成状态的结果：普通完成/恢复 advanced 为 null；重复任务推进期次时给出前后时间 */
export interface ToggleOutcome {
  task: Task | null;
  advanced: { fromDueAt: number | null; toDueAt: number } | null;
}

/**
 * 切换完成状态。
 *
 * 重复任务与桌面端 `toggle_task` 保持同一语义：完成**本期**不是把任务标记成已完成，
 * 而是把 due_at / remind_at 推进到下一次发生，任务继续待办（循环任务）。
 * 否则用户每完成一次就会得到一条已完成任务，列表会越滚越长，且与桌面端表现不一致。
 * 普通任务：完成时间只在「转为完成」时写入，恢复待办则清空。
 */
export async function toggleTask(id: string): Promise<ToggleOutcome> {
  const db = getDatabase();
  const current = await getTask(id);
  if (!current) return { task: null, advanced: null };

  const now = Date.now();

  if (current.status === "pending") {
    const rule = parseRecurrence(current.recurrenceRule);
    if (rule) {
      const nextDue = advanceOccurrence(rule, current.dueAt, now);
      if (nextDue != null) {
        // 提醒偏移：优先用 advance_minutes（桌面端同义字段），没有时退回 due - remind。
        // 原本没提醒就保持没有，不凭空造一条提醒。
        const offset =
          current.advanceMinutes != null
            ? current.advanceMinutes * 60_000
            : current.dueAt != null && current.remindAt != null
              ? current.dueAt - current.remindAt
              : null;
        const nextRemind =
          current.remindAt == null ? null : offset != null ? nextDue - offset : nextDue;

        await withLocalWrite(db, async () => {
          // rev 自增：与桌面端一致，每次写入推进版本号，供后续同步判定冲突
          await db.runAsync(
            `UPDATE tasks SET due_at = ?, remind_at = ?, updated_at = ?, rev = rev + 1 WHERE id = ?`,
            [nextDue, nextRemind, now, id],
          );
          await db.runAsync(
            `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [
              newId("op"),
              "task",
              id,
              current.serverRev,
              JSON.stringify({
                type: "advance",
                dueAt: nextDue,
                remindAt: nextRemind,
                ...attachBaseFields(
                  pickBaseFields(taskBaseSnapshotFromTask(current), ["dueAt", "remindAt"]),
                ),
              }),
              now,
            ],
          );
        });

        return {
          task: { ...current, dueAt: nextDue, remindAt: nextRemind, updatedAt: now, rev: current.rev + 1 },
          advanced: { fromDueAt: current.dueAt, toDueAt: nextDue },
        };
      }
      // 规则存在但无法产出下一次（字段组合异常）：退回普通完成，
      // 至少让用户能关掉这条任务，而不是点完成毫无反应。
    }
  }

  const nextStatus: TaskStatus = current.status === "pending" ? "completed" : "pending";
  const completedAt = nextStatus === "completed" ? now : null;

  await withLocalWrite(db, async () => {
    await db.runAsync(
      `UPDATE tasks SET status = ?, completed_at = ?, updated_at = ?, rev = rev + 1 WHERE id = ?`,
      [nextStatus, completedAt, now, id],
    );
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        newId("op"),
        "task",
        id,
        current.serverRev,
        JSON.stringify({
          type: "status",
          status: nextStatus,
          ...attachBaseFields(
            pickBaseFields(taskBaseSnapshotFromTask(current), ["status", "completedAt"]),
          ),
        }),
        now,
      ],
    );
  });

  return {
    task: { ...current, status: nextStatus, completedAt, updatedAt: now, rev: current.rev + 1 },
    advanced: null,
  };
}

/** 软删除：只置 deleted_at，保留行以便后续生成同步墓碑 */
export async function deleteTask(id: string): Promise<void> {
  const db = getDatabase();
  const current = await getTask(id);
  if (!current) return;

  const now = Date.now();
  await withLocalWrite(db, async () => {
    await db.runAsync(
      `UPDATE tasks SET deleted_at = ?, updated_at = ?, rev = rev + 1 WHERE id = ?`,
      [now, now, id],
    );
    await db.runAsync(
      `INSERT INTO outbox (op_id, entity, target_id, base_rev, payload, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [newId("op"), "task", id, current.serverRev, JSON.stringify({ type: "delete" }), now],
    );
  });
}

export async function countPendingOutbox(): Promise<number> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox");
  return row?.n ?? 0;
}
