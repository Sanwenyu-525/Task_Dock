// 文件互传任务只保存在本机；令牌与同步业务 outbox 不进入本表。
import * as Crypto from "expo-crypto";

import type { RemoteFile } from "../lib/sync/files";
import { getDatabase } from "./database";

export type FileTransferState = "queued" | "running" | "paused" | "failed" | "cancelled" | "completed";

export interface FileTransferTask {
  id: string;
  identity: string;
  kind: "upload" | "download";
  name: string;
  size: number;
  sourceUri: string | null;
  directoryUri: string | null;
  remoteId: string | null;
  remote: RemoteFile | null;
  localUri: string | null;
  state: FileTransferState;
  done: number;
  total: number;
  error: string | null;
  hidden: boolean;
  createdAt: number;
  updatedAt: number;
}

interface TaskRow {
  id: string; identity: string; kind: FileTransferTask["kind"]; name: string; size: number;
  source_uri: string | null; directory_uri: string | null; remote_id: string | null;
  remote_json: string | null; local_uri: string | null; state: FileTransferState;
  done: number; total: number; error: string | null; hidden: number;
  created_at: number; updated_at: number;
}

function fromRow(row: TaskRow): FileTransferTask {
  return {
    id: row.id, identity: row.identity, kind: row.kind, name: row.name, size: row.size,
    sourceUri: row.source_uri, directoryUri: row.directory_uri, remoteId: row.remote_id,
    remote: row.remote_json ? JSON.parse(row.remote_json) as RemoteFile : null,
    localUri: row.local_uri, state: row.state, done: row.done, total: row.total,
    error: row.error, hidden: row.hidden !== 0, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export async function listFileTransfers(identity?: string): Promise<FileTransferTask[]> {
  const rows = await getDatabase().getAllAsync<TaskRow>(
    `SELECT * FROM file_transfer_tasks${identity ? " WHERE identity = ?" : ""} ORDER BY created_at, rowid`,
    identity ? [identity] : [],
  );
  return rows.map(fromRow);
}

export async function getFileTransfer(id: string): Promise<FileTransferTask | null> {
  const row = await getDatabase().getFirstAsync<TaskRow>("SELECT * FROM file_transfer_tasks WHERE id = ?", [id]);
  return row ? fromRow(row) : null;
}

export async function createFileTransfer(input: {
  identity: string; kind: FileTransferTask["kind"]; name: string; size: number;
  sourceUri?: string; directoryUri?: string; remote?: RemoteFile; hidden?: boolean;
}): Promise<FileTransferTask> {
  if (input.kind === "download" && input.remote) {
    const previous = await getDatabase().getFirstAsync<TaskRow>(
      "SELECT * FROM file_transfer_tasks WHERE kind = 'download' AND identity = ? AND remote_id = ?",
      [input.identity, input.remote.id],
    );
    if (previous) return fromRow(previous);
  }
  const id = Crypto.randomUUID();
  const now = Date.now();
  await getDatabase().runAsync(
    `INSERT INTO file_transfer_tasks
      (id, identity, kind, name, size, source_uri, directory_uri, remote_id, remote_json,
       state, hidden, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
    [id, input.identity, input.kind, input.name, input.size, input.sourceUri ?? null,
      input.directoryUri ?? null, input.remote?.id ?? null, input.remote ? JSON.stringify(input.remote) : null,
      input.hidden ? "cancelled" : "queued", input.hidden ? 1 : 0, now, now],
  );
  if (input.kind === "download" && input.remote) {
    const row = await getDatabase().getFirstAsync<TaskRow>(
      "SELECT * FROM file_transfer_tasks WHERE kind = 'download' AND identity = ? AND remote_id = ?",
      [input.identity, input.remote.id],
    );
    return fromRow(row!);
  }
  return (await getFileTransfer(id))!;
}

export async function updateFileTransfer(id: string, patch: Partial<Pick<FileTransferTask,
  "state" | "remoteId" | "remote" | "localUri" | "done" | "total" | "error" | "hidden" | "directoryUri"
>>, expectedStates?: FileTransferState[]): Promise<boolean> {
  const columns = {
    state: "state", remoteId: "remote_id", remote: "remote_json", localUri: "local_uri",
    done: "done", total: "total", error: "error", hidden: "hidden", directoryUri: "directory_uri",
  } as const;
  const entries = Object.entries(patch).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return false;
  const values = entries.map(([key, value]) => key === "remote"
    ? value === null ? null : JSON.stringify(value)
    : key === "hidden" ? value ? 1 : 0 : value as string | number | null);
  const result = await getDatabase().runAsync(
    `UPDATE file_transfer_tasks SET ${entries.map(([key]) => `${columns[key as keyof typeof columns]} = ?`).join(", ")}, updated_at = ? WHERE id = ?${expectedStates ? ` AND state IN (${expectedStates.map(() => "?").join(",")})` : ""}`,
    [...values, Date.now(), id, ...(expectedStates ?? [])],
  );
  return result.changes > 0;
}

export async function claimFileTransfer(id: string): Promise<boolean> {
  const result = await getDatabase().runAsync(
    "UPDATE file_transfer_tasks SET state = 'running', error = NULL, updated_at = ? WHERE id = ? AND state = 'queued' AND hidden = 0",
    [Date.now(), id],
  );
  return result.changes > 0;
}

/** 只复位进程退出时的运行态；不自动发送旧任务。 */
export async function recoverInterruptedFileTransfers(): Promise<void> {
  await getDatabase().runAsync(
    "UPDATE file_transfer_tasks SET state = 'paused', error = ?, updated_at = ? WHERE state IN ('running', 'queued')",
    ["传输已中断，请点继续核对后恢复", Date.now()],
  );
}

export async function pauseQueuedFileTransfers(): Promise<void> {
  await getDatabase().runAsync(
    "UPDATE file_transfer_tasks SET state = 'paused', error = ?, updated_at = ? WHERE state = 'queued'",
    ["已离开前台，请点继续", Date.now()],
  );
}
