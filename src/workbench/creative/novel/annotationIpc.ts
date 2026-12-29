import { creativeInvoke } from "../ipc";

export type AnnotationFields = {
  projectId: string; chapterId: string; paragraphIndex: number;
  excerpt: string; note: string; anchorHash: string | null; chapterHash: string | null; timestamp: number;
  /** Absent on historical rows; preserve unknown future values for read-only display. */
  kind?: unknown;
};
export type AnnotationRow = {
  entity: string; id: string; rev: number; deleted: boolean; fields: AnnotationFields; updated_at: number;
};
export type AnnotationWrite = {
  projectId: string; chapterId: string; id: string; operationId: string;
  baseRevision: number; fields: AnnotationFields; deleted: boolean;
};
/** Positive runtime capability; older hosts do not implement this command. */
export function novelAnnotationKindVersion() {
  return creativeInvoke<number | null>("novel_annotation_kind_version", {});
}
export function novelAnnotationList(projectId: string, chapterId: string) {
  return creativeInvoke<AnnotationRow[]>("novel_annotation_list", { projectId, chapterId });
}
export function novelAnnotationWrite(request: AnnotationWrite) {
  return creativeInvoke<{ ack: string[]; conflicts: { op_id: string; reason: string; server_record?: AnnotationRow | null }[] }>(
    "novel_annotation_write", request);
}
