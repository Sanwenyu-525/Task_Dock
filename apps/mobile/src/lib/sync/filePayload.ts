import { AppError } from "../errors";

export type RemoteFileDirection = "to_phone" | "to_desktop";
export type RemoteFileStatus = "pending" | "ready" | "failed";

export interface RemoteFile {
  id: string;
  direction: RemoteFileDirection;
  name: string;
  size: number;
  sha256: string;
  status: RemoteFileStatus;
  chunk_size: number;
  chunks: number;
  received_chunks: number;
  client_transfer_id?: string;
  received_sha256?: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  /** v51 桌面端：导入暂存架后的条目 ID；老桌面端不返回该字段（null）。 */
  shelf_item_id?: string | null;
  shelf_imported_at?: string | null;
  shelf_group_id?: string | null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseRemoteFile(value: unknown): RemoteFile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "文件记录不是对象");
  }
  const record = value as Record<string, unknown>;
  const direction = record.direction;
  const status = record.status;
  if (
    typeof record.id !== "string" ||
    !/^[a-f\d]{32}$/i.test(record.id) ||
    (direction !== "to_phone" && direction !== "to_desktop") ||
    (status !== "pending" && status !== "ready" && status !== "failed") ||
    typeof record.name !== "string" ||
    !record.name ||
    !isFiniteNumber(record.size) ||
    typeof record.sha256 !== "string" ||
    !isFiniteNumber(record.chunk_size) ||
    !isFiniteNumber(record.chunks) ||
    !isFiniteNumber(record.received_chunks) ||
    typeof record.created_at !== "string" ||
    typeof record.updated_at !== "string"
  ) {
    throw new AppError("validation", "文件记录字段不完整或类型错误");
  }
  return {
    id: record.id,
    direction,
    name: record.name,
    size: record.size,
    sha256: record.sha256,
    status,
    chunk_size: record.chunk_size,
    chunks: record.chunks,
    received_chunks: record.received_chunks,
    ...(typeof record.client_transfer_id === "string" && { client_transfer_id: record.client_transfer_id }),
    ...(typeof record.received_sha256 === "string" && { received_sha256: record.received_sha256 }),
    created_at: record.created_at,
    updated_at: record.updated_at,
    completed_at: typeof record.completed_at === "string" ? record.completed_at : null,
    // v51 字段的三种语义必须区分：
    // - 字段缺失：老桌面端，不能据此认为用户删除了暂存架条目；
    // - 显式 null：新桌面端明确表示当前没有有效 shelf 引用（删除/未导入）；
    // - 字符串：真实 ShelfItem.id。
    ...(Object.prototype.hasOwnProperty.call(record, "shelf_item_id")
      ? {
          shelf_item_id:
            typeof record.shelf_item_id === "string" ? record.shelf_item_id : null,
        }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(record, "shelf_imported_at")
      ? {
          shelf_imported_at:
            typeof record.shelf_imported_at === "string" ? record.shelf_imported_at : null,
        }
      : {}),
    ...(Object.prototype.hasOwnProperty.call(record, "shelf_group_id")
      ? {
          shelf_group_id:
            typeof record.shelf_group_id === "string" ? record.shelf_group_id : null,
        }
      : {}),
  };
}

export function parseFilePayload(value: unknown): RemoteFile {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "文件响应不是对象");
  }
  return parseRemoteFile((value as Record<string, unknown>).file);
}

export function parseListPayload(value: unknown, onRejected?: (count: number) => void): RemoteFile[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new AppError("validation", "文件列表响应不是对象");
  }
  const files = (value as Record<string, unknown>).files;
  if (!Array.isArray(files)) {
    throw new AppError("validation", "文件列表响应缺少 files");
  }
  const accepted: RemoteFile[] = [];
  let rejected = 0;
  for (const file of files) {
    try {
      accepted.push(parseRemoteFile(file));
    } catch (error) {
      // 历史异常记录不能阻断其他文件；单条响应仍由 parseFilePayload 严格校验。
      if (!(error instanceof AppError) || error.kind !== "validation") throw error;
      rejected += 1;
    }
  }
  onRejected?.(rejected);
  return accepted;
}
