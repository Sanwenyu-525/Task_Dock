//! 桌面壳层 v2 数据纯函数：时间/日历网格/容量与百分比格式化/通知相对时间。
//! 不依赖 DOM 与 Tauri，便于 Vitest 直接单测。

import type { DesktopShellAgendaTask, DiskInfo } from "../lib/bridge";

export function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 本地日期 `YYYY-MM-DD`。 */
export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** 本地月份 `YYYY-MM`。 */
export function monthKey(year: number, monthIndex: number): string {
  return `${year}-${pad2(monthIndex + 1)}`;
}

export function parseMonthKey(key: string): { year: number; monthIndex: number } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(key.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (!Number.isFinite(year) || monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex };
}

export function formatClockTime(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function formatClockDate(date: Date): string {
  return `${date.getFullYear()}/${pad2(date.getMonth() + 1)}/${pad2(date.getDate())}`;
}

export function formatMonthTitle(year: number, monthIndex: number): string {
  return `${year}年${monthIndex + 1}月`;
}

export interface CalendarCell {
  /** `YYYY-MM-DD`；空白补齐位为 null。 */
  date: string | null;
  day: number | null;
  inMonth: boolean;
  isToday: boolean;
}

/**
 * 生成 6×7 日历网格（周一为一周开始）：返回 42 个格子，含上月/下月补齐位。
 */
export function calendarMatrix(year: number, monthIndex: number, todayIso: string): CalendarCell[] {
  const first = new Date(year, monthIndex, 1);
  // JS getDay(): 周日为 0；转成周一=0 … 周日=6。
  const leading = (first.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const cells: CalendarCell[] = [];
  for (let i = 0; i < 42; i += 1) {
    const dayOffset = i - leading + 1;
    if (dayOffset < 1 || dayOffset > daysInMonth) {
      cells.push({ date: null, day: null, inMonth: false, isToday: false });
      continue;
    }
    const date = new Date(year, monthIndex, dayOffset);
    const iso = isoDate(date);
    cells.push({ date: iso, day: dayOffset, inMonth: true, isToday: iso === todayIso });
  }
  return cells;
}

/** 任务到期时间 → 本地日期 `YYYY-MM-DD`（无法解析时用原始字符串前 10 位）。 */
export function localDateOfIso(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isFinite(ts)) return isoDate(new Date(ts));
  return iso.slice(0, 10);
}

/** 按本地日期聚合任务，用于日历圆点与当日日程列表。 */
export function tasksByLocalDate(tasks: DesktopShellAgendaTask[]): Map<string, DesktopShellAgendaTask[]> {
  const map = new Map<string, DesktopShellAgendaTask[]>();
  for (const task of tasks) {
    const key = localDateOfIso(task.due_at);
    const list = map.get(key);
    if (list) list.push(task);
    else map.set(key, [task]);
  }
  return map;
}

/** 本地时间的 `HH:mm`（解析失败时原样截取时间部分）。 */
export function localTimeOfIso(iso: string): string {
  const ts = Date.parse(iso);
  if (Number.isFinite(ts)) {
    const date = new Date(ts);
    return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  }
  const match = /T(\d{2}:\d{2})/.exec(iso);
  return match ? match[1] : "";
}

export function bytesToGb(bytes: number, digits = 1): number {
  const value = bytes / (1024 * 1024 * 1024);
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function formatGb(bytes: number, digits = 1): string {
  return `${bytesToGb(bytes, digits).toFixed(digits)} GB`;
}

export function formatTb(bytes: number, digits = 1): string {
  const tb = bytes / (1024 * 1024 * 1024 * 1024);
  return `${tb.toFixed(digits)} TB`;
}

export function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}

/** 系统盘（C:）优先，其次第一块固定磁盘。 */
export function primaryDisk(disks: DiskInfo[]): DiskInfo | null {
  if (disks.length === 0) return null;
  return disks.find((disk) => disk.letter.toUpperCase().startsWith("C")) ?? disks[0];
}

/** 相对时间：刚刚 / N 分钟前 / N 小时前 / 昨天 / M月D日。 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return "";
  const diff = now - ts;
  if (diff < 60_000) return "刚刚";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  if (hours < 48) return "昨天";
  const date = new Date(ts);
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

/** 电池剩余时间：分钟 → `约 H 小时 M 分钟`；未知返回空串。 */
export function formatRemainingMinutes(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return "";
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours <= 0) return `约 ${rest} 分钟`;
  return `约 ${hours} 小时 ${rest} 分钟`;
}

/** 天气胶囊 AQI 徽标色调（与天气面板等级口径一致）。 */
export function aqiBadgeTone(level?: string | null): "good" | "mod" | "light" | "mid" {
  if (!level) return "mid";
  if (level === "优") return "good";
  if (level === "良") return "mod";
  if (level.includes("轻度")) return "light";
  return "mid";
}

/** 电池百分比（未知返回 null）。 */
export function batteryPercentLabel(percent: number | null | undefined): string {
  return typeof percent === "number" ? `${clampPercent(percent)}%` : "--%";
}

/** 蓝牙设备名推断设备类型图标（耳机 / 鼠标 / 键盘 / 手柄 / 通用）。 */
export function bluetoothDeviceIcon(name: string): "headphones" | "mouse" | "keyboard" | "gamepad" | "bluetooth" {
  const lower = name.toLowerCase();
  if (/airpods|耳机|ear|headphone|buds|tws|wh-|wf-|freebuds|bowiem|edifier/.test(lower)) return "headphones";
  if (/mouse|mx |m720|m590|g304|g502|鼠/.test(lower)) return "mouse";
  if (/keyboard|keychron|k\d|v\d|pro|g87|r75|kb-|键/.test(lower)) return "keyboard";
  if (/xbox|手柄|controller|dualsense|dualshock|gamepad/.test(lower)) return "gamepad";
  return "bluetooth";
}

/** 媒体时间：毫秒 → `m:ss`（负数按 0 处理）。 */
export function formatMediaTime(ms: number): string {
  const total = Math.max(0, Math.floor((Number.isFinite(ms) ? ms : 0) / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** 媒体跳转位置夹到 0..duration（时长未知返回 0）。 */
export function clampMediaSeek(positionMs: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0;
  const value = Number.isFinite(positionMs) ? positionMs : 0;
  return Math.round(Math.min(durationMs, Math.max(0, value)));
}

/** 媒体来源 AUMID → 友好名称（未知时回退为可执行名）。 */
export function mediaSourceLabel(source: string | null | undefined): string {
  const raw = (source ?? "").trim();
  if (!raw) return "系统媒体";
  const known: Array<[RegExp, string]> = [
    [/spotify/i, "Spotify"],
    [/cloudmusic|netease/i, "网易云音乐"],
    [/qqmusic/i, "QQ 音乐"],
    [/kugou/i, "酷狗音乐"],
    [/kuwo/i, "酷我音乐"],
    [/foobar/i, "foobar2000"],
    [/potplayer/i, "PotPlayer"],
    [/vlc/i, "VLC"],
    [/zunemusic|music\.ui|mediaplayer/i, "媒体播放器"],
    [/msedge/i, "Microsoft Edge"],
    [/chrome/i, "Google Chrome"],
    [/firefox/i, "Firefox"],
    [/douyin|aweme/i, "抖音"],
    [/bilibili/i, "哔哩哔哩"],
  ];
  for (const [pattern, label] of known) {
    if (pattern.test(raw)) return label;
  }
  const entry = raw.includes("!") ? raw.split("!").pop() ?? raw : raw;
  const file = entry.split(/[\\/]/).pop() ?? entry;
  return file.replace(/\.exe$/i, "") || "系统媒体";
}