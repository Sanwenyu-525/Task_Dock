// 自动字段级合并的「改动前基线」：仅基础实体（task / note）的本机编辑入队时记录
// 本次实际改动字段的旧值（协议字段名 + 与桌面端 Change.fields 一致的取值形态），
// 随 outbox payload 存为 `base_fields`；buildPendingOps 合并后随 push op 携带。
//
// 为什么只记改动字段而不是整行快照：笔记正文上限 20 万字符，整行快照会让每次
// 入队与 push 载荷翻倍；只记改动字段能保持 outbox 与请求体紧凑。超出字节预算时
// 放弃携带基线（退回手动冲突处理），绝不发不完整的基线冒险自动合并。
import type { Task } from "../domain/types";
import { buildPatchPayload, type SyncPatch } from "../lib/sync/protocol";

import { clampPriority, type TaskDbRow } from "./taskRows";

/** 单条 outbox 的 base_fields 序列化字节上限（UTF-8）；超出则不携带，退回手动合并 */
export const OUTBOX_BASE_FIELDS_MAX_BYTES = 32 * 1024;

/** 不依赖 TextEncoder 的 UTF-8 字节数（Hermes / Node 行为一致） */
export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      // 代理对：一个补充平面字符 4 字节
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export interface TaskBaseInput {
  title: string;
  description: string;
  status: string;
  priority: number;
  category: string | null;
  tags: string[];
  dueAt: number | null;
  remindAt: number | null;
  advanceMinutes: number | null;
  recurrenceRule: string | null;
  completedAt: number | null;
}

/**
 * 任务可变字段的协议形态基线快照。
 * 归一化规则与桌面端 `load_task_change` 对齐：空分类 / advanceMinutes=0 落为 null，
 * priority 夹到 0..3，status 归一为 pending/completed——否则「服务端未改」会被误判。
 */
export function taskBaseSnapshot(input: TaskBaseInput): SyncPatch {
  return {
    title: input.title,
    description: input.description,
    status: input.status === "completed" ? "completed" : "pending",
    priority: clampPriority(input.priority),
    category: input.category == null || input.category.trim() === "" ? null : input.category,
    tags: [...input.tags],
    dueAt: input.dueAt,
    remindAt: input.remindAt,
    advanceMinutes:
      input.advanceMinutes == null || input.advanceMinutes === 0 ? null : input.advanceMinutes,
    recurrenceRule:
      input.recurrenceRule == null || input.recurrenceRule.trim() === ""
        ? null
        : input.recurrenceRule,
    completedAt: input.completedAt,
  };
}

export function taskBaseSnapshotFromRow(row: TaskDbRow, tags: string[]): SyncPatch {
  return taskBaseSnapshot({
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    category: row.category,
    tags,
    dueAt: row.due_at,
    remindAt: row.remind_at,
    advanceMinutes: row.advance_minutes,
    recurrenceRule: row.recurrence_rule,
    completedAt: row.completed_at,
  });
}

export function taskBaseSnapshotFromTask(task: Task): SyncPatch {
  return taskBaseSnapshot({
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    category: task.category,
    tags: task.tags,
    dueAt: task.dueAt,
    remindAt: task.remindAt,
    advanceMinutes: task.advanceMinutes,
    recurrenceRule: task.recurrenceRule,
    completedAt: task.completedAt,
  });
}

export interface NoteBaseInput {
  title: string;
  body: string;
  pinned: boolean;
  favorited: boolean;
}

export function noteBaseSnapshot(input: NoteBaseInput): SyncPatch {
  return {
    title: input.title,
    body: input.body,
    pinned: input.pinned,
    favorited: input.favorited,
  };
}

/** 从快照中只取本次改动的键；键不存在时跳过（如任务快照取 status/completedAt） */
export function pickBaseFields(snapshot: SyncPatch, keys: readonly string[]): SyncPatch {
  const picked: SyncPatch = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(snapshot, key)) {
      picked[key] = snapshot[key];
    }
  }
  return picked;
}

/**
 * 生成可并入 outbox payload 的 `{ base_fields }` 片段；空表或超预算返回 `{}`。
 * 不完整/超限的基线一律不发送：桌面端只在收到完整基线时尝试自动合并，否则走原冲突流程。
 */
export function attachBaseFields(baseFields: SyncPatch): { base_fields?: SyncPatch } {
  if (Object.keys(baseFields).length === 0) return {};
  try {
    const validated = buildPatchPayload(baseFields);
    if (utf8ByteLength(JSON.stringify(validated)) > OUTBOX_BASE_FIELDS_MAX_BYTES) return {};
    return { base_fields: validated };
  } catch {
    return {};
  }
}