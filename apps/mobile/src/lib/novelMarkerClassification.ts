import type { NovelAnnotationKind } from "./novelAnnotations";

export type SavedNovelMarkerKind = NovelAnnotationKind | "unknown";
export interface NovelMarkerClassification {
  kind: SavedNovelMarkerKind;
  provenance: "explicit" | "legacy" | "unknown";
  label: string;
}

/** Historical note-text inference is presentation evidence only, never a persisted kind. */
export function classifyNovelMarker(record: { kind?: unknown; kindUnverified?: boolean; note?: string | null }): NovelMarkerClassification {
  if (record.kindUnverified || (record.kind !== undefined && record.kind !== "excerpt" && record.kind !== "annotation")) {
    return { kind: "unknown", provenance: "unknown", label: "类型待核对" };
  }
  if (record.kind === "excerpt") return { kind: "excerpt", provenance: "explicit", label: "摘录" };
  if (record.kind === "annotation") return { kind: "annotation", provenance: "explicit", label: "批注" };
  const kind = record.note?.trim() ? "annotation" : "excerpt";
  return { kind, provenance: "legacy", label: kind === "annotation" ? "旧记录（推测批注）" : "旧记录（推测摘录）" };
}

export function novelMarkerTextLabel(record: Parameters<typeof classifyNovelMarker>[0]): string {
  const classification = classifyNovelMarker(record);
  return classification.provenance === "legacy" ? "历史附记" : classification.kind === "unknown" ? "原附带文字" : classification.kind === "annotation" ? "批注内容" : "想法";
}
