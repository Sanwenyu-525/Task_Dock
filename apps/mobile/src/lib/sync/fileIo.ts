// 文件互传的原生 I/O：系统文件选择、SAF 目录授权、分块读写与打开文件。
//
// 只使用 `expo-file-system` 58 已提供的 API：
// - `File.pickFileAsync({ multipleFiles: true })` 走 Android ACTION_OPEN_DOCUMENT；
// - `Directory.pickDirectoryAsync()` 走 ACTION_OPEN_DOCUMENT_TREE，并持久化 URI 授权；
// - `File.open(mode)` 返回 FileHandle，按 192KB 顺序读写，避免把整文件读进内存；
// - `File.preview()` 交给系统查看器打开，不依赖 expo-sharing。
//
// 注意：SAF content:// URI 不支持 ReadWrite 模式，下载只使用 WriteOnly。

import { Directory, File as FsFile, FileMode } from "expo-file-system";

import { AppError, describeError } from "../errors";

import { FILE_CANCELLED_MESSAGE, type FileClient, type RemoteFile } from "./files";

import { Sha256 } from "./sha256";

type Handle = ReturnType<FsFile["open"]>;

const MIME_BY_EXTENSION: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  zip: "application/zip",
  apk: "application/vnd.android.package-archive",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function mimeForName(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot < 0 || dot === name.length - 1) return "application/octet-stream";
  return MIME_BY_EXTENSION[name.slice(dot + 1).toLowerCase()] ?? "application/octet-stream";
}

/** MIME → 扩展名，只用于「选择器没给显示名」时的回退命名。 */
const EXTENSION_BY_MIME: Record<string, string> = {
  "text/plain": ".txt",
  "text/markdown": ".md",
  "text/csv": ".csv",
  "application/pdf": ".pdf",
  "application/json": ".json",
  "application/zip": ".zip",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "video/mp4": ".mp4",
  "audio/mpeg": ".mp3",
};

/**
 * 上传时使用的文件名。
 *
 * vivo 文件管理器把 `content://` URI 的末段返回成 `document:<数字>`（不是显示名），
 * expo-file-system 的 `File.name` 只做 `Paths.basename(uri)`，因此这里识别这种
 * 非显示名并回退为「手机文件-时间戳.扩展名」；AOSP 选择器返回的路径式 URI 不受影响。
 */
export function isOpaqueFileName(raw: string | null | undefined): boolean {
  const value = (raw ?? "").trim();
  if (!value) return true;
  // `document:1000069262` / `image:1000069917`（vivo 相册与文件管理器）与 `%3A` 编码形态都不是显示名
  return /^(document|image|video|audio|file)(%3A|:)?\d+$/i.test(value) || /^\d+$/i.test(value);
}

export function uploadDisplayName(file: FsFile): string {
  const raw = (file.name ?? "").trim();
  if (!isOpaqueFileName(raw)) return raw;
  const extension = EXTENSION_BY_MIME[file.type] ?? "";
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp =
    `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
    `-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `手机文件-${stamp}${extension}`;
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/** SAF URI 末段作为展示名；解码失败时退回原 URI。 */
export function directoryLabel(uri: string): string {
  const trimmed = uri.replace(/\/+$/, "");
  const segment = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  try {
    return decodeURIComponent(segment) || trimmed;
  } catch {
    return segment || trimmed;
  }
}

export async function pickLocalFiles(): Promise<FsFile[]> {
  const result = await FsFile.pickFileAsync({ multipleFiles: true });
  return result.canceled ? [] : result.result;
}

/** 让用户选择接收目录；返回可持久使用的 SAF URI。 */
export async function pickSaveDirectory(): Promise<string> {
  const directory = await Directory.pickDirectoryAsync();
  return directory.uri;
}

/** FileHandle.readBytes 可能一次读不满；循环补齐，EOF 时提前返回。 */
async function readExactly(handle: Handle, length: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let total = 0;
  while (total < length) {
    const part = await handle.readBytes(length - total);
    if (part.length === 0) break;
    parts.push(part);
    total += part.length;
  }
  if (parts.length === 0) return new Uint8Array(0);
  if (parts.length === 1) return parts[0];
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

/** 取消意图由调用方持有：client.cancel() 只能中止在途请求，分块之间必须再查一次。 */
function throwIfCancelled(isCancelled?: () => boolean): void {
  if (isCancelled?.()) {
    throw new AppError("network", FILE_CANCELLED_MESSAGE);
  }
}

/**
 * 手机 → 电脑：按服务端返回的 chunk_size 顺序读取并上传。
 * 持久化任务用同一个键查询创建结果，核对已提交的前缀后继续。
 * 旧调用方保留原有的分块失败清理行为。
 *
 * `nameOverride` 用于采集资产：本地存储名是随机化的（防重名/防路径问题），
 * 但用户看到并发送到电脑的应是原文件名。
 */
export async function uploadLocalFile(
  client: FileClient,
  file: FsFile,
  onProgress: (done: number, total: number) => void | Promise<void>,
  isCancelled?: () => boolean,
  nameOverride?: string,
  onCreated?: (remote: RemoteFile) => void | Promise<void>,
  task?: { clientTransferId: string; size: number },
): Promise<RemoteFile> {
  const size = task?.size ?? file.size;
  if (!Number.isSafeInteger(size) || size <= 0) {
    throw new AppError("validation", "无法读取文件大小，请重新选择");
  }

  const remoteName = nameOverride?.trim() || uploadDisplayName(file);
  const created = await client.create(remoteName, size, task?.clientTransferId);
  await onCreated?.(created);
  if (created.status === "ready") return created;
  const received = created.received_chunks;
  if (created.status !== "pending" || !Number.isSafeInteger(received) || received < 0 ||
      received > created.chunks || !validChunkLayout(created)) {
    throw new AppError("validation", "桌面端上传记录状态或分块参数无效");
  }
  let handle: Handle | null = null;
  let completeStarted = false;
  try {
    throwIfCancelled(isCancelled);
    if (received < created.chunks) {
      if (file.size !== size) throw new AppError("validation", "源文件已变化或无法读取，请重新选择");
      handle = file.open(FileMode.ReadOnly);
    }
    const prefix = received > 0 && handle ? new Sha256() : null;
    for (let index = 0; handle && index < created.chunks; index += 1) {
      throwIfCancelled(isCancelled);
      const expected = Math.min(created.chunk_size, size - index * created.chunk_size);
      const bytes = await readExactly(handle, expected);
      if (bytes.length !== expected) {
        throw new AppError("validation", "读取文件内容不完整，请重试");
      }
      if (prefix && index < received) {
        prefix.update(bytes);
        if (index + 1 === received && prefix.hex() !== created.received_sha256) {
          throw new AppError("validation", "源文件与已上传内容不一致，请重新选择文件");
        }
        continue;
      }
      throwIfCancelled(isCancelled);
      await client.uploadChunk(created.id, index, bytes);
      throwIfCancelled(isCancelled);
      await onProgress(index + 1, created.chunks);
    }
    throwIfCancelled(isCancelled);
    completeStarted = true;
    return await client.complete(created.id);
  } catch (error) {
    // complete 的响应可能丢失。列表只能确认成功，失败时仍可用原任务键重试。
    let completed: RemoteFile | null = null;
    if (completeStarted && !isCancelled?.()) {
      try {
        completed =
          (await client.list()).find(
            (file) => file.id === created.id && file.status === "ready",
          ) ?? null;
      } catch {
        completed = null;
      }
    }
    if (completed) return completed;
    if (completeStarted) {
      // unknown：没有证据表明远端是 pending/ready/failed，不执行删除。
      throw error;
    }
    if (!task) await client.remove(created.id).catch(() => undefined);
    throw error;
  } finally {
    handle?.close();
  }
}

function validChunkLayout(file: RemoteFile): boolean {
  return Number.isSafeInteger(file.size) && file.size > 0 &&
    Number.isSafeInteger(file.chunk_size) && file.chunk_size > 0 &&
    file.chunks === Math.ceil(file.size / file.chunk_size);
}

function downloadDigest(file: RemoteFile): string {
  if (typeof file.sha256 !== "string" || file.sha256.length !== 64 || /[^0-9a-f]/i.test(file.sha256)) {
    throw new AppError("validation", "桌面端缺少有效的 SHA-256 摘要，请升级桌面端或重新提供文件");
  }
  if (file.direction !== "to_phone" || file.status !== "ready" || !validChunkLayout(file)) {
    throw new AppError("validation", "桌面端下载清单状态或分块参数无效");
  }
  return file.sha256.toLowerCase();
}

/** 只接受当前任务已登记的 SAF 目标；读取/权限错误上抛，保留文件等待处理。 */
export async function reconcileDownloadTarget(uri: string, file: RemoteFile): Promise<"complete" | "removed" | "missing"> {
  const expected = downloadDigest(file);
  const target = new FsFile(uri);
  if (!target.exists) return "missing";
  if (target.size === file.size && (await target.digest("SHA-256")) === expected) return "complete";
  target.delete();
  return "removed";
}

/**
 * 电脑 → 手机：写入用户选择的 SAF 目录，成功后返回本地 URI。
 * 中途失败会删除半成品，避免用户看到一个大小不对的文件。
 *
 * 完整性复核（fail-closed）：桌面端在提供文件时就落库了明文 SHA-256（`mobile_files.sha256`），
 * 下载时对解密后的分块字节流式计算同一摘要（`Sha256` 按块增量更新，不缓存整个文件），
 * 全部写完后与清单比对；不一致视为传输层被篡改/损坏，删除本地半成品并明确报错，
 * 绝不把校验失败的文件留在用户目录里。
 */
export async function downloadRemoteFile(
  client: FileClient,
  file: RemoteFile,
  directoryUri: string,
  onProgress: (done: number, total: number) => void | Promise<void>,
  isCancelled?: () => boolean,
  onTargetCreated?: (uri: string) => void | Promise<void>,
): Promise<string> {
  const expectedSha256 = downloadDigest(file);
  const directory = new Directory(directoryUri);
  const target = directory.createFile(file.name, mimeForName(file.name));
  let handle: Handle | null = null;
  const digest = new Sha256();
  let received = 0;
  try {
    await onTargetCreated?.(target.uri);
    handle = target.open(FileMode.WriteOnly);
    for (let index = 0; index < file.chunks; index += 1) {
      throwIfCancelled(isCancelled);
      const bytes = await client.downloadChunk(file.id, index);
      throwIfCancelled(isCancelled);
      received += bytes.byteLength;
      if (received > file.size) throw new AppError("validation", "下载字节数超过桌面端清单");
      digest.update(bytes);
      await handle.writeBytes(bytes);
      await onProgress(index + 1, file.chunks);
      throwIfCancelled(isCancelled);
    }
    if (received !== file.size) throw new AppError("validation", "下载字节数与桌面端清单不一致");
    if (digest.hex() !== expectedSha256) {
      throw new AppError(
        "validation",
        "下载文件的 SHA-256 与桌面端清单不一致，请重新下载",
      );
    }
    handle.close();
    return target.uri;
  } catch (error) {
    // SAF 先关句柄再删。清理失败时保留目标 URI 和错误，供已登记的任务恢复。
    try {
      handle?.close();
    } catch {
      // 通道可能已关闭，仍须尝试删除。
    }
    try {
      target.delete();
    } catch (cleanupError) {
      throw new AppError("storage", `${describeError(error)}。未能清理接收文件，请检查接收目录授权`, cleanupError);
    }
    throw error;
  }
}

export async function previewLocalFile(uri: string): Promise<void> {
  const file = new FsFile(uri);
  if (!file.exists) {
    throw new AppError("validation", "接收文件已移动或不可访问，可重新选择目录下载", undefined, "local_file_unavailable");
  }
  await file.preview();
}
