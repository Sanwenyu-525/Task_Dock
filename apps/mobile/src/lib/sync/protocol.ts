// 同步协议 v1：类型与纯函数（docs/MOBILE_STACK.md §3）。
//
// 这里的字段名保持协议线上格式（snake_case），不跟随应用内 camelCase：
// 协议是跨端契约，不能在客户端为了「好看」改名；否则桌面端收到的 patch 会整体失效。
// 本文件不发起任何网络请求，也不依赖 React Native / SQLite，可在任意环境单测。
import { AppError } from "../errors";

export type SyncEntity =
  | "task"
  | "capture"
  | "note"
  | "life_item"
  | "life_event"
  | "life_event_item"
  | "life_document_link"
  // 小说空间（只读，桌面端 v170）：仅出现在 pull 里，手机端不产生这三类 push。
  | "novel_project"
  | "novel_volume"
  | "novel_chapter"
  // 电脑端只读快照（设定速查 + 审校意见；桌面端打包，手机端只读不写）
  | "novel_companion"
  // 小说草稿待接收快照（手机 push → 桌面端收件箱；不直接写 novel_chapters）。
  | "novel_draft"
  // 小说接力位置：手机 push 特殊实体，不加入 pull 白名单，也不进入通用可写实体类型。
  | "novel_progress"
  // 小说摘录提交（手机 push → 电脑端收件登记）：op_id 即本机提交记录 id，base_rev 恒为 0。
  // 只 push：不加入 SYNC_ENTITIES（pull 解析会拒绝），也不进 ?entities= 查询列表。
  | "novel_mobile_intake"
  | "novel_annotation";

/** pull 返回的单条变更；deleted 为 true 时表示墓碑，fields 可能只有标识字段 */
export interface Change {
  entity: SyncEntity;
  id: string;
  /** 服务端单调递增版本号，push 时作为 base_rev 的回执基准 */
  rev: number;
  deleted: boolean;
  fields: Record<string, unknown>;
  updated_at: number;
}

export interface PullResult {
  /** 不透明游标；客户端原样保存，下一次 pull 原样回传 */
  cursor: string;
  changes: Change[];
  /** Positive capability advertisement; absent on incompatible desktop releases. */
  supportedEntities?: string[];
  /** Exact optional feature version. An older/unknown value does not authorize kind-bearing writes. */
  annotationKindVersion?: 2;
  /**
   * 跨端链路 ID（JSON 字段 `traceId`，桌面端生成）：移动端只解析、写日志关联并在
   * push 时原样回传，**绝不生成、不校验语义**（16-hex 形态由桌面端入队兜底）。
   * 桌面端未接线或旧协议响应中缺省。
   */
  traceId?: string;
}

/**
 * 三态补丁值：null 表示「清空」，缺失表示「不改」，其余表示「写入」。
 * 不允许 undefined 进入协议层——JSON.stringify 会直接丢掉它，等价于静默降级成「不改」。
 */
export type PatchValue = string | number | boolean | null | string[];
export type SyncPatch = Record<string, PatchValue>;

export interface Op {
  /** 客户端生成的幂等键；服务端重复收到同一 op_id 只 ack 不重复落库 */
  op_id: string;
  entity: SyncEntity;
  id: string;
  base_rev: number;
  patch: SyncPatch;
  /**
   * v1 扩展：删除操作没有字段补丁，单独标记。服务端按墓碑处理，不与 patch 同时使用。
   * 缺省 = 普通 upsert。
   */
  deleted?: boolean;
  /**
   * 自动字段级合并基线（可选）：本机实际改动过的字段及其修改前的服务端形态值
   * （camelCase 协议字段名，取值形态与 Change.fields 一致）。
   * 桌面端在 base_rev 不一致时据此判断两端是否改了不同字段：可合并则自动缩窄补丁
   * 落库并 ack；同字段两端改成不同值仍返回 revision_mismatch。
   * 旧桌面端忽略此字段并照常按旧逻辑返回冲突；不带此字段的旧手机端行为不变。
   */
  base_fields?: SyncPatch;
}

export type ConflictReason =
  | "revision_mismatch"
  | "deleted_on_server"
  | "record_missing"
  | "invalid_patch"
  | "permission_denied"
  // 桌面端来源不可写（作品不是有效小说或章节不属于该作品）；novel_mobile_intake 专属。
  | "source_missing"
  | "life_item_name_conflict"
  | "unknown";

export interface Conflict {
  op_id: string;
  reason: ConflictReason;
  server_record: Change | null;
}

export interface PushResult {
  ack: string[];
  conflicts: Conflict[];
  /** 桌面端对请求 `traceId` 的原样回传；无链路时缺省。 */
  traceId?: string;
}

const CONFLICT_REASONS: readonly ConflictReason[] = [
  "revision_mismatch",
  "deleted_on_server",
  "record_missing",
  "invalid_patch",
  "permission_denied",
  "source_missing",
  "life_item_name_conflict",
  "unknown",
];

const SYNC_ENTITIES: readonly SyncEntity[] = [
  "task",
  "capture",
  "note",
  "life_item",
  "life_event",
  "life_event_item",
  "life_document_link",
  "novel_project",
  "novel_volume",
  "novel_chapter",
  "novel_companion",
  "novel_draft",
  "novel_annotation",
];

function isSyncEntity(value: unknown): value is SyncEntity {
  return typeof value === "string" && (SYNC_ENTITIES as readonly string[]).includes(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/**
 * 把应用层补丁对象转成协议补丁。
 *
 * 三态处理是硬要求：键缺失 → 不写入结果；值为 null → 保留 null；有值 → 原样写入。
 * 显式 undefined 按「缺失」处理（与 updateTask 的语义一致），因为 JSON 无法表达 undefined。
 * 数值必须是有限数：NaN/Infinity 经 JSON.stringify 会变成 null，读者会误以为「清空」。
 */
export function buildPatchPayload(patch: object): SyncPatch {
  const payload: SyncPatch = {};

  for (const [key, value] of Object.entries(patch) as Array<[string, unknown]>) {
    if (value === undefined) continue;

    if (value === null || typeof value === "string" || typeof value === "boolean") {
      payload[key] = value;
      continue;
    }

    if (typeof value === "number") {
      if (!Number.isFinite(value)) {
        throw new AppError("validation", `补丁字段 ${key} 不是有限数值`);
      }
      payload[key] = value;
      continue;
    }

    if (isStringArray(value)) {
      // 复制一份，避免调用方后续修改数组影响已构造的 payload
      payload[key] = [...value];
      continue;
    }

    throw new AppError("validation", `补丁字段 ${key} 的类型不受同步协议支持`);
  }

  return payload;
}

/**
 * 根据本地 op 与服务端当前记录判定冲突类型。
 * 服务端已给出明确 reason 时以服务端为准；服务端只返回通用冲突时，这个函数负责归类。
 */
export function classifyConflict(op: Op, serverRecord: Change | null): ConflictReason {
  if (serverRecord === null) return "record_missing";
  if (serverRecord.deleted) return "deleted_on_server";
  if (serverRecord.rev !== op.base_rev) return "revision_mismatch";
  return "unknown";
}

function isConflictReason(value: unknown): value is ConflictReason {
  return typeof value === "string" && (CONFLICT_REASONS as readonly string[]).includes(value);
}

/** 协议字段校验：服务端返回结构不符合 v1 时按 validation 错误处理，不猜测缺省值 */
function parseChange(value: unknown): Change {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "同步变更记录不是对象");
  }
  const record = value as Record<string, unknown>;

  if (
    !isSyncEntity(record.entity) ||
    typeof record.id !== "string" ||
    !isFiniteNumber(record.rev) ||
    typeof record.deleted !== "boolean" ||
    typeof record.fields !== "object" ||
    record.fields === null ||
    Array.isArray(record.fields) ||
    !isFiniteNumber(record.updated_at)
  ) {
    throw new AppError("validation", "同步变更记录字段不完整或类型错误");
  }

  return {
    entity: record.entity,
    id: record.id,
    rev: record.rev,
    deleted: record.deleted,
    fields: record.fields as Record<string, unknown>,
    updated_at: record.updated_at,
  };
}

export function parsePullResult(value: unknown): PullResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "pull 响应不是对象");
  }
  const record = value as Record<string, unknown>;

  if (typeof record.cursor !== "string" || !Array.isArray(record.changes)) {
    throw new AppError("validation", "pull 响应缺少 cursor 或 changes");
  }

  return {
    cursor: record.cursor,
    changes: record.changes.map(parseChange),
    ...(isStringArray(record.supportedEntities) ? { supportedEntities: record.supportedEntities } : {}),
    ...(record.annotationKindVersion === 2 ? { annotationKindVersion: 2 as const } : {}),
    traceId: parseTraceId(record.traceId),
  };
}

/**
 * 可选 traceId 透传：只接受非空字符串，非字符串/缺失一律 undefined。
 * 移动端不校验语义、不参与任何鉴权判断（与桌面端 mobile_sync 契约一致）。
 */
function parseTraceId(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function parseConflict(value: unknown, opsById: Map<string, Op>): Conflict {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "冲突记录不是对象");
  }
  const record = value as Record<string, unknown>;

  if (typeof record.op_id !== "string") {
    throw new AppError("validation", "冲突记录缺少 op_id");
  }

  const op = opsById.get(record.op_id);
  const rawRecord = record.server_record;
  const recordEntity = rawRecord && typeof rawRecord === "object"
    ? (rawRecord as { entity?: unknown }).entity : undefined;
  // A conflict snapshot must belong to the entity actually sent. Otherwise
  // do not let a foreign intake record become a normal null-record conflict
  // (or let another entity's record enter the resolution UI).
  if (op && typeof recordEntity === "string" && recordEntity !== op.entity) {
    throw new AppError("validation", "电脑同步回执记录类型与待发送操作不一致，本机待发记录已保留",
      undefined, "sync_receipt_mismatch");
  }
  // novel_mobile_intake itself has no pullable local server record. Keep the
  // legacy compatibility, but only for the actual intake operation.
  const intakeRecord = op?.entity === "novel_mobile_intake" && recordEntity === "novel_mobile_intake";
  const serverRecord =
    rawRecord === undefined || rawRecord === null || intakeRecord
      ? null
      : parseChange(rawRecord);


  const reason =
    (isConflictReason(record.reason) ? record.reason : null) ??
    (op ? classifyConflict(op, serverRecord) : "unknown");

  return { op_id: record.op_id, reason, server_record: serverRecord };
}

export function parsePushResult(value: unknown, ops: readonly Op[]): PushResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "push 响应不是对象");
  }
  const record = value as Record<string, unknown>;

  if (!Array.isArray(record.ack) || !Array.isArray(record.conflicts)) {
    throw new AppError("validation", "push 响应缺少 ack 或 conflicts");
  }
  if (record.ack.some((item) => typeof item !== "string")) {
    throw new AppError("validation", "push 响应的 ack 必须是字符串数组");
  }

  const opsById = new Map(ops.map((op) => [op.op_id, op]));
  return {
    ack: record.ack as string[],
    conflicts: record.conflicts.map((conflict) => parseConflict(conflict, opsById)),
    traceId: parseTraceId(record.traceId),
  };
}

/** A frozen batch cannot have ambiguous operation identity. Validate before sending. */
export function assertUniquePushOperationIds(ops: readonly Op[]): void {
  const ids = new Set<string>();
  for (const op of ops) {
    if (!op.op_id.trim() || ids.has(op.op_id)) {
      throw new AppError("validation", "待发送操作身份无法核对，本机队列已保留", undefined, "sync_operation_identity");
    }
    ids.add(op.op_id);
  }
}

/**
 * A successful HTTP payload is not proof of a complete, unambiguous batch
 * settlement. The desktop transaction returns one ACK OR conflict per
 * submitted op, in arbitrary order. Do not settle ANY local row or count a
 * send if a response omits, repeats, overlaps, or invents operation ids.
 * Keep parsing separate so legacy diagnostic/trace decoding remains stable.
 */
export function assertExactPushReceipt(result: PushResult, ops: readonly Op[]): void {
  assertUniquePushOperationIds(ops);
  const remaining = new Set(ops.map(op => op.op_id));
  const invalid = () => new AppError("validation", "电脑同步回执无法精确核对，本机待发记录已保留", undefined, "sync_receipt_mismatch");
  for (const id of result.ack) if (!remaining.delete(id)) throw invalid();
  for (const item of result.conflicts) if (!remaining.delete(item.op_id)) throw invalid();
  if (remaining.size) throw invalid();
}
