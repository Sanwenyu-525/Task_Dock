//! Shared desktop partition authority. Legacy four-zone data stays usable;
//! explicit V2/malformed responses never degrade to legacy write semantics.
import type {
  DesktopBuiltinZone, DesktopFiles, DesktopLayerScene, DesktopPartitionId,
} from "../lib/bridge/desktopLayer";
import type { MessageKey } from "../i18n";

const CUSTOM_ID = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const BUILTIN_IDS = ["dev", "docs", "apps", "inbox"] as const;
const VISIBLE_SCENES = ["daily", "coding", "writing"] as const;
const BUILTIN_LABELS = {
  dev: "desktopLayer.cabin.zone.dev",
  docs: "desktopLayer.cabin.zone.docs",
  apps: "desktopLayer.cabin.zone.apps",
  inbox: "desktopLayer.cabin.zone.inbox",
} as const;
type BuiltinLabel = typeof BUILTIN_LABELS[DesktopBuiltinZone];
export type PartitionEntry =
  | { key: DesktopBuiltinZone; kind: "builtin"; labelKey: BuiltinLabel; name: null; visibleScenes: readonly DesktopLayerScene[] }
  | { key: `custom-${string}`; kind: "custom"; labelKey: null; name: string; visibleScenes: readonly DesktopLayerScene[] };

export function isBuiltinZone(value: unknown): value is DesktopBuiltinZone {
  return typeof value === "string" && (BUILTIN_IDS as readonly string[]).includes(value);
}
export function isCustomZone(value: unknown): value is `custom-${string}` {
  return typeof value === "string" && CUSTOM_ID.test(value);
}
export function isPartitionId(value: unknown): value is DesktopPartitionId {
  return isBuiltinZone(value) || isCustomZone(value);
}

export const BUILTIN_PARTITIONS: readonly PartitionEntry[] = BUILTIN_IDS.map<PartitionEntry>(key => ({
  key, kind: "builtin", labelKey: BUILTIN_LABELS[key], name: null,
  visibleScenes: key === "dev" ? ["daily", "coding"] : key === "docs" ? ["daily", "writing"] : VISIBLE_SCENES,
}));
type Catalog = {
  mode: "legacy" | "v1" | "v2" | "invalid";
  entries: readonly PartitionEntry[];
  supportsMutation: boolean;
};
const LEGACY: Catalog = { mode: "legacy", entries: BUILTIN_PARTITIONS, supportsMutation: false };
const INVALID: Catalog = { mode: "invalid", entries: BUILTIN_PARTITIONS, supportsMutation: false };
function sameScenes(value: unknown, expected: readonly DesktopLayerScene[]): boolean {
  return Array.isArray(value) && value.length === expected.length &&
    expected.every(scene => value.includes(scene));
}
function validCustomScenes(value: unknown): value is DesktopLayerScene[] {
  return Array.isArray(value) && value.includes("daily") && new Set(value).size === value.length &&
    value.every(scene => (VISIBLE_SCENES as readonly unknown[]).includes(scene));
}
function plainMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
export function partitionCatalog(files: DesktopFiles | null): Catalog {
  if (!files || (files.partition_catalog === undefined && files.zone_schema_version === undefined &&
    files.supports_partition_mutation === undefined)) return LEGACY;
  const version = files.zone_schema_version;
  if ((version !== 1 && version !== 2) || typeof files.supports_partition_mutation !== "boolean" ||
      !Array.isArray(files.partition_catalog) || !Array.isArray(files.items) || !plainMap(files.zone_overrides)) return INVALID;
  const entries: PartitionEntry[] = [...BUILTIN_PARTITIONS];
  const ids = new Set<DesktopPartitionId>(BUILTIN_IDS);
  if (files.partition_catalog.length < BUILTIN_PARTITIONS.length) return INVALID;
  for (let index = 0; index < files.partition_catalog.length; index += 1) {
    const row = files.partition_catalog[index];
    if (!row || typeof row !== "object") return INVALID;
    if (index < 4) {
      const builtin = BUILTIN_PARTITIONS[index];
      if (row.id !== builtin.key || row.kind !== "builtin" || row.name !== null ||
          row.label_key !== builtin.labelKey || !sameScenes(row.visible_scenes, builtin.visibleScenes)) return INVALID;
      continue;
    }
    if (version !== 2 || row.kind !== "custom" || !isCustomZone(row.id) || ids.has(row.id) ||
        row.label_key !== null || typeof row.name !== "string" || !row.name.trim() ||
        !validCustomScenes(row.visible_scenes)) return INVALID;
    ids.add(row.id);
    entries.push({ key: row.id, kind: "custom", name: row.name, labelKey: null, visibleScenes: row.visible_scenes });
  }
  if (Object.values(files.zone_overrides).some(zone => !isPartitionId(zone) || !ids.has(zone))) return INVALID;
  if (files.items.some(item => !item || typeof item !== "object" || !ids.has(item.zone) || !isBuiltinZone(item.auto_zone))) return INVALID;
  return { mode: version === 2 ? "v2" : "v1", entries, supportsMutation: files.supports_partition_mutation };
}
export function partitionLabel(entry: PartitionEntry, t: (key: MessageKey) => string): string {
  return entry.kind === "custom" ? entry.name : t(entry.labelKey);
}
export function partitionLabelFor(files: DesktopFiles | null, id: DesktopPartitionId, t: (key: MessageKey) => string): string {
  const entry = partitionCatalog(files).entries.find(row => row.key === id);
  return entry ? partitionLabel(entry, t) : id;
}
export function visiblePartitions(scene: string | null | undefined, entries: readonly PartitionEntry[]): PartitionEntry[] {
  const resolved = scene === "focus" || scene === "coding" || scene === "writing" ? scene : "daily";
  return entries.filter(entry => entry.visibleScenes.includes(resolved));
}
export function hasPartition(files: DesktopFiles | null, value: unknown): value is DesktopPartitionId {
  if (!isPartitionId(value)) return false;
  const catalog = partitionCatalog(files);
  return catalog.mode !== "invalid" && catalog.entries.some(entry => entry.key === value);
}
/** Snapshot-bound, not a visible-file count. Backend deletes all persisted refs under same CAS. */
export function partitionAssignmentCount(files: DesktopFiles, id: DesktopPartitionId): number {
  return Object.values(files.zone_overrides ?? {}).filter(zone => zone === id).length;
}
/** A stale gesture must not be silently rebound to a new V2 layout token. */
export function partitionGestureChanged(before: DesktopFiles | null, after: DesktopFiles | null): boolean {
  const left = partitionCatalog(before).mode;
  const right = partitionCatalog(after).mode;
  if (left === "invalid" || right === "invalid") return true;
  if (left !== "v2" && right !== "v2") return false;
  const zoneRev = before?.layout_revisions?.zone_overrides;
  const orderRev = before?.layout_revisions?.item_order;
  return left !== right || !zoneRev || zoneRev !== after?.layout_revisions?.zone_overrides ||
    !orderRev || orderRev !== after?.layout_revisions?.item_order;
}
