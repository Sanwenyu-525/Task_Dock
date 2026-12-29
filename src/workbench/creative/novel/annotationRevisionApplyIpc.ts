import { creativeInvoke } from "../ipc";

export type AnnotationRevisionProposal = {
  packageId: string; projectId: string; chapterId: string; annotationId: string;
  annotationRevision: number; chapterRevision: number; chapterSha256: string;
  byteStart: number; byteEnd: number; before: string; after: string; reason: string;
  status: "external_proposal_needs_author_review";
};
export type AnnotationApplySource = { kind: "manual_import"; proposalJson: string } | { kind: "agent_response"; responseId: string };
export type AnnotationApplyPreviewRequest = {
  projectId: string; chapterId: string; annotationId: string;
  expectedAnnotationRevision: number; editorChapterSha256: string; source: AnnotationApplySource;
};
export type AnnotationApplyPreview = { proposal: AnnotationRevisionProposal; previewDigest: string };
export type AnnotationApplyRequest = {
  preview: AnnotationApplyPreviewRequest; packageId: string; previewDigest: string; operationId: string;
};
export type AnnotationApplyReceipt = {
  operationId: string; packageId: string; projectId: string; chapterId: string; annotationId: string;
  annotationRevision: number; chapterRevisionBefore: number; chapterSha256Before: string; previewDigest: string;
  source: AnnotationApplySource["kind"]; responseId: string | null; preSnapshotId: string;
  chapterRevisionAfter: number; chapterSha256After: string; appliedAt: string;
  replayed: boolean; epochChanged: boolean; snapshotAvailable: boolean;
};
export type AnnotationApplyIntent = {
  request: AnnotationApplyRequest; proposal: AnnotationRevisionProposal; capturedDraft: string;
  journal?: { generation:string; digest:string };
};
/** Private metadata only; retaining this lookup never retains proposal text or raw draft. */
export type AnnotationApplyReceiptLookup = Pick<AnnotationApplyReceipt, "operationId" | "packageId" | "projectId" | "chapterId" | "annotationId"
  | "annotationRevision" | "chapterRevisionBefore" | "chapterSha256Before" | "previewDigest" | "source" | "responseId">;
export type AnnotationApplyOutcome =
  | { status: "committed"; receipt: AnnotationApplyReceipt; editorUpdated: boolean }
  | { status: "unknown"; message: string }
  | { status: "rejected"; message: string }; // only when definitely not submitted/committed, not a missing receipt
/** Exact confirmed observation from the editor-level receipt check; metadata only. */
export type AnnotationApplyObservation = Extract<AnnotationApplyOutcome, { status: "committed" }>;
/** Parent editor owns the clean-source/lease/save guards and actual commit/readback. */
export type AnnotationApplyHandler = (intent: AnnotationApplyIntent) => Promise<AnnotationApplyOutcome>;
export type AnnotationApplyReceiptHandler = (lookup: AnnotationApplyReceiptLookup) => Promise<AnnotationApplyOutcome>;

const sha = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
const uuid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);

export async function previewAnnotationApply(request: AnnotationApplyPreviewRequest): Promise<AnnotationApplyPreview> {
  const result = await creativeInvoke<AnnotationApplyPreview>("novel_annotation_revision_apply_preview", { request });
  const p = result?.proposal;
  if (!p || !sha(result.previewDigest) || !sha(p.packageId) || !sha(p.chapterSha256)
    || p.projectId !== request.projectId || p.chapterId !== request.chapterId || p.annotationId !== request.annotationId
    || p.annotationRevision !== request.expectedAnnotationRevision || !Number.isSafeInteger(p.chapterRevision) || p.chapterRevision < 0
    || !Number.isSafeInteger(p.byteStart) || !Number.isSafeInteger(p.byteEnd) || p.byteStart < 0 || p.byteEnd <= p.byteStart
    || typeof p.before !== "string" || !p.before || typeof p.after !== "string" || !p.after.trim() || p.after === p.before
    || typeof p.reason !== "string" || !p.reason.trim() || p.status !== "external_proposal_needs_author_review") {
    throw new Error("修改建议采纳预览范围或校验值不匹配");
  }
  return result;
}

/** Operation stored by caller until known result; lost replies must not become a new write. */
export function createAnnotationApplyIntent(request: AnnotationApplyPreviewRequest, checked: AnnotationApplyPreview,
    capturedDraft: string, operationId: string | undefined = globalThis.crypto?.randomUUID?.()): AnnotationApplyIntent {
  if (!uuid(operationId)) throw new Error("当前环境无法生成安全采纳操作标识");
  return { request: { preview: request, packageId: checked.proposal.packageId, previewDigest: checked.previewDigest, operationId },
    proposal: checked.proposal, capturedDraft };
}

export function annotationApplyReceiptLookup(intent: AnnotationApplyIntent): AnnotationApplyReceiptLookup {
  const { request, proposal } = intent, p = request.preview;
  return { operationId: request.operationId, packageId: request.packageId, projectId: p.projectId, chapterId: p.chapterId,
    annotationId: p.annotationId, annotationRevision: p.expectedAnnotationRevision, chapterRevisionBefore: proposal.chapterRevision,
    chapterSha256Before: proposal.chapterSha256, previewDigest: request.previewDigest, source: p.source.kind,
    responseId: p.source.kind === "agent_response" ? p.source.responseId : null };
}
/** A lost acknowledgement may be retried only from the same independently rechecked preview.
 * The backend digest covers source input, editor hash, persisted proposal and restore epoch. */
export function matchesPendingAnnotationApplyPreview(expected: AnnotationApplyReceiptLookup,
    request: AnnotationApplyPreviewRequest, checked: AnnotationApplyPreview): boolean {
  const p = checked.proposal;
  return expected.projectId === request.projectId && expected.chapterId === request.chapterId
    && expected.annotationId === request.annotationId && expected.annotationRevision === request.expectedAnnotationRevision
    && expected.source === request.source.kind
    && expected.responseId === (request.source.kind === "agent_response" ? request.source.responseId : null)
    && expected.packageId === p.packageId && expected.previewDigest === checked.previewDigest
    && expected.chapterRevisionBefore === p.chapterRevision && expected.chapterSha256Before === p.chapterSha256;
}

export function isAnnotationApplyReceipt(receipt: unknown, expected: AnnotationApplyIntent | AnnotationApplyReceiptLookup, allowReplayOperation = false): receipt is AnnotationApplyReceipt {
  if (!receipt || typeof receipt !== "object") return false;
  const r = receipt as AnnotationApplyReceipt;
  const p = "request" in expected ? annotationApplyReceiptLookup(expected) : expected;
  return uuid(r.operationId) && (r.operationId === p.operationId || (allowReplayOperation && r.replayed === true))
    && r.projectId === p.projectId && r.chapterId === p.chapterId && r.annotationId === p.annotationId
    && r.annotationRevision === p.annotationRevision && r.packageId === p.packageId && r.previewDigest === p.previewDigest
    && r.chapterRevisionBefore === p.chapterRevisionBefore && r.chapterSha256Before === p.chapterSha256Before
    && r.source === p.source && r.responseId === p.responseId
    && uuid(r.preSnapshotId) && Number.isSafeInteger(r.chapterRevisionAfter) && r.chapterRevisionAfter > r.chapterRevisionBefore
    && sha(r.chapterSha256After) && r.chapterSha256After !== r.chapterSha256Before && typeof r.appliedAt === "string" && !!r.appliedAt
    && typeof r.replayed === "boolean" && typeof r.snapshotAvailable === "boolean" && typeof r.epochChanged === "boolean";
}

export async function applyAnnotationRevision(intent: AnnotationApplyIntent): Promise<AnnotationApplyReceipt> {
  if(!intent.journal || !sha(intent.journal.generation) || !sha(intent.journal.digest))
    throw new Error("缺少当前原操作记录，未提交采纳。");
  const receipt = await creativeInvoke<AnnotationApplyReceipt>("novel_annotation_revision_apply", { request: intent.request, journal:intent.journal });
  if (!isAnnotationApplyReceipt(receipt, intent)) throw new Error("采纳回执与确认的修改建议不匹配");
  return receipt;
}

/** In an uncertain commit, a same-package receipt for another operation must not be called ours. */
export async function readAnnotationApplyReceipt(expected: AnnotationApplyIntent | AnnotationApplyReceiptLookup): Promise<AnnotationApplyReceipt | null> {
  const lookup = "request" in expected ? annotationApplyReceiptLookup(expected) : expected;
  const { projectId, chapterId, annotationId, packageId } = lookup;
  const receipt = await creativeInvoke<AnnotationApplyReceipt | null>("novel_annotation_revision_apply_receipt", { projectId, chapterId, annotationId, packageId });
  return isAnnotationApplyReceipt(receipt, lookup) ? receipt : null;
}
/** A missing or mismatched receipt is never evidence of no commit. */
export async function checkAnnotationApplyReceipt(lookup: AnnotationApplyReceiptLookup, onCheck?: AnnotationApplyReceiptHandler): Promise<AnnotationApplyOutcome> {
  if (onCheck) return onCheck(lookup);
  const receipt = await readAnnotationApplyReceipt(lookup);
  return receipt ? { status: "committed", receipt, editorUpdated: false }
    : { status: "unknown", message: "尚未确认本次采纳回执，不能认定未提交。" };
}

export type AnnotationAdoptionStatus = {
  annotationId: string; annotationRevision: number; currentAnnotationRevision: number;
  appliedAt: string; status: "applied_current" | "historical" | "snapshot_unverified"; snapshotAvailable: boolean;
};
export type AnnotationAdoptionList = {
  projectId: string; chapterId: string; editorChapterSha256: string;
  entries: AnnotationAdoptionStatus[]; truncated: boolean;
};
/** Author-only read of existing receipt metadata, never a resolved annotation. */
export async function readAnnotationAdoptionList(projectId:string,chapterId:string,editorChapterSha256:string):Promise<AnnotationAdoptionList>{
  const result=await creativeInvoke<AnnotationAdoptionList>("novel_annotation_revision_adoption_list",{projectId,chapterId,editorChapterSha256});
  const ids=new Set<string>();
  if(!result || result.projectId!==projectId || result.chapterId!==chapterId || result.editorChapterSha256!==editorChapterSha256 ||
    typeof result.truncated!=="boolean" || !Array.isArray(result.entries) || result.entries.length>200 ||
    result.entries.some(entry=>{
      if(!entry || !uuid(entry.annotationId) || ids.has(entry.annotationId) ||
        !Number.isSafeInteger(entry.annotationRevision) || entry.annotationRevision<=0 ||
        !Number.isSafeInteger(entry.currentAnnotationRevision) || entry.currentAnnotationRevision<=0 ||
        typeof entry.appliedAt!=="string" || !entry.appliedAt || typeof entry.snapshotAvailable!=="boolean" ||
        !["applied_current","historical","snapshot_unverified"].includes(entry.status) ||
        (entry.status==="applied_current" && (!entry.snapshotAvailable || entry.annotationRevision!==entry.currentAnnotationRevision)) ||
        (entry.status==="snapshot_unverified" && (entry.snapshotAvailable || entry.annotationRevision!==entry.currentAnnotationRevision)))return true;
      ids.add(entry.annotationId);return false;
    }))throw new Error("批注采纳记录范围或状态无法核对");
  return result;
}
