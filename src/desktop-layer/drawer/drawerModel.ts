//! 默认态左侧分区胶囊与快速抽屉的纯函数：分区过滤、预览截断、暂存架预览与文案键。

import type { DesktopFileItem, DesktopFiles } from "../../lib/bridge/desktopLayer";
import type { ShelfItem, ShelfPage } from "../../lib/contracts/models";
import type { CabinZone } from "../cabin/cabinModel";

export type DrawerZone = CabinZone | "shelf";

/** 悬停进入胶囊后弹出抽屉前的停留时间（毫秒，与 AD 方案一致）。 */
export const DRAWER_HOVER_DELAY_MS = 170;
/** 抽屉内最多预览的文件数（四列三行）。 */
export const DRAWER_PREVIEW_LIMIT = 12;
/** 暂存托盘抽屉最多预览的条目数。 */
export const DRAWER_SHELF_LIMIT = 4;

export const DRAWER_ZONES: readonly CabinZone[] = ["dev", "docs", "apps", "inbox"];

const ZONE_SET = new Set<string>(["dev", "docs", "apps", "inbox", "shelf"]);

export function isDrawerZone(value: unknown): value is DrawerZone {
  return typeof value === "string" && ZONE_SET.has(value);
}

export function normalizeDrawerZone(value: unknown): DrawerZone | null {
  return isDrawerZone(value) ? value : null;
}

export interface ZonePreview {
  total: number;
  items: DesktopFileItem[];
  hidden: number;
}

/** 按分区过滤并截取前 limit 项；不排序（沿用舱内一致的桌面文件顺序）。 */
export function zonePreview(
  items: DesktopFileItem[],
  zone: CabinZone,
  limit = DRAWER_PREVIEW_LIMIT,
): ZonePreview {
  const matched = items.filter((item) => item.zone === zone);
  const safeLimit = Math.max(0, limit);
  return {
    total: matched.length,
    items: matched.slice(0, safeLimit),
    hidden: Math.max(0, matched.length - safeLimit),
  };
}

/** 分区胶囊路径：优先用户桌面，其次公共桌面；都没有时返回空串。 */
export function zonePath(files: DesktopFiles | null | undefined): string {
  return files?.user_desktop || files?.public_desktop || "";
}

export interface ShelfPreview {
  total: number;
  items: ShelfItem[];
  hidden: number;
}

export function shelfPreview(shelf: ShelfPage | null | undefined, limit = DRAWER_SHELF_LIMIT): ShelfPreview {
  const items = shelf?.items ?? [];
  const total = shelf?.total ?? items.length;
  const safeLimit = Math.max(0, limit);
  return {
    total,
    items: items.slice(0, safeLimit),
    hidden: Math.max(0, total - Math.min(items.length, safeLimit)),
  };
}

/** 暂存条目的图标类型中文/英文通用文案键（不拆分语言，复用同一键）。 */
export function shelfKindKey(kind: ShelfItem["kind"]): string {
  switch (kind) {
    case "image":
      return "▧";
    case "folder":
      return "▱";
    case "link":
      return "↗";
    case "text":
      return "▤";
    default:
      return "▤";
  }
}