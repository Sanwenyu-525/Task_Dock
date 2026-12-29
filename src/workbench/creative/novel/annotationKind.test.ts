import { describe, expect, it } from "vitest";
import { classifyAnnotationKind, isExplicitAnnotation } from "./annotationKind";

describe("persisted annotation kind", () => {
  it("keeps explicit excerpt with thoughts and explicit annotation without a note distinct", () => {
    expect(classifyAnnotationKind({ kind: "excerpt", note: "A private thought" })).toEqual({ kind: "excerpt", provenance: "explicit" });
    expect(classifyAnnotationKind({ kind: "annotation", note: "" })).toEqual({ kind: "annotation", provenance: "explicit" });
    expect(isExplicitAnnotation({ kind: "excerpt", note: "A private thought" })).toBe(false);
    expect(isExplicitAnnotation({ kind: "annotation", note: "" })).toBe(false);
    expect(isExplicitAnnotation({ kind: "annotation", note: "  " })).toBe(false);
    expect(isExplicitAnnotation({ kind: "annotation", note: "A specific revision request" })).toBe(true);
  });

  it("legacy classification is only a display heuristic and cannot create new AI work", () => {
    expect(classifyAnnotationKind({ note: "A historical note" })).toEqual({ kind: "annotation", provenance: "legacy" });
    expect(classifyAnnotationKind({ note: "   " })).toEqual({ kind: "excerpt", provenance: "legacy" });
    expect(isExplicitAnnotation({ note: "Looks like a request" })).toBe(false);
  });

  it.each(["future-kind", "", null, 0, undefined, {}])("unknown explicit kind (%s) cannot be inferred from its note", kind => {
    expect(classifyAnnotationKind({ kind, note: "Not evidence of type" })).toEqual({ kind: null, provenance: "unknown" });
    expect(isExplicitAnnotation({ kind, note: "Not evidence of type" })).toBe(false);
  });

  it("malformed historical note is not a plain excerpt", () => {
    expect(classifyAnnotationKind({ note: null })).toEqual({ kind: null, provenance: "unknown" });
    expect(isExplicitAnnotation({ kind: "annotation", note: {} })).toBe(false);
  });
});
