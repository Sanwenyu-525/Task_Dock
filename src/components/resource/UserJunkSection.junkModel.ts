//! 从 UserJunkSection 拆出的纯计算层：类别元数据、状态/错误码映射、可用性与过期判定、错误文案归一化。
//! 不持有 React 状态、不调 IPC、不渲染；实现与原组件内联版本逐字一致，仅做搬迁。

import { FileWarning, HardDrive, Recycle } from "lucide-react";
import type {
  ResourceJunkCategory,
  ResourceJunkCategoryPreview,
  ResourceJunkPreview,
} from "../../lib/bridge";
import { normalizeError } from "../../lib/errors";
import { localizedErrorMessage } from "../../i18n/errors";
import type { MessageKey } from "../../i18n";

export const CATEGORIES: readonly ResourceJunkCategory[] = [
  "user_temp",
  "system_temp",
  "crash_dumps",
];

export const CATEGORY_INFO: Record<
  ResourceJunkCategory,
  { title: MessageKey; description: MessageKey; icon: typeof HardDrive }
> = {
  recycle_bin: {
    title: "resource.junk.category.recycleBin",
    description: "resource.junk.category.recycleBinDesc",
    icon: Recycle,
  },
  user_temp: {
    title: "resource.junk.category.userTemp",
    description: "resource.junk.category.userTempDesc",
    icon: HardDrive,
  },
  system_temp: {
    title: "resource.junk.category.systemTemp",
    description: "resource.junk.category.systemTempDesc",
    icon: FileWarning,
  },
  crash_dumps: {
    title: "resource.junk.category.crashDumps",
    description: "resource.junk.category.crashDumpsDesc",
    icon: FileWarning,
  },
};

export function statusKey(status: ResourceJunkCategoryPreview["status"]): MessageKey {
  switch (status) {
    case "ready":
      return "resource.junk.status.ready";
    case "partial":
      return "resource.junk.status.partial";
    default:
      return "resource.junk.status.unavailable";
  }
}

export function errorKey(code: string | null | undefined): MessageKey {
  switch (code) {
    case "SCAN_LIMIT_REACHED":
      return "settings.resourceCleanup.error.scanLimitReached";
    case "SCAN_UNAVAILABLE":
      return "settings.resourceCleanup.error.scanUnavailable";
    case "PARTIAL_READ":
      return "resource.junk.error.partialRead";
    case "PREVIEW_EXPIRED":
      return "settings.resourceCleanup.error.previewExpired";
    case "CLEANUP_BUSY":
      return "settings.resourceCleanup.error.cleanupBusy";
    case "FILE_IN_USE":
      return "settings.resourceCleanup.error.fileInUse";
    case "PERMISSION_DENIED":
      return "settings.resourceCleanup.error.permissionDenied";
    case "PARTIAL_FAILURE":
      return "settings.resourceCleanup.error.partialFailure";
    case "PATH_UNSAFE":
      return "settings.resourceCleanup.error.pathUnsafe";
    case "SHELL_FAILED":
      return "resource.junk.error.shellFailed";
    case "MEASURE_UNAVAILABLE":
      return "resource.junk.error.measureUnavailable";
    case "UNSUPPORTED":
      return "resource.junk.error.unsupported";
    default:
      return "settings.resourceCleanup.error.generic";
  }
}

export function junkErrorMessage(
  reason: unknown,
  translate: (key: MessageKey) => string,
): string {
  const error = normalizeError(reason);
  const code = error.reason?.trim() ?? error.message.trim();
  if (/^[A-Z][A-Z0-9_]*$/.test(code)) return translate(errorKey(code));
  return localizedErrorMessage(reason);
}

export function isUsable(row: ResourceJunkCategoryPreview): boolean {
  return (row.status === "ready" || row.status === "partial") && row.candidates > 0;
}

export function isExpired(preview: ResourceJunkPreview | null): boolean {
  if (!preview) return true;
  const expiresAt = Date.parse(preview.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
}
