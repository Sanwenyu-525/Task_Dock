//! 下载进度展示纯函数（可单测）：字节格式化、百分比、中断原因 → 文案键。

import type { MessageKey } from "../../i18n";
import type { BrowserDownloadRecord } from "../../lib/browser";

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** 把字节数格式化为可读字符串（B 取整；KB 及以上保留 1 位小数；非法值回退 `"0 B"`）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${Math.round(value)} B`;
  return `${value.toFixed(1)} ${BYTE_UNITS[unit]}`;
}

/** 下载百分比（四舍五入并夹取 0–100）；总量未知（`<= 0` 或缺失）时返回 `null`。 */
export function downloadPercent(
  record: Pick<BrowserDownloadRecord, "receivedBytes" | "totalBytes">,
): number | null {
  const total = record.totalBytes ?? 0;
  const received = record.receivedBytes ?? 0;
  if (!Number.isFinite(total) || total <= 0) return null;
  const clamped = Math.min(Math.max(received, 0), total);
  return Math.round((clamped / total) * 100);
}

/** 是否为进行中的下载（只有进行中记录显示进度条与取消按钮）。 */
export function isActiveDownload(state: BrowserDownloadRecord["state"]): boolean {
  return state === "requested";
}

const INTERRUPT_REASON_KEYS: Record<string, MessageKey> = {
  network: "browser.downloadFailedNetwork",
  file: "browser.downloadFailedFile",
  server: "browser.downloadFailedServer",
  policy: "browser.downloadFailedPolicy",
  appRestarted: "browser.downloadFailedAppRestart",
  other: "browser.downloadFailedOther",
};

/** 失败原因类别 → i18n 文案键；`userCanceled` 与未知原因返回 `null`（不额外显示原因）。 */
export function interruptReasonKey(reason: string | null | undefined): MessageKey | null {
  if (!reason) return null;
  return INTERRUPT_REASON_KEYS[reason] ?? null;
}