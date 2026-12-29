//! 壳层共用内联 SVG 图标（无外部资源、继承 currentColor）。
//! 图标形状对齐已确认的拟态液态玻璃 v3 原型。

import type { CSSProperties } from "react";

export type ShellIconName =
  | "search"
  | "taskview"
  | "chevUp"
  | "chevLeft"
  | "chevDown"
  | "chevRight"
  | "wifi"
  | "wifiOff"
  | "volume"
  | "mixer"
  | "battery"
  | "batteryCharging"
  | "bluetooth"
  | "plane"
  | "leaf"
  | "sun"
  | "moon"
  | "cloud"
  | "cloudSun"
  | "rain"
  | "snow"
  | "fog"
  | "storm"
  | "user"
  | "lock"
  | "power"
  | "restart"
  | "windows"
  | "focus"
  | "gear"
  | "spark"
  | "disk"
  | "memory"
  | "headphones"
  | "mouse"
  | "keyboard"
  | "gamepad"
  | "plus"
  | "bell"
  | "close"
  | "calendar"
  | "music"
  | "play"
  | "pause"
  | "prev"
  | "next"
  | "tray"
  | "folder"
  | "shield"
  | "pin"
  | "trash";

const STROKE = 'fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"';

function body(name: ShellIconName): string {
  switch (name) {
    case "search":
      return `<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/>`;
    case "taskview":
      return `<rect x="3.5" y="5" width="12.5" height="9.5" rx="1.8"/><path d="M8 19h10.5a2 2 0 0 0 2-2V9"/>`;
    case "chevUp":
      return `<path d="m6 14.5 6-6 6 6"/>`;
    case "chevDown":
      return `<path d="m6 9.5 6 6 6-6"/>`;
    case "chevLeft":
      return `<path d="m14.5 6-6 6 6 6"/>`;
    case "chevRight":
      return `<path d="m9.5 6 6 6-6 6"/>`;
    case "wifi":
      return `<path d="M3.5 9.5a13 13 0 0 1 17 0"/><path d="M6.5 13a8.5 8.5 0 0 1 11 0"/><path d="M9.5 16.4a4 4 0 0 1 5 0"/><circle cx="12" cy="19" r="1" fill="currentColor" stroke="none"/>`;
    case "wifiOff":
      return `<path d="M3.5 9.5a13 13 0 0 1 5.2-2.9M11.8 6.2a13 13 0 0 1 8.7 3.3"/><path d="M6.5 13a8.5 8.5 0 0 1 3.8-2.2M14 11.2a8.5 8.5 0 0 1 3.5 1.8"/><path d="M9.5 16.4a4 4 0 0 1 5 0"/><path d="m4 4 16 16"/>`;
    case "volume":
      return `<path d="M4 9.5v5h3.2L12 18.5v-13L7.2 9.5z"/><path d="M15.5 9a4.5 4.5 0 0 1 0 6"/><path d="M18 6.5a8 8 0 0 1 0 11"/>`;
    case "mixer":
      return `<path d="M6 4v6M12 4v10M18 4v4M6 14v6M12 18v2M18 12v8"/><circle cx="6" cy="12" r="1.8"/><circle cx="12" cy="16" r="1.8"/><circle cx="18" cy="10" r="1.8"/>`;
    case "battery":
      return `<rect x="2.5" y="8" width="18" height="8" rx="2.2"/><path d="M23 11v2"/><rect x="4.5" y="10" width="11.5" height="4" rx="1" fill="currentColor" stroke="none"/>`;
    case "batteryCharging":
      return `<rect x="2.5" y="6.5" width="18" height="11" rx="2.2"/><path d="M23 11v2"/><path data-charge-bolt="" d="M12.7 7.8 8.5 12.7h3.2l-1.2 3.5 4.7-5.1h-3.3z" fill="currentColor" stroke="none"/>`;
    case "bluetooth":
      return `<path d="m7 8 10 8-5 4V4l5 4L7 16"/>`;
    case "plane":
      return `<path d="M21 15.5 13.5 12V6a1.5 1.5 0 0 0-3 0v6L3 15.5V18l7.5-2v3L8 20.5V22l4-1 4 1v-1.5L13.5 19v-3L21 18z"/>`;
    case "leaf":
      return `<path d="M5 19c0-8 5-13 14-14 1 9-4 14-12 14"/><path d="M5 19c3-4 6-6.5 10-8"/>`;
    case "sun":
      return `<circle cx="12" cy="12" r="4"/><path d="M12 3v2.2M12 18.8V21M3 12h2.2M18.8 12H21M5.6 5.6l1.6 1.6M16.8 16.8l1.6 1.6M18.4 5.6l-1.6 1.6M7.2 16.8l-1.6 1.6"/>`;
    case "moon":
      return `<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>`;
    case "cloud":
      return `<path d="M7 18h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 9.5 4.2 4.2 0 0 0 7 18z"/>`;
    case "cloudSun":
      return `<circle cx="8.5" cy="8.5" r="3"/><path d="M8.5 2.5v1.5M2.5 8.5H4M4.3 4.3l1 1M12.7 4.3l-1 1"/><path d="M9 19h8.5a3.5 3.5 0 0 0 .7-6.9A5 5 0 0 0 8.6 11 4 4 0 0 0 9 19z"/>`;
    case "rain":
      return `<path d="M7 15h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 6.5 4.2 4.2 0 0 0 7 15z"/><path d="M8.5 18.5 7.5 21M12.5 18.5l-1 2.5M16.5 18.5l-1 2.5"/>`;
    case "snow":
      return `<path d="M7 15h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 6.5 4.2 4.2 0 0 0 7 15z"/><path d="M8 19h.01M12 20h.01M16 19h.01M12 17.5h.01"/>`;
    case "fog":
      return `<path d="M7 13h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 4.5 4.2 4.2 0 0 0 7 13z"/><path d="M5 17h14M7 20h10"/>`;
    case "storm":
      return `<path d="M7 14h10a4 4 0 0 0 .8-7.9A6 6 0 0 0 6.2 5.5 4.2 4.2 0 0 0 7 14z"/><path d="m12.5 15-2 4h3l-2 3.5"/>`;
    case "user":
      return `<circle cx="12" cy="8.2" r="3.6"/><path d="M5 19.5c.8-3.4 3.4-5.2 7-5.2s6.2 1.8 7 5.2"/>`;
    case "lock":
      return `<rect x="5" y="10.5" width="14" height="10" rx="2.4"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/><circle cx="12" cy="15.5" r="1.2" fill="currentColor" stroke="none"/>`;
    case "power":
      return `<path d="M12 3.5v8"/><path d="M7.2 6.8a7.5 7.5 0 1 0 9.6 0"/>`;
    case "restart":
      return `<path d="M20 12a8 8 0 1 1-2.4-5.7"/><path d="M20 4.5v4.8h-4.8"/>`;
    case "windows":
      return `<path d="M3.6 5.2 10.7 4v7.3H3.6zM11.9 3.8 20.5 2.5v8.8h-8.6zM3.6 12.7h7.1V20L3.6 18.8zM11.9 12.7h8.6v8.8l-8.6-1.3z" fill="currentColor" stroke="none"/>`;
    case "focus":
      return `<circle cx="12" cy="13" r="7.5"/><path d="M12 9.2V13l2.7 2"/><path d="M9.5 2.8h5"/>`;
    case "gear":
      return `<circle cx="12" cy="12" r="3.1"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.1-1.2L14.2 3h-4.4l-.3 2.7a7 7 0 0 0-2.1 1.2l-2.3-1-2 3.4 2 1.5a7 7 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2.1 1.2l.3 2.7h4.4l.3-2.7a7 7 0 0 0 2.1-1.2l2.3 1 2-3.4-2-1.5c.06-.4.1-.8.1-1.2z"/>`;
    case "spark":
      return `<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="m18.5 15 .7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z"/>`;
    case "disk":
      return `<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><path d="M3.5 14h17"/><circle cx="7" cy="16.5" r="1" fill="currentColor" stroke="none"/><path d="M11 9h5"/>`;
    case "memory":
      return `<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3"/>`;
    case "headphones":
      return `<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="3" y="13" width="4.5" height="7" rx="2"/><rect x="16.5" y="13" width="4.5" height="7" rx="2"/>`;
    case "mouse":
      return `<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 7v4"/><path d="M7 11h10"/>`;
    case "keyboard":
      return `<rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7 14h10" stroke-width="2.1"/>`;
    case "gamepad":
      return `<path d="M7 8h10a4.5 4.5 0 0 1 4.4 3.6l.5 3.2a2.7 2.7 0 0 1-4.8 2L15.5 15h-7l-1.6 1.8a2.7 2.7 0 0 1-4.8-2l.5-3.2A4.5 4.5 0 0 1 7 8z"/><path d="M8 11v2.5M6.75 12.25h2.5"/><circle cx="15.6" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="17.4" cy="13.1" r=".9" fill="currentColor" stroke="none"/>`;
    case "plus":
      return `<path d="M12 5v14M5 12h14"/>`;
    case "bell":
      return `<path d="M6.5 16.5h11l-1.4-2V10a4.1 4.1 0 0 0-8.2 0v4.5z"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/>`;
    case "close":
      return `<path d="m6 6 12 12M18 6 6 18"/>`;
    case "calendar":
      return `<rect x="3.5" y="5.5" width="17" height="15" rx="2.4"/><path d="M3.5 10h17M8 3.5v4M16 3.5v4"/>`;
    case "music":
      return `<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>`;
    case "play":
      return `<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>`;
    case "pause":
      return `<rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor" stroke="none"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor" stroke="none"/>`;
    case "prev":
      return `<path d="M6 5.5v13"/><path d="M19 5.5v13L9 12z" fill="currentColor" stroke="none"/>`;
    case "next":
      return `<path d="M18 5.5v13"/><path d="M5 5.5v13L15 12z" fill="currentColor" stroke="none"/>`;
    case "tray":
      return `<path d="M12 4v10"/><path d="m8 10 4 4 4-4"/><path d="M4.5 16.5h15v2A1.5 1.5 0 0 1 18 20H6a1.5 1.5 0 0 1-1.5-1.5z"/>`;
    case "folder":
      return `<path d="M3.5 7.2a1.7 1.7 0 0 1 1.7-1.7h4l1.8 2h7.8a1.7 1.7 0 0 1 1.7 1.7v8.6a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7z"/><path d="M3.5 10h17"/>`;
    case "shield":
      return `<path d="M12 3.5 19 6v5.4c0 4.3-2.8 7.4-7 9.1-4.2-1.7-7-4.8-7-9.1V6z"/><path d="m9 12 2.1 2.1L15.2 10"/>`;
    case "pin":
      return `<path d="M9.2 4.5h5.6l-.8 5 3 3.2v1.3H7v-1.3l3-3.2z"/><path d="M12 14v5.5"/>`;
    case "trash":
      return `<path d="M4.5 7h15"/><path d="M9.5 7V5.2h5V7"/><path d="M6.5 7l.9 12.2a1.3 1.3 0 0 0 1.3 1.2h6.6a1.3 1.3 0 0 0 1.3-1.2L17.5 7"/><path d="M10 10.5v6M14 10.5v6"/>`;
    default:
      return "";
  }
}

function defaultSize(name: ShellIconName): number {
  if (name === "battery" || name === "batteryCharging") return 20;
  if (name === "bell") return 15;
  return 18;
}

interface Props {
  name: ShellIconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}

export default function ShellIcon({ name, size, className, style }: Props) {
  const px = size ?? defaultSize(name);
  const viewBox = (name === "battery" || name === "batteryCharging") ? "0 0 26 24" : "0 0 24 24";
  const filled = name === "windows";
  return (
    <svg
      viewBox={viewBox}
      width={px}
      height={px}
      className={className}
      style={style}
      aria-hidden="true"
      focusable="false"
      dangerouslySetInnerHTML={{
        __html: filled ? body(name) : `<g ${STROKE}>${body(name)}</g>`,
      }}
    />
  );
}