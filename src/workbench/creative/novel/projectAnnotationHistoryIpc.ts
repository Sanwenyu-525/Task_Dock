import { creativeInvoke } from "../ipc";

type Action = "annotation_handoff" | "annotation_apply";
export type ProjectAnnotationCursor = {
  projectId: string; generation: string; createdAt: string; action: Action; requestId: string;
};
export type ProjectAnnotationHistoryItem = ProjectAnnotationCursor & {
  chapterId: string; annotationId: string; currentGeneration: boolean;
  packageId: string; annotationRevision: number; chapterRevision: number; state: "pending";
  retained?: boolean;
};
export type ProjectAnnotationHistoryPage = {
  protocol: 1; projectId: string; generation: string;
  items: ProjectAnnotationHistoryItem[]; nextCursor: ProjectAnnotationCursor | null;
};

const cursorKeys = ["projectId", "generation", "createdAt", "action", "requestId"];
const itemKeys = [...cursorKeys, "chapterId", "annotationId", "currentGeneration", "packageId",
  "annotationRevision", "chapterRevision", "state"];
const pageKeys = ["protocol", "projectId", "generation", "items", "nextCursor"];
const shape = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
const hash = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) && value !== "00000000-0000-0000-0000-000000000000";
const id = (value: unknown): value is string => typeof value === "string" && value.length > 0 &&
  value.length <= 128 && value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value);
const date = (value: unknown): value is string => typeof value === "string" && value.length <= 80 &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  Number.isFinite(Date.parse(value));
const integer = (value: unknown, min: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= min;
const action = (value: unknown): value is Action => value === "annotation_handoff" || value === "annotation_apply";
const order = (left: ProjectAnnotationCursor, right: ProjectAnnotationCursor) => {
  for (const field of ["createdAt", "action", "requestId"] as const) {
    if (left[field] > right[field]) return 1;
    if (left[field] < right[field]) return -1;
  }
  return 0;
};
function cursorValid(v: unknown, projectId: string, generation: string): v is ProjectAnnotationCursor {
  return shape(v, cursorKeys) && v.projectId === projectId && v.generation === generation &&
    date(v.createdAt) && action(v.action) && uuid(v.requestId);
}
function itemValid(v: unknown, projectId: string, generation: string): v is ProjectAnnotationHistoryItem {
  return (shape(v, itemKeys) || shape(v, [...itemKeys,"retained"]) && typeof v.retained === "boolean") &&
    v.projectId === projectId && hash(v.generation) &&
    v.currentGeneration === (v.generation === generation) && date(v.createdAt) && action(v.action) &&
    uuid(v.requestId) && id(v.chapterId) && uuid(v.annotationId) && hash(v.packageId) &&
    integer(v.annotationRevision, 1) && integer(v.chapterRevision, 0) && v.state === "pending";
}
const invalid = () => new Error("本书待核对历史未取得匹配的只读记录，请刷新首页。");

export async function listProjectAnnotationHistory(projectId: string, cursor: ProjectAnnotationCursor | null):
Promise<ProjectAnnotationHistoryPage> {
  if (!id(projectId) || cursor && (!hash(cursor.generation) || !cursorValid(cursor, projectId, cursor.generation))) {
    throw invalid();
  }
  const raw = await creativeInvoke<unknown>("novel_pending_annotation_history", { projectId, cursor });
  if (!shape(raw, pageKeys) || raw.protocol !== 1 || raw.projectId !== projectId || !hash(raw.generation) ||
    cursor && raw.generation !== cursor.generation || !Array.isArray(raw.items) || raw.items.length > 20 ||
    !raw.items.every(v => itemValid(v, projectId, raw.generation as string))) throw invalid();
  const generation = raw.generation;
  const items = raw.items as ProjectAnnotationHistoryItem[];
  if (new Set(items.map(v => JSON.stringify([v.action, v.requestId]))).size !== items.length ||
    cursor && items.length > 0 && order(items[0], cursor) >= 0 ||
    items.some((v, i) => i > 0 && order(items[i - 1], v) <= 0)) throw invalid();
  const next = raw.nextCursor;
  if (next !== null && (!cursorValid(next, projectId, generation) || items.length !== 20 ||
    order(items[items.length - 1], next) !== 0)) throw invalid();
  return { protocol: 1, projectId, generation, items, nextCursor: next };
}
