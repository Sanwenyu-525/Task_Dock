//! 文件任务字节进度：把后端 `bytesDone/bytesTotal` 派生为百分比、平均速度与剩余时间。
//! 只读快照，不发命令；后端未提供字节总量时返回 null，UI 保持条数进度。

import type { FileJobSnapshot } from "../contracts/models";

export interface ByteProgress {
  doneBytes: number;
  totalBytes: number;
  /** 0–100，保留一位小数。 */
  percent: number;
  /** 平均速度；启动不足 1s 或尚无进展时为 null，避免闪现假速度。 */
  speedBytesPerSecond: number | null;
  /** 预计剩余毫秒；无速度或已完成时按实际状态返回。 */
  estimatedRemainingMs: number | null;
}

type ProgressSource = Pick<
  FileJobSnapshot,
  "bytesDone" | "bytesTotal" | "startedMs" | "status"
>;

export function deriveByteProgress(
  job: ProgressSource,
  nowMs: number,
): ByteProgress | null {
  const totalBytes = job.bytesTotal ?? 0;
  if (totalBytes <= 0) return null;

  const doneBytes = Math.max(0, Math.min(job.bytesDone ?? 0, totalBytes));
  const remaining = totalBytes - doneBytes;
  if (remaining === 0) {
    return {
      doneBytes,
      totalBytes,
      percent: 100,
      speedBytesPerSecond: null,
      estimatedRemainingMs: 0,
    };
  }

  const elapsedMs = job.startedMs > 0 ? nowMs - job.startedMs : 0;
  const speedBytesPerSecond =
    elapsedMs >= 1000 && doneBytes > 0 ? doneBytes / (elapsedMs / 1000) : null;
  const estimatedRemainingMs =
    speedBytesPerSecond && speedBytesPerSecond > 0
      ? Math.round((remaining / speedBytesPerSecond) * 1000)
      : null;

  return {
    doneBytes,
    totalBytes,
    // 还有字节未传输时，避免舍入后提前显示 100%。
    percent: Math.min(99.9, Math.round((doneBytes / totalBytes) * 1000) / 10),
    speedBytesPerSecond,
    estimatedRemainingMs,
  };
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const exponent = Math.min(
    BYTE_UNITS.length - 1,
    Math.floor(Math.log(bytes) / Math.log(1024)),
  );
  const value = bytes / 1024 ** exponent;
  const digits = exponent === 0 ? 0 : value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${BYTE_UNITS[exponent]}`;
}

/** 中性 `m:ss`，供 i18n 句子拼接；超过 1 小时用 `h:mm:ss`。 */
export function formatEtaDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
