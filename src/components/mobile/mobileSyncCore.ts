//! 手机互传 · 共享内核（纯逻辑，无 React 状态）。
//!
//! 完整页（`settings/MobileSyncSection`）、胶囊面板（`capsule/MobileLite`）与
//! 配对弹层（`mobile/MobilePairingDialog`）都从这里取「同一套口径」：
//! 服务状态分档、能否配对、设备在线、文件状态文案、平台/指纹标签、时间戳格式。
//! 任何一侧再抄一份常量或分支，就会出现「完整页说在线、胶囊说曾连接」类漂移。

import type {
  MobileDevice,
  MobileFile,
  MobileSyncStatus,
  ShelfGroup,
} from "../../lib/contracts/models";
import type { MessageKey, MessageParams } from "../../i18n";
import { formatLocalStamp, formatRelative } from "../../lib/format";

export type MobileTranslate = (key: MessageKey, params?: MessageParams) => string;

/** 服务状态四档（完整页的圆点与胶囊的 `.cap-state` 共用同一分档）。 */
export type MobileStatusTone = "pending" | "error" | "running" | "stopped";

/** 投屏帧超过这个秒数没更新就视为冻结（完整页投屏舞台与胶囊缩略图/沉浸预览同一阈值）。 */
export const CAST_STALE_AFTER_SECONDS = 5;

export function statusToneOf(
  status: MobileSyncStatus | null,
): { labelKey: MessageKey; tone: MobileStatusTone } {
  if (!status) return { labelKey: "settings.mobileSync.statusStarting", tone: "pending" };
  if (status.error) return { labelKey: "settings.mobileSync.statusError", tone: "error" };
  if (status.running) return { labelKey: "settings.mobileSync.statusRunning", tone: "running" };
  return { labelKey: "settings.mobileSync.statusStopped", tone: "stopped" };
}

/** 状态标签：启动失败时把真实原因拼进去，不吞掉。 */
export function statusLabelOf(status: MobileSyncStatus | null, t: MobileTranslate): string {
  const view = statusToneOf(status);
  return view.labelKey === "settings.mobileSync.statusError"
    ? t("settings.mobileSync.statusError", { error: status?.error ?? "" })
    : t(view.labelKey);
}

/** 能否发起配对：总开关开启 + 服务已监听 + 探测到局域网 IPv4。 */
export function canPairOf(enabled: boolean, status: MobileSyncStatus | null): boolean {
  return enabled && status?.running === true && Boolean(status.lan_ip);
}

export function platformLabel(platform: string): string {
  if (platform === "android") return "Android";
  if (platform === "ios") return "iOS";
  return platform || "—";
}

/** TLS 指纹展示：8 位短指纹分成两组（1A2B-3C4D），其余原样展示。 */
export function fingerprintLabel(value: string): string {
  if (value.length === 8) return `${value.slice(0, 4)}-${value.slice(4)}`;
  return value;
}

/** 仅常见位图格式请求缩略图；其他类型直接回落类型图标，不向后端索图。 */
export function isImageName(name: string): boolean {
  return /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name);
}

export function fileTypeLabel(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "";
}

export function formatStamp(iso: string | null | undefined): string | null {
  const stamp = formatLocalStamp(iso);
  return stamp ? `${stamp.date} ${stamp.time}` : null;
}

/** 设备「最近连接」：24 小时内用相对时间（如「20 分钟前」，窄列一行放得下），
 *  更早回落绝对时间；无法解析返回 null。 */
export function formatLastSeen(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return null;
  if (time <= now && now - time < 24 * 60 * 60 * 1000) {
    return formatRelative(iso, new Date(now));
  }
  return formatStamp(iso);
}

/** 文件列表时间：当年省略年份，把宽度留给文件名与状态胶囊。 */
export function formatShortStamp(iso: string | null | undefined): string | null {
  const stamp = formatLocalStamp(iso);
  if (!stamp) return null;
  const year = String(new Date().getFullYear());
  const date = stamp.date.startsWith(`${year}-`) ? stamp.date.slice(5) : stamp.date;
  return `${date} ${stamp.time}`;
}

export function fileStatusLabel(file: MobileFile, t: MobileTranslate): string {
  if (file.status === "ready") {
    return t(
      file.direction === "to_phone"
        ? "settings.mobileSync.files.statusReadyToPhone"
        : "settings.mobileSync.files.statusReadyToDesktop",
    );
  }
  if (file.status === "failed") return t("settings.mobileSync.files.statusFailed");
  return t("settings.mobileSync.files.statusPending", {
    received: file.received_chunks,
    total: file.chunks,
  });
}

/** 接收中分片的百分比（仅 pending 有值）；完整页进度条与胶囊共用。 */
export function transferProgress(file: MobileFile): number | null {
  if (file.status !== "pending" || file.chunks <= 0) return null;
  return Math.min(100, Math.round((file.received_chunks / file.chunks) * 100));
}

export function deviceNameOf(
  file: MobileFile,
  devices: readonly MobileDevice[],
  t: MobileTranslate,
): string {
  if (!file.device_id) return t("mobileCaptureShelf.deviceUnknown");
  return devices.find((device) => device.id === file.device_id)?.name ??
    t("mobileCaptureShelf.deviceUnknown");
}

export function groupNameOf(
  file: MobileFile,
  groups: readonly ShelfGroup[],
  t: MobileTranslate,
): string {
  if (!file.shelf_group_id) return t("mobileCaptureShelf.shelfDefaultGroup");
  return groups.find((group) => group.id === file.shelf_group_id)?.name ??
    t("mobileCaptureShelf.shelfUnknownGroup");
}