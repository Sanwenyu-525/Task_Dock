// 冲突的「按字段合并」：在冲突页按字段选择本机值或桌面端值，合成一条新记录写回本机，
// 对齐到桌面端版本后重新入队（下一次同步携带合并结果；期间桌面端再改会再次冲突）。
//
// 边界：
// - 只支持任务 / 笔记 / 收集箱三种基础记录（生活实体字段结构不同，保留原有整条选择/同名关联）；
// - 仅当两端记录都未删除、且桌面端快照与冲突目标一致时可合并；
// - 合并字段是白名单子集：任务不含 createdAt/updatedAt，笔记不含 createdAt，
//   收集箱不含 clientId/createdAt；未列入的列保持本机值；
// - 不自动判定冲突：是否合并、每个字段取哪端都由用户逐项选择。
import type { SQLiteDatabase } from "expo-sqlite";

import type { Change } from "../lib/sync/protocol";
import { getDatabase } from "./database";
import {
  requeueCurrentVersion,
  takeConflictInTx,
  type SyncConflictRow,
} from "./sync";

export type ConflictMergeEntity = "task" | "note" | "capture";
export type ConflictMergeChoice = "local" | "server";
export type ConflictMergeValue = string | number | boolean | null | string[];

export interface ConflictMergeField {
  key: string;
  label: string;
  localText: string;
  serverText: string;
  /** 两端值是否不同；相同字段无需选择，界面只列不同项。 */
  differs: boolean;
}

export interface ConflictMergePreview {
  entity: ConflictMergeEntity | null;
  mergeable: boolean;
  /** 不可合并的原因（面向用户）；可合并为 null。 */
  reason: string | null;
  fields: ConflictMergeField[];
}

type SqlValue = string | number | null;

interface FieldModel {
  key: string;
  label: string;
  local: ConflictMergeValue;
  server: ConflictMergeValue;
  localText: string;
  serverText: string;
  toDb: (value: ConflictMergeValue) => SqlValue;
}

function asBasicEntity(value: string): ConflictMergeEntity | null {
  return value === "task" || value === "note" || value === "capture" ? value : null;
}

function asString(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : null;
}

function parseTags(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((tag): tag is string => typeof tag === "string") : [];
  } catch {
    return [];
  }
}

function parseServerChange(raw: string | null): Change | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Change;
    const okEntity =
      value.entity === "task" || value.entity === "note" || value.entity === "capture";
    return okEntity && typeof value.id === "string" && typeof value.rev === "number"
      ? value
      : null;
  } catch {
    return null;
  }
}

function collapse(text: string, max = 60): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "（空）";
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function formatTime(ms: number | null, empty = "未设置"): string {
  if (ms == null) return empty;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "无效时间";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function statusText(status: string): string {
  return status === "completed" ? "已完成" : "待办";
}

function advanceText(minutes: number | null): string {
  return minutes == null ? "不提醒" : `${minutes} 分钟`;
}

const CAPTURE_KIND_LABEL: Record<string, string> = {
  task: "任务",
  idea: "想法",
  text: "文本",
  todo: "待办",
  link: "链接",
};

function captureKindText(kind: string): string {
  return CAPTURE_KIND_LABEL[kind] ?? kind;
}

function tagsText(tags: string[]): string {
  return tags.length > 0 ? collapse(tags.join("、"), 60) : "无";
}

function sameValue(left: ConflictMergeValue, right: ConflictMergeValue): boolean {
  if (Array.isArray(left) || Array.isArray(right)) {
    return JSON.stringify(left) === JSON.stringify(right);
  }
  return left === right;
}

function identity(value: ConflictMergeValue): SqlValue {
  return value === null || typeof value === "string" || typeof value === "number" ? value : null;
}

function boolToDb(value: ConflictMergeValue): SqlValue {
  return value === true ? 1 : 0;
}

function makeField(
  key: string,
  label: string,
  local: ConflictMergeValue,
  server: ConflictMergeValue,
  localText: string,
  serverText: string,
  toDb: (value: ConflictMergeValue) => SqlValue = identity,
): FieldModel {
  return { key, label, local, server, localText, serverText, toDb };
}

interface TaskRow {
  title: string;
  description: string;
  status: string;
  priority: number;
  category: string | null;
  tags: string | null;
  due_at: number | null;
  remind_at: number | null;
  advance_minutes: number | null;
  recurrence_rule: string | null;
  completed_at: number | null;
  deleted_at: number | null;
}

interface NoteRow {
  title: string;
  body: string;
  pinned: number;
  favorited: number;
  deleted_at: number | null;
}

interface CaptureRow {
  content: string;
  kind: string;
  deleted_at: number | null;
}

function taskModels(row: TaskRow, change: Change): FieldModel[] {
  const fields = change.fields;
  const rawTags = fields.tags;
  const serverTags = Array.isArray(rawTags)
    ? rawTags.filter((tag): tag is string => typeof tag === "string")
    : [];
  const localTags = parseTags(row.tags);
  const server = {
    title: asString(fields.title),
    description: asString(fields.description),
    status: fields.status === "completed" ? "completed" : "pending",
    priority: Math.min(Math.max(asNumber(fields.priority, 0), 0), 3),
    category: asNullableString(fields.category),
    dueAt: asNullableNumber(fields.dueAt),
    remindAt: asNullableNumber(fields.remindAt),
    advanceMinutes: asNullableNumber(fields.advanceMinutes),
    recurrenceRule: asNullableString(fields.recurrenceRule),
    completedAt: asNullableNumber(fields.completedAt),
  };
  return [
    makeField("title", "标题", row.title, server.title, collapse(row.title), collapse(server.title)),
    makeField(
      "description",
      "描述",
      row.description,
      server.description,
      collapse(row.description),
      collapse(server.description),
    ),
    makeField(
      "status",
      "状态",
      row.status,
      server.status,
      statusText(row.status),
      statusText(server.status),
    ),
    makeField(
      "priority",
      "优先级",
      row.priority,
      server.priority,
      `P${row.priority}`,
      `P${server.priority}`,
    ),
    makeField(
      "category",
      "分类",
      row.category,
      server.category,
      row.category ? collapse(row.category) : "未分类",
      server.category ? collapse(server.category) : "未分类",
    ),
    makeField("tags", "标签", localTags, serverTags, tagsText(localTags), tagsText(serverTags), (value) =>
      JSON.stringify(Array.isArray(value) ? value : []),
    ),
    makeField(
      "dueAt",
      "截止时间",
      row.due_at,
      server.dueAt,
      formatTime(row.due_at),
      formatTime(server.dueAt),
    ),
    makeField(
      "remindAt",
      "提醒时间",
      row.remind_at,
      server.remindAt,
      formatTime(row.remind_at),
      formatTime(server.remindAt),
    ),
    makeField(
      "advanceMinutes",
      "提前提醒",
      row.advance_minutes,
      server.advanceMinutes,
      advanceText(row.advance_minutes),
      advanceText(server.advanceMinutes),
    ),
    makeField(
      "recurrenceRule",
      "重复规则",
      row.recurrence_rule,
      server.recurrenceRule,
      row.recurrence_rule ? collapse(row.recurrence_rule, 50) : "不重复",
      server.recurrenceRule ? collapse(server.recurrenceRule, 50) : "不重复",
    ),
    makeField(
      "completedAt",
      "完成时间",
      row.completed_at,
      server.completedAt,
      formatTime(row.completed_at, "未完成"),
      formatTime(server.completedAt, "未完成"),
    ),
  ];
}

function noteModels(row: NoteRow, change: Change): FieldModel[] {
  const fields = change.fields;
  const server = {
    title: asString(fields.title),
    body: asString(fields.body),
    pinned: fields.pinned === true,
    favorited: fields.favorited === true,
  };
  return [
    makeField("title", "标题", row.title, server.title, collapse(row.title), collapse(server.title)),
    makeField("body", "正文", row.body, server.body, collapse(row.body), collapse(server.body)),
    makeField(
      "pinned",
      "置顶",
      row.pinned === 1,
      server.pinned,
      row.pinned === 1 ? "是" : "否",
      server.pinned ? "是" : "否",
      boolToDb,
    ),
    makeField(
      "favorited",
      "收藏",
      row.favorited === 1,
      server.favorited,
      row.favorited === 1 ? "是" : "否",
      server.favorited ? "是" : "否",
      boolToDb,
    ),
  ];
}

function captureModels(row: CaptureRow, change: Change): FieldModel[] {
  const fields = change.fields;
  const server = {
    content: asString(fields.content),
    kind: asString(fields.kind, "text") || "text",
  };
  return [
    makeField(
      "content",
      "内容",
      row.content,
      server.content,
      collapse(row.content),
      collapse(server.content),
    ),
    makeField(
      "kind",
      "类型",
      row.kind,
      server.kind,
      captureKindText(row.kind),
      captureKindText(server.kind),
    ),
  ];
}

async function loadModels(
  db: SQLiteDatabase,
  entity: ConflictMergeEntity,
  id: string,
  change: Change,
): Promise<FieldModel[] | null> {
  if (entity === "task") {
    const row = await db.getFirstAsync<TaskRow>("SELECT * FROM tasks WHERE id = ?", [id]);
    return row && row.deleted_at == null ? taskModels(row, change) : null;
  }
  if (entity === "note") {
    const row = await db.getFirstAsync<NoteRow>("SELECT * FROM notes WHERE id = ?", [id]);
    return row && row.deleted_at == null ? noteModels(row, change) : null;
  }
  const row = await db.getFirstAsync<CaptureRow>("SELECT * FROM captures WHERE id = ?", [id]);
  return row && row.deleted_at == null ? captureModels(row, change) : null;
}

/**
 * 读取某条普通冲突的「按字段合并」预览：只列该实体白名单内的字段，并标注两端是否不同。
 * 不可合并（生活实体、缺少桌面端快照、任一端已删除、快照与目标不匹配）时返回原因。
 */
export async function readConflictMergePreview(
  conflict: SyncConflictRow,
): Promise<ConflictMergePreview> {
  const entity = asBasicEntity(conflict.entity);
  if (!entity) {
    return { entity: null, mergeable: false, reason: "该记录类型暂不支持按字段合并", fields: [] };
  }
  const change = parseServerChange(conflict.server_json);
  if (!change) {
    return { entity, mergeable: false, reason: "缺少桌面端版本快照，请重新同步", fields: [] };
  }
  if (change.deleted) {
    return { entity, mergeable: false, reason: "桌面端已删除该记录", fields: [] };
  }
  if (change.entity !== entity || change.id !== conflict.target_id) {
    return { entity, mergeable: false, reason: "冲突快照与记录不匹配，请重新同步", fields: [] };
  }
  const models = await loadModels(getDatabase(), entity, conflict.target_id, change);
  if (!models) {
    return { entity, mergeable: false, reason: "本机记录不存在或已删除", fields: [] };
  }
  return {
    entity,
    mergeable: true,
    reason: null,
    fields: models.map((model) => ({
      key: model.key,
      label: model.label,
      localText: model.localText,
      serverText: model.serverText,
      differs: !sameValue(model.local, model.server),
    })),
  };
}

/**
 * 按字段合并冲突：未给出选择（或非 "server"）的字段沿用本机值；选择 "server" 的字段取桌面端值。
 * 写回本机新记录并把 server_rev 对齐到桌面端版本，清掉冲突守卫后按该版本重新入队一次 update。
 * 期间桌面端若又改过，下一次同步会再次给出冲突而不是覆盖。
 */
export async function resolveConflictWithMerge(
  conflict: SyncConflictRow,
  choices: Record<string, ConflictMergeChoice>,
): Promise<void> {
  const entity = asBasicEntity(conflict.entity);
  if (!entity) throw new Error("该记录类型暂不支持按字段合并");
  const db = getDatabase();
  await db.withTransactionAsync(async () => {
    const change = await takeConflictInTx(db, conflict);
    if (!change) throw new Error("缺少桌面端版本，请重新同步");
    if (change.deleted) throw new Error("桌面端已删除该记录，无法按字段合并");
    if (change.entity !== entity || change.id !== conflict.target_id) {
      throw new Error("冲突记录与桌面端版本不匹配，请重新同步");
    }
    const models = await loadModels(db, entity, conflict.target_id, change);
    if (!models) throw new Error("本机记录不存在或已删除，无法按字段合并");

    const merged: Record<string, SqlValue> = {};
    for (const model of models) {
      merged[model.key] = model.toDb(choices[model.key] === "server" ? model.server : model.local);
    }
    const now = Date.now();
    if (entity === "task") {
      await db.runAsync(
        `UPDATE tasks SET title = ?, description = ?, status = ?, priority = ?, category = ?, tags = ?,
                          due_at = ?, remind_at = ?, advance_minutes = ?, recurrence_rule = ?,
                          completed_at = ?, updated_at = ?, rev = rev + 1, server_rev = ?
          WHERE id = ?`,
        [
          merged.title,
          merged.description,
          merged.status,
          merged.priority,
          merged.category,
          merged.tags,
          merged.dueAt,
          merged.remindAt,
          merged.advanceMinutes,
          merged.recurrenceRule,
          merged.completedAt,
          now,
          change.rev,
          change.id,
        ],
      );
    } else if (entity === "note") {
      await db.runAsync(
        `UPDATE notes SET title = ?, body = ?, pinned = ?, favorited = ?,
                         updated_at = ?, rev = rev + 1, server_rev = ?
          WHERE id = ?`,
        [
          merged.title,
          merged.body,
          merged.pinned,
          merged.favorited,
          now,
          change.rev,
          change.id,
        ],
      );
    } else {
      await db.runAsync(
        `UPDATE captures SET content = ?, kind = ?, rev = rev + 1, server_rev = ?
          WHERE id = ?`,
        [merged.content, merged.kind, change.rev, change.id],
      );
    }
    await requeueCurrentVersion(db, entity, conflict.target_id, change.rev, now, "update");
  });
}