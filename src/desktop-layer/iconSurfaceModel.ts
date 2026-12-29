//! 桌面层图标视图的纯模型与共享类型：分区计算、路径归一、归类建议与菜单 / 弹层状态形状。

import type {
  DesktopClipboardImageInfo,
  DesktopFileItem,
  DesktopFiles,
  DesktopViewPrefs,
} from "../lib/bridge/desktopLayer";
import type { WindowsNewMenuListing } from "../lib/contracts/models";
import { CABIN_ZONES, type CabinZone } from "./cabin/cabinModel";
import { partitionCatalog } from "./partitionCatalog";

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
  /** 文件剪贴板为空时探测到的图片剪贴板信息；无则为 null。 */
  imageInfo?: DesktopClipboardImageInfo | null;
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

export type DragPlacement = "before" | "after";

/** 拖拽落点：图标排序、文件夹（真实移动）、分区归类、暂存架。 */
export type DragDropTarget =
  | { kind: "reorder"; zone: CabinZone; targetId: string; placement: DragPlacement }
  | { kind: "folder"; targetId: string }
  | { kind: "zone"; zone: CabinZone }
  | { kind: "shelf" };

export interface DragState {
  item: DesktopFileItem;
  paths: string[];
  x: number;
  y: number;
  target: DragDropTarget | null;
}

export interface DragGuard {
  item: DesktopFileItem;
  x: number;
  y: number;
}

export const DEFAULT_VIEW_PREFS: DesktopViewPrefs = {
  auto_arrange: false,
  snap_to_grid: true,
  sort_by: "name",
  icon_size: "medium",
  show_icons: true,
};

const SORT_BY_VALUES = new Set<DesktopViewPrefs["sort_by"]>(["name", "type", "date"]);
const ICON_SIZE_VALUES = new Set<DesktopViewPrefs["icon_size"]>(["small", "medium", "large"]);

/** 读取视图偏好；缺失或非法字段使用默认值（测试夹具与旧数据兼容）。 */
export function resolveViewPrefs(files: DesktopFiles | null): DesktopViewPrefs {
  const stored = files?.view_prefs;
  const sortBy = stored?.sort_by as DesktopViewPrefs["sort_by"] | undefined;
  const iconSize = stored?.icon_size as DesktopViewPrefs["icon_size"] | undefined;
  const resolved: DesktopViewPrefs = {
    auto_arrange: typeof stored?.auto_arrange === "boolean" ? stored.auto_arrange : DEFAULT_VIEW_PREFS.auto_arrange,
    snap_to_grid: typeof stored?.snap_to_grid === "boolean" ? stored.snap_to_grid : DEFAULT_VIEW_PREFS.snap_to_grid,
    sort_by: sortBy && SORT_BY_VALUES.has(sortBy) ? sortBy : DEFAULT_VIEW_PREFS.sort_by,
    icon_size: iconSize && ICON_SIZE_VALUES.has(iconSize) ? iconSize : DEFAULT_VIEW_PREFS.icon_size,
    show_icons: typeof stored?.show_icons === "boolean" ? stored.show_icons : DEFAULT_VIEW_PREFS.show_icons,
  };
  if (typeof stored?.sort_desc === "boolean") resolved.sort_desc = stored.sort_desc;
  return resolved;
}

/** 当前排序是否降序：未显式切换时沿用各界面的 Windows 默认（日期最新优先，其余升序）。 */
export function isSortDescending(prefs: Pick<DesktopViewPrefs, "sort_by" | "sort_desc">): boolean {
  return typeof prefs.sort_desc === "boolean" ? prefs.sort_desc : prefs.sort_by === "date";
}

const NAME_COLLATOR = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function compareByName(left: DesktopFileItem, right: DesktopFileItem): number {
  return NAME_COLLATOR.compare(left.name, right.name) || left.name.localeCompare(right.name);
}

/**
 * 自动排列：分区顺序 → 文件夹优先 → 按视图排序方式：
 * - name：名称自然升序（数字按数值）；
 * - type：扩展名升序（无扩展名在前），同类型再按名称；
 * - date：修改时间倒序（新的在前），同时间再按名称。
 */
export function autoArrangeItems(files: DesktopFiles | null): DesktopFileItem[] {
  const zoneRank = new Map(partitionCatalog(files).entries.map((zone, index) => [zone.key, index]));
  const prefs = resolveViewPrefs(files);
  const sortBy = prefs.sort_by;
  const desc = isSortDescending(prefs);
  const direction = desc ? -1 : 1;
  return [...(files?.items ?? [])].sort((left, right) => {
    const zoneDiff = (zoneRank.get(left.zone) ?? 99) - (zoneRank.get(right.zone) ?? 99);
    if (zoneDiff !== 0) return zoneDiff;
    if (left.is_dir !== right.is_dir) return left.is_dir ? -1 : 1;
    if (sortBy === "type") {
      const typeDiff = (left.ext || "").toLowerCase().localeCompare((right.ext || "").toLowerCase());
      if (typeDiff !== 0) return typeDiff * direction;
    } else if (sortBy === "date" && left.modified_ms !== right.modified_ms) {
      return (left.modified_ms - right.modified_ms) * direction;
    } else if (sortBy === "name") {
      return compareByName(left, right) * direction;
    }
    return compareByName(left, right);
  });
}

/** 按视图顺序排好的全部桌面项：自动排列优先于手动 item_order。 */
export function orderedItems(files: DesktopFiles | null): DesktopFileItem[] {
  if (resolveViewPrefs(files).auto_arrange) return autoArrangeItems(files);
  const items = files?.items ?? [];
  const rank = new Map<string, number>();
  for (const [index, path] of (files?.item_order ?? []).entries()) {
    rank.set(overrideKey(path), index);
  }
  if (rank.size === 0) return items;
  return items
    .map((item, index) => ({ item, index, rank: rank.get(overrideKey(item.path)) }))
    .sort((left, right) => {
      if (left.rank != null && right.rank != null) return left.rank - right.rank;
      if (left.rank != null) return -1;
      if (right.rank != null) return 1;
      return left.index - right.index;
    })
    .map((entry) => entry.item);
}

export function zoneItems(files: DesktopFiles | null, zone: CabinZone): DesktopFileItem[] {
  return orderedItems(files).filter((item) => item.zone === zone);
}

/** 生成完整排序数组（只含当前存在项，避免废弃路径长期累积）。 */
export function desktopItemOrder(files: DesktopFiles | null): string[] {
  return orderedItems(files).map((item) => overrideKey(item.path));
}

/** 将一组路径移到目标图标前/后，返回新的完整排序数组。 */
export function reorderItemOrder(
  files: DesktopFiles | null,
  paths: string[],
  target: DesktopFileItem,
  placement: DragPlacement,
): string[] {
  const base = desktopItemOrder(files);
  const dragged = new Set(paths.map(overrideKey));
  const targetKey = overrideKey(target.path);
  if (dragged.size === 0 || dragged.has(targetKey)) return base;
  const moving = base.filter((key) => dragged.has(key));
  const remaining = base.filter((key) => !dragged.has(key));
  const targetIndex = remaining.indexOf(targetKey);
  if (targetIndex < 0) return base;
  const insertAt = placement === "after" ? targetIndex + 1 : targetIndex;
  return [...remaining.slice(0, insertAt), ...moving, ...remaining.slice(insertAt)];
}

/** 文件夹落点校验：必须是目录；禁止拖入自身、自己的子目录、已在其中的位置或祖先。 */
export function canMoveIntoFolder(
  paths: string[],
  folder: DesktopFileItem,
): boolean {
  if (!folder.is_dir || paths.length === 0) return false;
  const folderKey = overrideKey(folder.path);
  return paths.every((path) => {
    const key = overrideKey(path);
    if (!key || key === folderKey) return false;
    if (key.startsWith(`${folderKey}\\`)) return false;
    if (folderKey.startsWith(`${key}\\`)) return false;
    return true;
  });
}

/** 根据指针位置计算图标前/后插入位置（网格按中线，行外按上下）。 */
export function placementFromPointer(
  rect: { left: number; top: number; right: number; bottom: number; width: number },
  x: number,
  y: number,
): DragPlacement {
  if (y > rect.bottom) return "after";
  if (y < rect.top) return "before";
  return x < rect.left + rect.width / 2 ? "before" : "after";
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