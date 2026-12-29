import { useEffect, useRef, useState } from "react";
import type { MaterialEvidenceCandidate, MaterialEvidencePreview } from "./materialEvidenceIpc";
import { novelMaterialReviewRecord, type MaterialEvidenceReview, type MaterialReviewDecision, type MaterialReviewInput } from "./materialReviewIpc";
import { MATERIAL_DECISION_LABEL, matchesMaterialEvidenceReview } from "./MaterialReviewHistory";
import { errorText } from "./shared";
import { normalizeError } from "../../../lib/errors";

const pendingRequests = new Map<string, MaterialReviewInput>();
const definitive = new Set(["CONFLICT", "VALIDATION_ERROR", "NOT_FOUND", "PERMISSION_DENIED"]);

function matchesReceipt(receipt: MaterialEvidenceReview, input: MaterialReviewInput, preview: MaterialEvidencePreview, item: MaterialEvidenceCandidate) {
  return Number.isSafeInteger(receipt.seq) && receipt.seq > 0 && typeof receipt.createdAt === "string" && !!receipt.createdAt
    && matchesMaterialEvidenceReview(receipt,preview,item) && receipt.id === input.operationId
    && receipt.projectId === input.projectId && receipt.chapterId === input.chapterId && receipt.revisionId === input.revisionId
    && receipt.candidateId === input.candidateId && receipt.contentSha256 === input.expectedContentSha256
    && receipt.targetRevision === input.expectedTargetRevision && receipt.decision === input.decision && receipt.reason === input.reason;
}
type Props = {
  preview: MaterialEvidencePreview;
  item: MaterialEvidenceCandidate;
  stale: boolean;
  archived: boolean;
  onRecorded: () => void;
  onUncertain?: () => void;
  historyRows?: readonly MaterialEvidenceReview[];
  historyChecked?: boolean;
};
export function MaterialReviewAction(props: Props) {
  const key=JSON.stringify([props.preview.projectId,props.preview.chapterId,props.preview.revisionId,props.item.id]);
  return <ScopedMaterialReviewAction key={key} {...props}/>;
}
function ScopedMaterialReviewAction({ preview, item, stale, archived, onRecorded, onUncertain, historyRows, historyChecked = true }: Props) {
  const key = JSON.stringify([preview.projectId, preview.chapterId, preview.revisionId, item.id]);
  const current = useRef({ key, stale, archived });
  current.current = { key, stale, archived };
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const [receipt, setReceipt] = useState<MaterialEvidenceReview>();
  const [feedback, setFeedback] = useState<string>();
  const [pending, setPending] = useState(() => pendingRequests.get(key));
  const historical = historyRows?.find(row=>matchesMaterialEvidenceReview(row,preview,item));
  const recordedDecision = receipt && (!historical || receipt.seq >= historical.seq) ? receipt.decision : historical?.decision;
  useEffect(()=>{
    const original=pendingRequests.get(key);
    if (!original || busyRef.current || !historyRows) return;
    const observed=historyRows.find(row=>matchesReceipt(row,original,preview,item));
    if (!observed) return;
    pendingRequests.delete(key);
    setPending(undefined);setReceipt(observed);setFeedback(undefined);
  },[historyRows,key,preview,item,busy]);

  async function record(decision: MaterialReviewDecision) {
    const previous = pendingRequests.get(key);
    if (archived || busyRef.current) return;
    if (pending && !previous) {
      // Another mounted instance may already have recovered the operation.
      // Never turn an obsolete retry button into a fresh write.
      setPending(undefined);onRecorded();return;
    }
    if (!previous && (!historyChecked || decision === recordedDecision
      || decision === "reviewed" && (stale || item.status !== "candidate"))) return;
    if (previous && previous.decision !== decision) return;
    busyRef.current = true;
    setBusy(true); setFeedback(undefined);
    try {
      const input: MaterialReviewInput = previous ?? {
        operationId: crypto.randomUUID(), projectId: preview.projectId, chapterId: preview.chapterId,
        revisionId: preview.revisionId, expectedContentSha256: preview.contentSha256,
        candidateId: item.id, expectedTargetRevision: item.targetRevision, decision, reason: "",
      };
      pendingRequests.set(key, input);
      setPending(input);
      const result = await novelMaterialReviewRecord(input);
      if (!result || !matchesReceipt(result, input, preview, item)) throw new Error("审查回执范围不一致，保留原操作以便重试");
      pendingRequests.delete(key);
      if (mounted.current && current.current.key === key) {
        setPending(undefined); setReceipt(result); onRecorded();
      }
    } catch (error) {
      // A verified domain rejection means the transaction did not commit.
      // Unknown transport or malformed reply keeps the original operation ID.
      const normalized = normalizeError(error);
      if (!previous && !normalized.legacy && definitive.has(normalized.code)) pendingRequests.delete(key);
      if (mounted.current && current.current.key === key) {
        const unresolved = pendingRequests.get(key);
        setPending(unresolved); setFeedback(errorText(error));
        if (unresolved) onUncertain?.();
      }
    } finally {
      busyRef.current = false;
      if (mounted.current && current.current.key === key) setBusy(false);
    }
  }

  return (
    <>
      <div className="novel-form-actions">
        <button type="button" className="novel-btn-ghost"
          disabled={archived || busy || (pending ? pending.decision !== "reviewed" : !historyChecked || stale || item.status !== "candidate" || recordedDecision === "reviewed")}
          onClick={() => void record("reviewed")}>{pending?.decision === "reviewed" ? "重试核查记录" : "标记已核查提及"}</button>
        <button type="button" className="novel-btn-ghost"
          disabled={archived || busy || (pending ? pending.decision !== "dismissed" : !historyChecked || recordedDecision === "dismissed")}
          onClick={() => void record("dismissed")}>{pending?.decision === "dismissed" ? "重试忽略记录" : "忽略证据"}</button>
      </div>
      {pending && !busy && <p className="novel-rev-meta">上次操作结果待确认；仅重试原操作，不重复创建记录。</p>}
      {recordedDecision && <p role="status">{MATERIAL_DECISION_LABEL[recordedDecision]}，正式资料未修改。</p>}
      {feedback && <p role="alert">{feedback}</p>}
    </>
  );
}

