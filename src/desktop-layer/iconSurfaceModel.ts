//! 桌面层图标视图的纯模型与共享类型：分区计算、路径归一、归类建议与菜单 / 弹层状态形状。

import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";
import type { WindowsNewMenuListing } from "../lib/contracts/models";
import { CABIN_ZONES, type CabinZone } from "./cabin/cabinModel";

export const DOUBLE_CLICK_MS = 450;
export const MENU_GUARD_PX = 6;

export type NewMenuItem = WindowsNewMenuListing["items"][number];

export interface ItemMenuState {
  x: number;
  y: number;
  item: DesktopFileItem;
  paths: string[];
  token: number;
  shellSession: string | null;
  shellItems: import("../lib/bridge/desktopLayer").DesktopShellMenuItem[];
  shellLoading: boolean;
  shellError: string | null;
}

export interface BlankMenuState {
  x: number;
  y: number;
  token: number;
  clipboard: import("../lib/bridge/clipboard").ClipboardFilesForPaste | null;
  clipboardLoading: boolean;
  clipboardError: string | null;
  newSession: string | null;
  newItems: NewMenuItem[];
  newLoading: boolean;
  newError: string | null;
}

export interface DeleteConfirmState {
  paths: string[];
}

export interface TidyPreviewState {
  entries: Array<{ item: DesktopFileItem; target: CabinZone }>;
  counts: Record<CabinZone, number>;
}

export interface LocalToastState {
  id: number;
  message: string;
  kind: "info" | "success" | "warning" | "error";
  actionLabel?: string;
  onAction?: () => void;
}

export interface DragState {
  item: DesktopFileItem;
  paths: string[];
}

export interface DragGuard {
  item: DesktopFileItem;
  x: number;
  y: number;
}

export function zoneItems(files: DesktopFiles | null, zone: CabinZone): DesktopFileItem[] {
  return (files?.items ?? []).filter((item) => item.zone === zone);
}

export function desktopDirectory(files: DesktopFiles | null): string | null {
  return files?.user_desktop ?? files?.public_desktop ?? null;
}

export function pathKey(value: string): string {
  return value.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

/** 与后端 `normalize_path_key` 同口径（override map 的 key）。 */
export function overrideKey(value: string): string {
  return value.trim().replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
}

export function parentKey(value: string): string {
  const normalized = value.replace(/\//g, "\\").replace(/\\+$/, "");
  const index = normalized.lastIndexOf("\\");
  return index > 0 ? normalized.slice(0, index).toLowerCase() : normalized.toLowerCase();
}

export function fileNameOf(value: string): string {
  const normalized = value.replace(/[\\/]+$/, "");
  const index = Math.max(normalized.lastIndexOf("\\"), normalized.lastIndexOf("/"));
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

type ZoneLabelKey =
  | "desktopLayer.cabin.zone.dev"
  | "desktopLayer.cabin.zone.docs"
  | "desktopLayer.cabin.zone.apps"
  | "desktopLayer.cabin.zone.inbox";

export function zoneLabelKey(zone: CabinZone): ZoneLabelKey {
  if (zone === "dev") return "desktopLayer.cabin.zone.dev";
  if (zone === "docs") return "desktopLayer.cabin.zone.docs";
  if (zone === "apps") return "desktopLayer.cabin.zone.apps";
  return "desktopLayer.cabin.zone.inbox";
}

export function tidyTarget(item: DesktopFileItem): CabinZone {
  if (item.is_dir) return "dev";
  if (item.ext === "exe" || item.ext === "msi") return "apps";
  return "docs";
}

/** 计算待整理项的建议归类与计数；没有待整理项返回 null。 */
export function buildTidyPreview(files: DesktopFiles | null): TidyPreviewState | null {
  const inbox = zoneItems(files, "inbox");
  if (inbox.length === 0) return null;
  const counts: Record<CabinZone, number> = { dev: 0, docs: 0, apps: 0, inbox: 0 };
  const entries = inbox.map((item) => {
    const target = tidyTarget(item);
    counts[target] += 1;
    return { item, target };
  });
  return { entries, counts };
}

/** 在 override map 上应用一组归类变更；移到自动归类相同的分区时清除该条 override。 */
export function applyZoneMoves(
  files: DesktopFiles | null,
  previous: Record<string, string>,
  paths: string[],
  zone: CabinZone,
): Record<string, string> {
  const itemsByKey = new Map((files?.items ?? []).map((entry) => [overrideKey(entry.path), entry]));
  const next: Record<string, string> = { ...previous };
  for (const path of paths) {
    const key = overrideKey(path);
    const item = itemsByKey.get(key);
    const autoZone = (item?.auto_zone ?? item?.zone ?? zone) as CabinZone;
    if (zone === autoZone) delete next[key];
    else next[key] = zone;
  }
  return next;
}

/** 一键整理的目标 override：按预览一次性计算完整 map。 */
export function applyTidyPreview(
  previous: Record<string, string>,
  preview: TidyPreviewState,
): Record<string, string> {
  const next: Record<string, string> = { ...previous };
  for (const { item, target } of preview.entries) {
    const key = overrideKey(item.path);
    const autoZone = (item.auto_zone ?? item.zone) as CabinZone;
    if (target === autoZone) delete next[key];
    else next[key] = target;
  }
  return next;
}

export function zoneLabelTextKey(zone: CabinZone): string {
  return CABIN_ZONES.find((entry) => entry.key === zone)?.labelKey ?? "desktopLayer.cabin.zone.inbox";
}