//! 胶囊 · 手机互传面板的纯计算（无副作用，可单测）。
//!
//! 只保留胶囊特有的**展示层**派生：服务状态卡的四档文案、设备行/传输行的
//! 紧凑文案、340×440 面板的截断。口径与文案（状态分档、在线窗口、文件状态、
//! 平台标签、指纹格式）全部来自共享内核 `mobile/mobileSyncCore` 与
//! `lib/mobilePresence`，不在这里另写一套。

import type { MobileDevice, MobileFile, MobileSyncStatus } from "../../lib/contracts/models";
import type { MessageKey, MessageParams } from "../../i18n";
import { formatBytes } from "../../lib/clipboardUi";
import { formatLocalStamp } from "../../lib/format";
import { isDeviceOnline } from "../../lib/mobilePresence";
import {
  CAST_STALE_AFTER_SECONDS,
  fileStatusLabel,
  fingerprintLabel,
  platformLabel,
  statusToneOf,
  type MobileStatusTone,
} from "../mobile/mobileSyncCore";

/** 340×440 面板：设备最多 6 行、传输最多 12 行，超出部分在完整页。 */
export const MAX_DEVICES = 6;
export const MAX_TRANSFERS = 12;

/** 胶囊面板的翻译函数（与完整页同一个 `useLocale().t`）。 */
type Translator = (key: MessageKey, params?: MessageParams) => string;

export interface ServiceView {
  /** 与共享内核 `statusToneOf` 同一分档：pending / error / running / stopped。 */
  tone: MobileStatusTone;
  /** 已翻译的状态标签（`.cap-state` 里的文字）。 */
  label: string;
  /** 第二行：局域网地址、失败原因或关闭说明；无补充信息时为空串。 */
  meta: string;
  /** 可复制的局域网地址（`IP:端口`）：仅「运行中且探测到 IPv4」时存在。 */
  address: string | null;
}

/** 最近连接时间：当天只给 HH:MM，跨天补 MM-DD，把宽度留给设备名。 */
export function shortStamp(iso: string | null | undefined, now: number): string | null {
  const stamp = formatLocalStamp(iso);
  if (!stamp) return null;
  const date = new Date(now);
  const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
  return stamp.date === today ? stamp.time : `${stamp.date.slice(5)} ${stamp.time}`;
}

/** 设备行第二行：平台 + 在线 / 最近连接时间 / 尚未连接（与完整页同一口径）。 */
export function deviceMeta(device: MobileDevice, now: number, t: Translator): string {
  const platform = platformLabel(device.platform);
  if (isDeviceOnline(device.last_seen_at, now)) {
    return `${platform} · ${t("settings.mobileSync.online")}`;
  }
  const seen = shortStamp(device.last_seen_at, now);
  if (!seen) return `${platform} · ${t("settings.mobileSync.neverSeen")}`;
  return `${platform} · ${t("settings.mobileSync.lastSeen")} ${seen}`;
}

/** 传输行第二行：方向 · 体积 · 状态（「已入暂存架」由行尾绿色图标表达，不再挤占文案宽度）。 */
export function transferMeta(file: MobileFile, t: Translator): string {
  return [
    t(
      file.direction === "to_phone"
        ? "settings.mobileSync.files.toPhone"
        : "settings.mobileSync.files.toDesktop",
    ),
    formatBytes(file.size),
    fileStatusLabel(file, t),
  ].join(" · ");
}

/**
 * 紧凑面板的指纹展示：真实 TLS 指纹是 64 位十六进制，340 宽放不下。
 * 只显示前 8 位（`1A2B-3C4D…`），完整值放 `data-tip` 与完整页；
 * 8 位短指纹（预览/旧数据）沿用共享 `fingerprintLabel` 的分组。
 */
export function shortFingerprint(value: string): string {
  if (value.length <= 9) return fingerprintLabel(value);
  return `${value.slice(0, 4)}-${value.slice(4, 8)}…`;
}

/** 最近更新在前；时间戳缺失时按创建时间兜底，不把未知当成最新。 */
export function sortTransfers(files: readonly MobileFile[]): MobileFile[] {
  const stamp = (file: MobileFile) => file.completed_at ?? file.updated_at ?? file.created_at ?? "";
  return [...files].sort((a, b) => stamp(b).localeCompare(stamp(a)));
}

/**
 * 服务状态卡：在共享分档（`statusToneOf`）之上补胶囊的短文案与第二行说明。
 * - 设置「允许手机连接」关闭 → 已关闭 + 开启提示；
 * - 读取失败 → 读取失败 + 真实原因；
 * - 启动失败 → 启动失败 + 后端 error；
 * - 运行中 → 运行中 + `IP:端口`（可复制）；
 * - 其余（未监听且无错误）→ 已停止（与完整页 `statusStopped` 一致）。
 */
export function serviceView(input: {
  enabled: boolean;
  status: MobileSyncStatus | null;
  readError: string | null;
  t: Translator;
}): ServiceView {
  const { enabled, status, readError, t } = input;
  if (!enabled) {
    return {
      tone: "stopped",
      label: t("capsule.mobile.disabled"),
      meta: t("capsule.mobile.enableHint"),
      address: null,
    };
  }
  if (readError) {
    return { tone: "error", label: t("capsule.mobile.subError"), meta: readError, address: null };
  }
  const shared = statusToneOf(status).tone;
  if (shared === "pending") {
    return { tone: "pending", label: t("capsule.mobile.loading"), meta: "", address: null };
  }
  if (shared === "error") {
    return {
      tone: "error",
      label: t("capsule.mobile.startFailed"),
      meta: status?.error ?? "",
      address: null,
    };
  }
  if (shared === "running") {
    const address = status?.lan_ip ? `${status.lan_ip}:${status.port}` : null;
    return {
      tone: "running",
      label: t("capsule.mobile.running"),
      meta: address ?? t("settings.mobileSync.addressUnknown"),
      address,
    };
  }
  return { tone: "stopped", label: t("capsule.mobile.stopped"), meta: "", address: null };
}

/**
 * 投屏缩略图 / 沉浸预览的画面状态：
 * - `waiting`：会话在但还没收到第一帧（或已结束）；
 * - `live`：有画面且最近一帧未超过冻结阈值；
 * - `frozen`：有画面但超过 `CAST_STALE_AFTER_SECONDS` 没更新（手机锁屏/断网），
 *   沿用与完整页投屏舞台同一阈值，不把旧画面继续说成实时。
 */
export type CastFrameTone = "live" | "frozen" | "waiting";

export function castFrameTone(input: {
  live: boolean;
  hasFrame: boolean;
  staleSeconds: number;
}): CastFrameTone {
  if (!input.live || !input.hasFrame) return "waiting";
  return input.staleSeconds >= CAST_STALE_AFTER_SECONDS ? "frozen" : "live";
}

/** 投屏会话行第二行：实时给分辨率·帧率；冻结 / 等待首帧给对应状态，不继续报帧率。 */
export function castMeta(
  input: { width: number; height: number; fps: number; tone: CastFrameTone },
  t: Translator,
): string {
  const size = `${input.width}×${input.height}`;
  if (input.tone === "frozen") return `${size} · ${t("capsule.mobile.castFrozen")}`;
  if (input.tone === "waiting") return `${size} · ${t("capsule.mobile.castWaiting")}`;
  return `${size} · ${Math.round(input.fps)} fps`;
}

/** 设备截断：表头按全量计数，超出部分给出完整页提示，不静默吞掉。 */
export function sliceDevices(devices: readonly MobileDevice[]): {
  devices: MobileDevice[];
  hidden: number;
} {
  return {
    devices: devices.slice(0, MAX_DEVICES),
    hidden: Math.max(0, devices.length - MAX_DEVICES),
  };
}

/** 传输截断：同上，`total` 供区块标题显示真实条数。 */
export function sliceTransfers(files: readonly MobileFile[]): {
  transfers: MobileFile[];
  hidden: number;
  total: number;
} {
  const sorted = sortTransfers(files);
  return {
    transfers: sorted.slice(0, MAX_TRANSFERS),
    hidden: Math.max(0, sorted.length - MAX_TRANSFERS),
    total: sorted.length,
  };
}