// 提醒引擎：负责「哪些任务需要本地通知、排几条、何时清理」，
// 通知通道本身仍由 reminders.ts 提供，这里不重复实现权限/通道逻辑。
//
// 时间语义：tasks.remind_at 与 reminder_schedule.occurrence_at 都是绝对 epoch ms（UTC 存储），
// 系统按设备当前时区把它换算成本地触发时刻。设备跨时区后绝对时刻不变，
// 因此这里绝不按本地墙钟重算已有记录 —— 那会让用户在飞机上把提醒推迟/提前。
import {
  countUpcomingReminderTasks,
  deleteReminderSchedule,
  deleteReminderSchedulesForTask,
  listReminderSchedules,
  listUpcomingReminderTasks,
} from "../db/reminderSchedule";
import { getSetting } from "../db/kv";
import {
  cancelReminder, listScheduledReminderSnapshot, MAX_SCHEDULED_REMINDERS, reminderId, scheduleReminder,
} from "./reminders";

/** 与 docs/MOBILE_STACK.md §9 一致：本地通知最多排 64 条，超出按最远触发时间淘汰 */
export { MAX_SCHEDULED_REMINDERS } from "./reminders";

/** 「10 分钟后」动作开关的 kv 键（通知与后台页维护） */
export const SNOOZE_SETTING_KEY = "reminder_snooze_enabled";

export interface RescheduleResult {
  /** 本次真正写入系统通知的数量 */
  scheduled: number;
  /** 因超出上限、已排期或系统未授权而跳过的数量 */
  skipped: number;
}

let inFlight: Promise<RescheduleResult> | null = null;
let inFlightForce = false;

const scheduleKey = (taskId: string, occurrenceAt: number): string => `${taskId}@${occurrenceAt}`;

/**
 * 全量重建提醒排期。幂等：已有 (task_id, occurrence_at) 记录且时刻仍在未来的任务直接跳过，
 * 不会被重复排期；过期记录、已完成/已删除任务的记录会被清理。
 *
 * 单飞：应用前台恢复等场景可能同时触发多次，这里复用同一轮结果，避免并发重复调用通知 API。
 */
export async function rescheduleAllReminders(): Promise<RescheduleResult> {
  return startReschedule(false);
}

async function startReschedule(forceRebuild: boolean): Promise<RescheduleResult> {
  while (inFlight) {
    // Ordinary requests share any complete reconciliation, and two explicit
    // rebuilds share a forced one. A rebuild must not accidentally return an
    // ordinary round if another started while waiting for the previous round.
    if (!forceRebuild || inFlightForce) return inFlight;
    await inFlight.catch(() => undefined);
  }

  const run = runReschedule(forceRebuild);
  inFlight = run;
  inFlightForce = forceRebuild;
  try {
    return await run;
  } finally {
    if (inFlight === run) {
      inFlight = null;
      inFlightForce = false;
    }
  }
}

async function runReschedule(forceRebuild: boolean): Promise<RescheduleResult> {
  const now = Date.now();
  const [total, tasks, schedules, snoozeRaw] = await Promise.all([
    countUpcomingReminderTasks(now),
    listUpcomingReminderTasks(now, MAX_SCHEDULED_REMINDERS),
    listReminderSchedules(),
    getSetting(SNOOZE_SETTING_KEY),
  ]);
  // Fail closed if native ownership/count is unknown. Do not clear or add
  // requests based only on SQLite evidence; the next normal reconciliation
  // can retry the listing without losing any old evidence.
  const snapshot = await listScheduledReminderSnapshot();
  const snoozeEnabled = snoozeRaw !== "0";

  const desired = new Map(tasks.map(task => [task.id, task.remindAt]));
  const scheduledKeys = new Set(schedules.map(entry => scheduleKey(entry.taskId, entry.occurrenceAt)));
  const prefix = reminderId("");
  const ownedTaskId = (id: string): string | null =>
    id.startsWith(prefix) && id.length > prefix.length ? id.slice(prefix.length) : null;
  const cancelTargets = new Set<string>();
  const blocked = new Set<string>();
  const failures: unknown[] = [];

  const blockForeign = (taskId: string): boolean => {
    const id = reminderId(taskId);
    if (!snapshot.allIds.has(id) || snapshot.ownedIds.has(id)) return false;
    if (!blocked.has(taskId)) {
      blocked.add(taskId);
      failures.push(new Error("任务提醒标识与其他通知冲突，已保留原通知，请稍后重试"));
    }
    return true;
  };

  // Direct scheduling on historical versions or an ambiguous native rejection
  // may leave an owned native request without ledger. Ownership was already
  // checked by the native wrapper, not inferred from its prefix.
  for (const id of snapshot.ownedIds) {
    const taskId = ownedTaskId(id);
    if (taskId === null) continue;
    const wanted = desired.get(taskId);
    const actual = snapshot.occurrenceById.get(id);
    if (forceRebuild || wanted === undefined || (actual !== undefined && actual !== wanted)) {
      cancelTargets.add(taskId);
    }
  }
  for (const entry of schedules) {
    if (blockForeign(entry.taskId)) continue;
    if (forceRebuild) {
      cancelTargets.add(entry.taskId);
      continue;
    }
    const wanted = desired.get(entry.taskId);
    if (wanted === entry.occurrenceAt) continue;
    if (wanted !== undefined && scheduledKeys.has(scheduleKey(entry.taskId, wanted))) {
      // Exact current confirmed row exists; only remove stale redundant rows.
      try { await deleteReminderSchedule(entry.taskId, entry.occurrenceAt); }
      catch (error) { failures.push(error); }
    } else if (wanted !== undefined && snapshot.occurrenceById.get(reminderId(entry.taskId)) === wanted) {
      // The stored request has the desired time but there is no matching ACK
      // ledger. Do not cancel a possibly valid request; reissue its same ID
      // once to obtain a real ACK, then clean redundant rows.
    } else {
      // Old known time must be cancelled before a replacement, never after
      // scheduling the same stable ID.
      cancelTargets.add(entry.taskId);
    }
  }

  for (const taskId of cancelTargets) {
    if (blockForeign(taskId)) continue;
    try {
      await cancelReminder(taskId, true, snapshot);
      await deleteReminderSchedulesForTask(taskId);
    } catch (error) {
      // Native rejection is unknown. Preserve old ledger and the occupied
      // ID in the shared budget. No second attempt in this reconciliation.
      failures.push(error);
      blocked.add(taskId);
    }
  }

  let scheduled = 0;
  let skipped = Math.max(0, total - tasks.length);

  for (const task of tasks) {
    const id = reminderId(task.id);
    const key = scheduleKey(task.id, task.remindAt);
    if (blockForeign(task.id) || blocked.has(task.id) ||
        (!snapshot.ownedIds.has(id) && snapshot.ownedIds.size >= MAX_SCHEDULED_REMINDERS)) {
      skipped += 1;
      continue;
    }
    const actual = snapshot.occurrenceById.get(id);
    if (snapshot.ownedIds.has(id) && scheduledKeys.has(key) &&
        (actual === undefined || actual === task.remindAt)) {
      // Matching previously confirmed ledger + owned native request. Preserve
      // the existing alarm instead of unnecessarily replacing it.
      skipped += 1;
      continue;
    }

    try {
      const ok = await scheduleReminder(task.id, task.title, task.remindAt, snoozeEnabled, snapshot);
      if (!ok) {
        skipped += 1;
        continue;
      }
      // scheduleReminder wrote the exact ledger after a matched native ACK.
      // A legacy redundant ledger may remain from an unknown earlier request.
      for (const entry of schedules) {
        if (entry.taskId === task.id && entry.occurrenceAt !== task.remindAt) {
          await deleteReminderSchedule(entry.taskId, entry.occurrenceAt);
        }
      }
      scheduled += 1;
    } catch (error) {
      // Expo may store the request before refusing the alarm. Reserve the stable
      // ID conservatively, do not write fake confirmation or retry inside this
      // round; an independent task can still be attempted.
      snapshot.allIds.add(id);
      snapshot.ownedIds.add(id);
      failures.push(error);
    }
  }
  if (failures.length > 0) throw failures[0];

  return { scheduled, skipped };
}

/**
 * 取消并清理单个任务的全部排期记录。
 * 若此刻有一轮 reschedule 在跑，先等它结束再清理，否则它可能在本函数返回后把记录写回来。
 */
export async function clearTaskReminder(taskId: string): Promise<void> {
  const running = inFlight;
  if (running) {
    // 重建失败不应阻止清理动作，因此这里吞掉错误；调用方仍会拿到清理本身的异常
    await running.catch(() => undefined);
  }

  await cancelReminder(taskId, true);
  await deleteReminderSchedulesForTask(taskId);
}

/**
 * 整体重建：仅取消确认归属的旧任务提醒，清除已确认记录后再排。
 *
 * 为什么需要它：通知上的动作按钮属于「排期时」就固定下来的内容（categoryIdentifier），
 * 老版本排下的通知即使升级了应用也不会长出按钮。只在通知能力版本变化时调用一次，
 * 避免每次启动都把 64 条通知全部重排。
 */
export async function rebuildAllReminders(): Promise<RescheduleResult> {
  // Rebuild uses the same per-item confirmation loop. An in-flight ordinary
  // round cannot satisfy a forced rebuild; parallel forced requests coalesce.
  return startReschedule(true);
}
