// 本地通知：只负责「手机侧」提醒，与桌面端提醒需按 (task_id, 发生次, 设备) 去重（联动模式接入后实现）。
// 用默认精度排期，不申请 SCHEDULE_EXACT_ALARM：精确定时属敏感权限，且 Android 16 上仍可能被延后。
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";
import { saveReminderSchedule } from "../db/reminderSchedule";

export const REMINDER_CHANNEL_ID = "task-reminders";
/** 共享任务提醒排期上限：直接排期与批量对账使用同一预算。 */
export const MAX_SCHEDULED_REMINDERS = 64;

/** 提醒通知上的动作按钮：动作 id 会原样回传给响应监听器 */
export const REMINDER_CATEGORY_ID = "task-reminder-actions";
/** 关闭「10 分钟后」动作时使用的类别：只有「完成」按钮 */
export const REMINDER_CATEGORY_ID_BASIC = "task-reminder-basic";
export const REMINDER_ACTION_COMPLETE = "complete";
export const REMINDER_ACTION_SNOOZE = "snooze";
export const SNOOZE_MINUTES = 10;

/**
 * 注册动作按钮。进程内只做一次；失败时清掉缓存，下次排期还能重试。
 * 必须在排期之前注册，否则系统不认识 categoryIdentifier，通知上没有按钮。
 * 两个类别一起注册：完整版（完成 + 10 分钟后）与基础版（仅完成），
 * 排期时按用户开关选择类别（见 scheduleReminder 的 snooze 参数）。
 */
let categoryReady: Promise<void> | null = null;

export function ensureReminderCategory(): Promise<void> {
  if (!categoryReady) {
    categoryReady = Promise.all([
      Notifications.setNotificationCategoryAsync(REMINDER_CATEGORY_ID, [
        { identifier: REMINDER_ACTION_COMPLETE, buttonTitle: "完成" },
        { identifier: REMINDER_ACTION_SNOOZE, buttonTitle: `${SNOOZE_MINUTES} 分钟后` },
      ]),
      Notifications.setNotificationCategoryAsync(REMINDER_CATEGORY_ID_BASIC, [
        { identifier: REMINDER_ACTION_COMPLETE, buttonTitle: "完成" },
      ]),
    ])
      .then(() => undefined)
      .catch((error: unknown) => {
        categoryReady = null;
        throw error;
      });
  }
  return categoryReady;
}

/** 用任务 id 派生通知 id，重复排期自动覆盖，取消时无需额外映射表 */
export const reminderId = (taskId: string): string => `remind-${taskId}`;

export function installNotificationHandler(): void {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync(REMINDER_CHANNEL_ID, {
    name: "任务提醒",
    importance: Notifications.AndroidImportance.DEFAULT,
    sound: null,
  });
}

export async function ensurePermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) {
    await ensureChannel();
    return true;
  }
  if (!current.canAskAgain) return false;
  const asked = await Notifications.requestPermissionsAsync();
  if (asked.granted) await ensureChannel();
  return asked.granted;
}

export async function getPermissionLabel(): Promise<string> {
  const status = await Notifications.getPermissionsAsync();
  if (status.granted) return "已允许";
  if (!status.canAskAgain) return "已拒绝（需在系统设置中开启）";
  return "未授权";
}

/** Native scheduled request evidence, not a claim that Android will deliver an alarm. */
export interface ScheduledReminderSnapshot {
  allIds: Set<string>;
  ownedIds: Set<string>;
  occurrenceById: Map<string, number>;
}

function dateOccurrence(trigger: unknown): number | undefined {
  if (trigger === null || typeof trigger !== "object") return undefined;
  // Installed Expo Android serializes DATE as {type:"date", value: epochMs};
  // some runtimes expose date instead. Never infer an unknown trigger's time.
  const { type, value, date } = trigger as { type?: unknown; value?: unknown; date?: unknown };
  if (type !== "date") return undefined;
  const raw = value ?? date;
  const ms = raw instanceof Date ? raw.getTime() : typeof raw === "number" ? raw : NaN;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** Read one authoritative native request listing; absence is not inferred on failure. */
export async function listScheduledReminderSnapshot(): Promise<ScheduledReminderSnapshot> {
  const scheduled = await Notifications.getAllScheduledNotificationsAsync();
  const allIds = new Set<string>();
  const ownedIds = new Set<string>();
  const occurrenceById = new Map<string, number>();
  for (const item of scheduled) {
    if (typeof item.identifier !== "string" || !item.identifier) continue;
    allIds.add(item.identifier);
    const data = item.content?.data;
    const taskId = data?.taskId;
    // A lookalike ID is not evidence of ownership.
    if (data?.kind !== "task-reminder" || typeof taskId !== "string" || !taskId ||
        item.identifier !== reminderId(taskId)) continue;
    ownedIds.add(item.identifier);
    const at = dateOccurrence(item.trigger);
    if (at !== undefined) occurrenceById.set(item.identifier, at);
  }
  return { allIds, ownedIds, occurrenceById };
}

function assertOwnedOrAbsent(state: ScheduledReminderSnapshot, id: string): void {
  if (state.allIds.has(id) && !state.ownedIds.has(id)) {
    throw new Error("任务提醒标识与其他通知冲突，已保留原通知，请稍后重试");
  }
}

export async function scheduleReminder(
  taskId: string,
  title: string,
  atMs: number,
  /** false = 用基础类别（只有「完成」按钮）；开关变化只影响之后排期的提醒 */
  snoozeEnabled = true,
  /** 批量对账传入本轮同一快照；直接调用自己读取，不按未知列表盲调度。 */
  snapshot?: ScheduledReminderSnapshot,
): Promise<boolean> {
  if (atMs <= Date.now()) return false;
  const granted = await ensurePermission();
  if (!granted) return false;

  // 动作按钮注册失败不影响「到点弹通知」，因此不让它拦住排期
  await ensureReminderCategory().catch(() => undefined);

  const state = snapshot ?? await listScheduledReminderSnapshot();
  const id = reminderId(taskId);
  assertOwnedOrAbsent(state, id);
  if (!state.ownedIds.has(id) && state.ownedIds.size >= MAX_SCHEDULED_REMINDERS) {
    throw new Error("任务提醒排期数量已达到上限");
  }
  // Permission UI / native lookups can consume the remaining time. Expo may
  // resolve an already expired DATE identifier after discarding the request.
  if (atMs <= Date.now()) return false;
  const actualId = await Notifications.scheduleNotificationAsync({
    identifier: id,
    content: {
      title: "TaskDock",
      body: title,
      sound: false,
      categoryIdentifier: snoozeEnabled ? REMINDER_CATEGORY_ID : REMINDER_CATEGORY_ID_BASIC,
      // 动作处理器靠 data.taskId 找到要操作的任务（不解析通知 id 字符串）
      data: { kind: "task-reminder", taskId },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: new Date(atMs),
      channelId: REMINDER_CHANNEL_ID,
    },
  });
  if (actualId !== id) throw new Error("系统提醒排期回执未能匹配任务");
  state.allIds.add(id);
  state.ownedIds.add(id);
  state.occurrenceById.set(id, atMs);
  // A request that expires inside the native call is no longer a confirmed
  // future reminder. Reserve its ID for this snapshot, but do not write ledger.
  if (atMs <= Date.now()) return false;
  // Both direct scheduling and reconciliation use this one confirmed ACK write.
  // A native rejection (even after it stores a request) must not write a ledger.
  await saveReminderSchedule({
    taskId,
    occurrenceAt: atMs,
    notificationId: id,
    scheduledAt: Date.now(),
  });
  return true;
}

export async function cancelReminder(
  taskId: string,
  requireConfirmation = false,
  snapshot?: ScheduledReminderSnapshot,
): Promise<void> {
  try {
    const state = snapshot ?? await listScheduledReminderSnapshot();
    const id = reminderId(taskId);
    assertOwnedOrAbsent(state, id);
    // Confirmed absence is already a successful cleanup; no blind native call.
    if (!state.allIds.has(id)) return;
    await Notifications.cancelScheduledNotificationAsync(id);
    state.allIds.delete(id);
    state.ownedIds.delete(id);
    state.occurrenceById.delete(id);
  } catch (error) {
    // Existing best-effort UI calls remain compatible. Reconciliation must
    // distinguish a native refusal from confirmed absence.
    if (requireConfirmation) throw error;
  }
}

/** 设置页的「发一条测试通知」，用于确认系统开关与通道是否真的生效 */
export async function sendTestNotification(): Promise<boolean> {
  const granted = await ensurePermission();
  if (!granted) return false;
  await Notifications.scheduleNotificationAsync({
    content: { title: "TaskDock", body: "本地通知已可用", sound: false },
    trigger: null,
  });
  return true;
}
