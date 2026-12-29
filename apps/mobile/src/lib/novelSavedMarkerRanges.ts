import {
  annotationMatchesParagraph, findAnnotationRanges, joinSentenceTexts, normalizeAnnotationExcerpt, normalizeParagraphText,
  type NovelAnnotation, type RawTextRange,
} from "./novelAnnotations";
import { classifyNovelMarker, type SavedNovelMarkerKind } from "./novelMarkerClassification";

type SavedKind = SavedNovelMarkerKind;
export type SavedMarkerRange = RawTextRange & { kind: SavedKind };
export interface NovelMarkerChapterContext {
  content: string;
  paragraphIndex: number;
  /** Saved Reader splits LF/CRLF, while the editor/draft normalizes lone CR too. */
  mode: "reader" | "editor";
}
interface SourceParagraph { text: string; start: number }

/** Keep raw UTF-16 offsets; trim exactly as the two existing paragraph splitters do. */
function sourceParagraphAt(context: NovelMarkerChapterContext, mode: NovelMarkerChapterContext["mode"]): SourceParagraph | null {
  const delimiters = mode === "reader" ? /\r?\n+/g : /\r\n?|\n/g;
  let start = 0, index = 0;
  const inspect = (end: number): SourceParagraph | null => {
    const raw = context.content.slice(start, end);
    const text = raw.trim();
    if (!text) return null;
    const matches = index++ === context.paragraphIndex;
    return matches ? { text, start: start + raw.length - raw.trimStart().length } : null;
  };
  for (const delimiter of context.content.matchAll(delimiters)) {
    const end = delimiter.index!;
    const found = inspect(end);
    if (found) return found;
    start = end + delimiter[0].length;
  }
  return inspect(context.content.length);
}

interface ParagraphProof { current: SourceParagraph; alternate: SourceParagraph | null }
function paragraphProof(paragraph: string, context?: NovelMarkerChapterContext): ParagraphProof | null | undefined {
  if (!context) return undefined;
  if (!Number.isInteger(context.paragraphIndex) || context.paragraphIndex < 0 ||
      (context.mode !== "reader" && context.mode !== "editor")) return null;
  const current = sourceParagraphAt(context, context.mode);
  if (!current || current.text !== paragraph) return null;
  // LF and CRLF yield identical nonempty paragraph boundaries. Only a lone CR
  // can produce a different physical target at the same stored paragraph index.
  const alternate = /\r(?!\n)/.test(context.content)
    ? sourceParagraphAt(context, context.mode === "reader" ? "editor" : "reader") : null;
  return { current, alternate };
}

// Old snapshots have no exact offsets. A repeated occurrence or a legacy
// reconstructed sentence range that cannot prove the original text is not a
// visual anchor. Keep the record; only suppress the uncertain inline mark.
function uniqueParagraphRanges(annotation: NovelAnnotation, paragraph: string): RawTextRange[] {
  if (annotation.conflict?.localDeleted) return [];
  const target = normalizeAnnotationExcerpt(annotation.excerpt);
  const text = normalizeParagraphText(paragraph);
  if (!target || !text) return [];
  const ranges = findAnnotationRanges(annotation, paragraph);
  const slices = ranges.map((range) => normalizeParagraphText(paragraph.slice(range.start, range.end)));
  if (!slices.length) return [];
  if (slices.some((slice) => !slice || text.indexOf(slice) < 0 || text.indexOf(slice) !== text.lastIndexOf(slice))) return [];
  // Do not paint the unselected tail of an old truncated, non-contiguous excerpt.
  if (joinSentenceTexts(slices, null, 0) !== target) return [];
  return ranges;
}

function rangesWithProof(annotation: NovelAnnotation, paragraph: string, proof: ParagraphProof | null | undefined): RawTextRange[] {
  if (proof === null) return [];
  const ranges = uniqueParagraphRanges(annotation, paragraph);
  if (!ranges.length || !proof?.alternate) return ranges;
  const alternate = proof.alternate;
  if (!annotationMatchesParagraph(annotation, alternate.text)) return ranges;
  const other = uniqueParagraphRanges(annotation, alternate.text);
  // No client-origin tag is persisted. Only paint when both possible matches
  // resolve to the exact same raw chapter spans, never rebind to the other side.
  const same = other.length === ranges.length && ranges.every((range, i) =>
    proof.current.start + range.start === alternate.start + other[i].start &&
    proof.current.start + range.end === alternate.start + other[i].end);
  return same ? ranges : [];
}

export function visibleSavedNovelMarkerRanges(
  annotation: NovelAnnotation, paragraph: string, context?: NovelMarkerChapterContext,
): RawTextRange[] {
  return rangesWithProof(annotation, paragraph, paragraphProof(paragraph, context));
}

export function summarizeSavedNovelMarkers(
  annotations: readonly NovelAnnotation[], paragraph: string, context?: NovelMarkerChapterContext,
) {
  const records = annotations.filter((record) => !record.conflict?.localDeleted);
  const proof = records.length ? paragraphProof(paragraph, context) : undefined;
  const ranges: SavedMarkerRange[] = [];
  let excerptCount = 0, annotationCount = 0, legacyCount = 0, unknownCount = 0, unlocatedCount = 0;
  const classes = records.map(classifyNovelMarker);
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    const { kind, provenance } = classes[index];
    if (provenance === "legacy") legacyCount++;
    else if (provenance === "unknown") unknownCount++;
    else if (kind === "annotation") annotationCount++;
    else excerptCount++;
    const located = rangesWithProof(record, paragraph, proof);
    if (!located.length) unlocatedCount++;
    ranges.push(...located.map((range) => ({ ...range, kind })));
  }
  const label = [
    excerptCount ? `${excerptCount} 条摘录` : "",
    annotationCount ? `${annotationCount} 条批注` : "",
    legacyCount ? `${legacyCount} 条历史记录（类型推测）` : "",
    unknownCount ? `${unknownCount} 条类型待核对` : "",
    unlocatedCount ? `${unlocatedCount} 条原文定位待核对` : "",
  ].filter(Boolean).join(" · ");
  const single = records.length === 1 ? classes[0] : null;
  const noteBarText = records.length > 1 || unlocatedCount
    ? label : single?.provenance === "explicit" ? records[0].note.trim()
      : single ? [single.label, records[0].note.trim()].filter(Boolean).join(" · ") : "";
  // Ambiguous type never receives the stronger explicit colors. Legacy one-row
  // notes retain their inferred tone, accompanied by an explicit history label.
  const noteKind: SavedKind = classes.some(item=>item.kind==="annotation") ? "annotation"
    : classes.some(item=>item.kind==="excerpt") ? "excerpt" : "unknown";
  const rangeKind: SavedKind = ranges.some(item=>item.kind==="annotation") ? "annotation"
    : ranges.some(item=>item.kind==="excerpt") ? "excerpt" : "unknown";
  return { ranges, excerptCount, annotationCount, legacyCount, unknownCount, unlocatedCount, label, noteBarText, noteKind, rangeKind, single };
}

/** The ephemeral selection wins while active, then the exact saved marks reappear.
 * In overlapping saved regions amber annotation takes visual priority; both
 * records remain counted and separately accessible in the list.
 */
export function buildNovelMarkerSegments(
  text: string, ranges: readonly SavedMarkerRange[], selection: RawTextRange | null,
): Array<{ text: string; kind: SavedKind | "selection" | null }> {
  if (!text.length) return [];
  const marks = new Uint8Array(text.length);
  const apply = (range: RawTextRange, mark: number) => {
    for (let i = Math.max(0, range.start); i < Math.min(text.length, range.end); i++) {
      marks[i] = Math.max(marks[i], mark);
    }
  };
  for (const range of ranges) apply(range, range.kind === "annotation" ? 3 : range.kind === "excerpt" ? 2 : 1);
  if (selection) apply(selection, 4);
  const kindOf = (mark: number) => mark === 4 ? "selection" : mark === 3 ? "annotation" : mark === 2 ? "excerpt" : mark === 1 ? "unknown" : null;
  const segments: Array<{ text: string; kind: SavedKind | "selection" | null }> = [];
  let start = 0;
  for (let i = 1; i <= text.length; i++) {
    if (i === text.length || marks[i] !== marks[start]) {
      segments.push({ text: text.slice(start, i), kind: kindOf(marks[start]) });
      start = i;
    }
  }
  return segments;
}
