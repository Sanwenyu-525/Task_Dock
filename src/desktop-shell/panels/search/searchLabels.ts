//! 独立搜索面板共享静态文案记录、图标与文件时间格式化。
//! 避免动态拼接 t() 键；展示名 / 说明 / 分区在此集中映射。

import type { MessageKey } from "../../../i18n";
import { useLocale } from "../../../hooks/useLocale";
import type { DesktopFileItem } from "../../../lib/bridge/desktopLayer";
import type { SearchActionDef } from "../../searchPanelModel";
import type { ShellIconName } from "../../shellIcons";

/** 分类范围标签（id 与文案键一一对应）。 */
export const SCOPES: { id: "all" | "apps" | "files" | "content" | "actions"; labelKey: MessageKey }[] = [
  { id: "all", labelKey: "desktopShell.scopeAll" },
  { id: "apps", labelKey: "desktopShell.scopeApps" },
  { id: "files", labelKey: "desktopShell.scopeFiles" },
  { id: "content", labelKey: "desktopShell.scopeContent" },
  { id: "actions", labelKey: "desktopShell.scopeActions" },
];

/** 快捷操作静态文案记录（labelKey → 展示名 / 说明）。 */
export const ACTION_LABELS: Record<SearchActionDef["labelKey"], MessageKey> = {
  TaskbarSettings: "desktopShell.actionTaskbarSettings",
  AudioOutput: "desktopShell.actionAudioOutput",
  PowerBattery: "desktopShell.actionPowerBattery",
  WifiList: "desktopShell.actionWifiList",
  Lock: "desktopShell.actionLock",
  TaskManager: "desktopShell.actionTaskManager",
  AllSettings: "desktopShell.actionAllSettings",
};

export const ACTION_DESCS: Record<SearchActionDef["labelKey"], MessageKey> = {
  TaskbarSettings: "desktopShell.actionTaskbarSettingsDesc",
  AudioOutput: "desktopShell.actionAudioOutputDesc",
  PowerBattery: "desktopShell.actionPowerBatteryDesc",
  WifiList: "desktopShell.actionWifiListDesc",
  Lock: "desktopShell.actionLockDesc",
  TaskManager: "desktopShell.actionTaskManagerDesc",
  AllSettings: "desktopShell.actionAllSettingsDesc",
};

/** 桌面文件分区静态文案记录。 */
export const ZONE_LABELS: Record<DesktopFileItem["zone"], MessageKey> = {
  dev: "desktopShell.zone.dev",
  docs: "desktopShell.zone.docs",
  apps: "desktopShell.zone.apps",
  inbox: "desktopShell.zone.inbox",
};

export function actionIcon(def: SearchActionDef): ShellIconName {
  switch (def.id) {
    case "audio-output":
      return "volume";
    case "power-battery":
      return "battery";
    case "wifi-list":
      return "wifi";
    case "lock":
      return "lock";
    case "task-manager":
      return "taskview";
    default:
      return "gear";
  }
}

export type TFn = ReturnType<typeof useLocale>["t"];

export function actionLabel(def: SearchActionDef, t: TFn): string {
  return t(ACTION_LABELS[def.labelKey]);
}

export function actionDesc(def: SearchActionDef, t: TFn): string {
  return t(ACTION_DESCS[def.labelKey]);
}

export function formatFileTime(modifiedMs: number): string {
  if (!Number.isFinite(modifiedMs) || modifiedMs <= 0) return "";
  return new Date(modifiedMs).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
