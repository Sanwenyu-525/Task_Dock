/**
 * A stored author intent is distinct from a note's content. Only absent kind
 * may use the historical display heuristic; unknown values are never coerced
 * into annotation/excerpt or considered eligible for new AI work.
 */
export type AnnotationKind = "annotation" | "excerpt";
export type AnnotationKindClassification =
  | { kind: AnnotationKind; provenance: "explicit" | "legacy" }
  | { kind: null; provenance: "unknown" };

type KindFields = { kind?: unknown; note?: unknown };

export function classifyAnnotationKind(fields: KindFields): AnnotationKindClassification {
  if (fields.kind === "annotation" || fields.kind === "excerpt") {
    return { kind: fields.kind, provenance: "explicit" };
  }
  if (Object.prototype.hasOwnProperty.call(fields, "kind") || typeof fields.note !== "string") {
    return { kind: null, provenance: "unknown" };
  }
  return { kind: fields.note.trim() ? "annotation" : "excerpt", provenance: "legacy" };
}

export function isExplicitAnnotation(fields: KindFields): boolean {
  const classification = classifyAnnotationKind(fields);
  return classification.provenance === "explicit" && classification.kind === "annotation" &&
    typeof fields.note === "string" && fields.note.trim().length > 0;
}
