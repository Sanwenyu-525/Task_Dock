//! 桌面布局写入边界：独立版本票据、旧后端兼容、完整排列前置条件与撤销回执。
import { desktopLayerItemOrderReplace, desktopLayerZoneOverridesReplace, type DesktopFiles, type DesktopLayoutKey, type DesktopOrderIntent } from "../lib/bridge/desktopLayer";
import { hasPartition, partitionCatalog } from "./partitionCatalog";
import { errorMessage } from "../lib/errors";
import { overrideKey } from "./iconSurfaceModel";

type LayoutMessage = "desktopLayer.layout.versionUnavailable" | "desktopLayer.layout.orderIncomplete" |
  "desktopLayer.layout.selectionChanged";
class LayoutWriteBlocked extends Error {
  constructor(readonly messageKey: LayoutMessage) { super(messageKey); }
}

export type DesktopLayoutTicket =
  | { mode: "legacy"; expectedRevision: undefined }
  | { mode: "cas"; expectedRevision: string; contractVersion?: 2; expectedZoneRevision?: string };

export function layoutWriteError(cause: unknown, t: (key: LayoutMessage) => string): string {
  return cause instanceof LayoutWriteBlocked ? t(cause.messageKey) : errorMessage(cause);
}

/** 已知空扫描错误或普通读取 reject 均不是空目录。用本地标记区分缓存与真实 partial。 */
const unavailableSnapshots = new WeakSet<DesktopFiles>();
export function failedDesktopListing(files: DesktopFiles | null): boolean {
  return files !== null && files.items.length === 0 &&
    typeof files.listing_read_errors === "number" && files.listing_read_errors > 0;
}
export function layoutSnapshotUnavailable(files: DesktopFiles | null): boolean {
  return files !== null && (unavailableSnapshots.has(files) || failedDesktopListing(files) || partitionCatalog(files).mode === "invalid");
}
export function unavailableLayoutSnapshot(previous: DesktopFiles | null, failure?: DesktopFiles): DesktopFiles | null {
  const basis = previous ?? failure;
  if (!basis) return null;
  const blocked: DesktopFiles = {
    ...basis,
    listing_complete: false,
    // 普通 IPC 拒绝没有枚举回执，不编造失败数量或截断事实。
    listing_truncated: failure?.listing_truncated,
    listing_read_errors: failure?.listing_read_errors,
    layout_revisions: { zone_overrides: null, item_order: null, view_prefs: null },
  };
  unavailableSnapshots.add(blocked);
  return blocked;
}

/** 无初始快照也不能当作旧后端。只对整个版本对象缺失的真实快照兼容旧协议。 */
export function layoutTicket(files: DesktopFiles | null, key: DesktopLayoutKey): DesktopLayoutTicket {
  if (!files || layoutSnapshotUnavailable(files)) throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
  if (files.layout_revisions === undefined) {
    if (partitionCatalog(files).mode !== "legacy") throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
    // 新的枚举范围字段已经出现但版本对象缺失，不把明显异常的新响应当旧后端。
    if (files.listing_complete !== undefined || files.listing_truncated !== undefined || files.listing_read_errors !== undefined) {
      throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
    }
    return { mode: "legacy", expectedRevision: undefined };
  }
  const revision = files.layout_revisions?.[key];
  if (typeof revision !== "string" || !revision.trim()) {
    throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
  }
  const catalog = partitionCatalog(files);
  if (catalog.mode === "invalid" && key !== "view_prefs") throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
  if (catalog.mode === "v2" && key !== "view_prefs") {
    const expectedZoneRevision = files.layout_revisions?.zone_overrides;
    if (typeof expectedZoneRevision !== "string" || !expectedZoneRevision.trim()) {
      throw new LayoutWriteBlocked("desktopLayer.layout.versionUnavailable");
    }
    return { mode: "cas", expectedRevision: revision, contractVersion: 2, expectedZoneRevision };
  }
  return { mode: "cas", expectedRevision: revision };
}

/** 撤销是对原成功回执版本的写入，不允许把缺失的新 token 降级为旧协议。 */
export function layoutUndoTicket(write: DesktopLayoutTicket, receipt: DesktopFiles, key: DesktopLayoutKey): DesktopLayoutTicket | null {
  try {
    const undo = layoutTicket(receipt, key);
    if (write.mode === "cas" && undo.mode !== "cas") return null;
    if (write.mode === "cas" && write.contractVersion === 2 && (undo.mode !== "cas" || undo.contractVersion !== 2)) return null;
    return undo;
  } catch {
    return null;
  }
}

const LEGACY_ENUM_LIMIT = 200;

/** 只对新后端确认完整的视图生成可覆盖的排序表；旧后端不承诺 CAS / 完整性。 */
export function layoutReorderTicket(files: DesktopFiles | null): DesktopLayoutTicket {
  const ticket = layoutTicket(files, "item_order");
  const listing = files!;
  const hasScope = listing.listing_complete !== undefined || listing.listing_truncated !== undefined ||
    listing.listing_read_errors !== undefined;
  const complete = listing.listing_complete === true && listing.listing_truncated === false &&
    listing.listing_read_errors === 0;
  // Legacy 确实没有这些字段，维持普通小列表；达到旧上限或有未显示的已存排序时不能覆盖。
  const visible = new Set(listing.items.map((item) => overrideKey(item.path)));
  const legacySafe = ticket.mode === "legacy" && !hasScope && listing.items.length < LEGACY_ENUM_LIMIT &&
    (listing.item_order ?? []).every((path) => visible.has(overrideKey(path)));
  if (!complete && !legacySafe) throw new LayoutWriteBlocked("desktopLayer.layout.orderIncomplete");
  return ticket;
}

/** 区域操作可以用部分文件清单，但所有被操作路径必须来自当前所用快照。 */
export function requireLayoutPaths(files: DesktopFiles | null, paths: string[]): void {
  const current = new Set((files?.items ?? []).map((item) => overrideKey(item.path)));
  if (!paths.length || paths.some((path) => !current.has(overrideKey(path)))) {
    throw new LayoutWriteBlocked("desktopLayer.layout.selectionChanged");
  }
}

/** Every zone/order writer, including tidy and undo, goes through the same V2 ticket. */
export function replaceLayoutZones(overrides: Record<string, string>, ticket: DesktopLayoutTicket) {
  return ticket.mode === "cas" && ticket.contractVersion === 2
    ? desktopLayerZoneOverridesReplace(overrides, ticket.expectedRevision, 2)
    : desktopLayerZoneOverridesReplace(overrides, ticket.expectedRevision);
}
export function replaceLayoutOrder(order: string[], ticket: DesktopLayoutTicket, intent: DesktopOrderIntent) {
  return ticket.mode === "cas" && ticket.contractVersion === 2
    ? desktopLayerItemOrderReplace(order, ticket.expectedRevision, intent, 2,
      intent === "reorder" || intent === "restore" ? ticket.expectedZoneRevision : undefined)
    : desktopLayerItemOrderReplace(order, ticket.expectedRevision, intent);
}
export function requireLayoutZone(files: DesktopFiles | null, zone: unknown): void {
  if (!hasPartition(files, zone)) throw new LayoutWriteBlocked("desktopLayer.layout.selectionChanged");
}
