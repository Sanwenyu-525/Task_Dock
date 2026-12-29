import { useEffect, useRef, useState } from "react";
import { ClipboardCheck } from "lucide-react";
import StatusBadge from "../../../components/ui/StatusBadge";
import { creativeInvoke } from "../ipc";
import { prepareAnnotationHistory, reconcileDispatched, rememberApplyJournal, originalApplyGuard, retainOriginalApply,
  originalApplyWasRetained, subscribeAnnotationHistory } from "./annotationPendingHistory";
import { copyText } from "../../../lib/clipboard";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";
import { isExplicitAnnotation } from "./annotationKind";
import { errorText } from "./shared";
import { annotationApplyReceiptLookup, checkAnnotationApplyReceipt, createAnnotationApplyIntent, isAnnotationApplyReceipt, matchesPendingAnnotationApplyPreview, previewAnnotationApply,
  type AnnotationApplyHandler, type AnnotationApplyOutcome, type AnnotationApplyReceiptHandler, type AnnotationApplyReceiptLookup,
  type AnnotationApplyPreviewRequest, type AnnotationRevisionProposal, type AnnotationApplyObservation } from "./annotationRevisionApplyIpc";

type Props = { projectId: string; chapterId: string; row: AnnotationRow; draft: string; disabled?: boolean; visible: boolean; kindCapability?: boolean; onApply?: AnnotationApplyHandler; onCheckApplyReceipt?: AnnotationApplyReceiptHandler; observedReceipt?: AnnotationApplyObservation };
type Receipt = {
  id: string; requestId: string; handoffId: string; projectId: string; chapterId: string;
  annotationId: string; annotationRevision: number; packageId: string; chapterRevision: number;
  chapterSha256: string; targetAgentId: string; receivedAt: string; status: "recorded" | "stale";
};
type Verified = { id: string; proposal: AnnotationRevisionProposal; request?: AnnotationApplyPreviewRequest; previewDigest?: string };

const POLL_MS = 5000;

async function hashDraft(value: string) {
  if (!globalThis.crypto?.subtle) throw new Error("当前环境无法校验正文指纹");
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
    byte => byte.toString(16).padStart(2, "0")).join("");
}

export function AnnotationRevisionResponsePanel(props: Props) {
  const scope = JSON.stringify([props.projectId, props.chapterId, props.row.id]);
  return <ResponseScope key={scope} {...props} />;
}
function ResponseScope(props: Props) {
  const [pending,setPending]=useState<AnnotationApplyReceiptLookup>();
  const pendingRef=useRef<AnnotationApplyReceiptLookup | undefined>(undefined);
  const [pendingBusy,setPendingBusy]=useState(false);
  const [pendingMessage,setPendingMessage]=useState("");
  const [retainedMessage,setRetainedMessage]=useState("");
  const [retentionVersion,setRetentionVersion]=useState(0);
  const [settledPackage,setSettledPackage]=useState<string>();
  const pendingDecision=useRef(false);
  const alive=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  function start(lookup:AnnotationApplyReceiptLookup) {
    pendingRef.current=lookup;setPending(lookup);setPendingBusy(true);setPendingMessage("");setRetainedMessage("");
  }
  function settle(lookup:AnnotationApplyReceiptLookup,outcome:AnnotationApplyOutcome,allowReplay:boolean,wasPending:boolean) {
    if(!alive.current || pendingRef.current?.operationId!==lookup.operationId)return;
    setPendingBusy(false);
    if(outcome.status==="unknown" || outcome.status==="rejected") {
      if(outcome.status==="rejected" && allowReplay && !wasPending){pendingRef.current=undefined;setPending(undefined);}
      setPendingMessage(outcome.message);return;
    }
    if(!isAnnotationApplyReceipt(outcome.receipt,lookup,allowReplay)) {
      setPendingMessage("采纳回执与已核对建议不匹配，仍待确认。");return;
    }
    pendingRef.current=undefined;setPending(undefined);setSettledPackage(lookup.packageId);
    setPendingMessage(outcome.receipt.epochChanged?"这是恢复前的历史采纳回执，当前正文未更新。"
      :!outcome.receipt.snapshotAvailable?"采纳回执存在，但原稿快照未通过校验；请检查备份。"
      :!outcome.editorUpdated?"采纳已记录，请刷新正文核对。":"");
  }
  useEffect(()=>{
    const lookup=pendingRef.current;
    if(!lookup || !props.observedReceipt || !isAnnotationApplyReceipt(props.observedReceipt.receipt,lookup))return;
    settle(lookup,props.observedReceipt,false,true);
  },[props.observedReceipt]);
  useEffect(()=>{
    if(!pending || pendingBusy || !props.visible)return;
    let active=true,seq=0;
    const load=()=>{
      const ticket=++seq;
      void originalApplyWasRetained(pending).then(retained=>{
        if(active && ticket===seq && retained && pendingRef.current?.operationId===pending.operationId){
          pendingRef.current=undefined;setPending(undefined);setRetentionVersion(version=>version+1);
          setPendingMessage("");setRetainedMessage("原采纳仍待核对，已保留。可核对其他证据包。");
        }
      }).catch(()=>{/* Failed read keeps the original request pending. */});
    };
    const unsubscribe=subscribeAnnotationHistory(load);load();
    return ()=>{active=false;unsubscribe();};
  },[pending,pendingBusy,props.visible]);
  async function checkReceipt() {
    const lookup=pendingRef.current;
    if(!lookup || pendingBusy || pendingDecision.current || !props.visible)return;
    pendingDecision.current=true;
    setPendingBusy(true);setPendingMessage("");
    try{settle(lookup,await checkAnnotationApplyReceipt(lookup,props.onCheckApplyReceipt),false,true);}
    catch(err){settle(lookup,{status:"unknown",message:errorText(err)},false,true);}
    finally{pendingDecision.current=false;}
  }
  async function retainPending() {
    const lookup=pendingRef.current;
    if(!lookup || pendingBusy || pendingDecision.current || !props.visible || props.disabled || props.row.deleted || props.kindCapability!==true)return;
    pendingDecision.current=true;
    setPendingBusy(true);setPendingMessage("");
    try {
      await retainOriginalApply(lookup);
      if(!alive.current || pendingRef.current?.operationId!==lookup.operationId)return;
      pendingRef.current=undefined;setPending(undefined);setRetentionVersion(version=>version+1);
      setRetainedMessage("原采纳仍待核对，已保留。可核对其他证据包。");
    }catch(err){if(alive.current && pendingRef.current?.operationId===lookup.operationId)setPendingMessage(errorText(err));}
    finally{pendingDecision.current=false;if(alive.current)setPendingBusy(false);}
  }
  const generation = useRef({ draft: props.draft, version: 0 });
  if (generation.current.draft !== props.draft) {
    generation.current = { draft: props.draft, version: generation.current.version + 1 };
  }
  const key = JSON.stringify([props.row.rev, generation.current.version,retentionVersion]);
  return <>
    <ScopedResponsePanel key={key} {...props} pending={pending} pendingBusy={pendingBusy} settledPackage={settledPackage} onPendingStart={start} onPendingOutcome={settle}/>
    {props.visible && pending && <div className="novel-form novel-annotation-revision-inline">
      <p role="status" className="novel-meta">采纳结果待核对，不代表未提交。</p>
      <button type="button" className="btn ghost sm" disabled={pendingBusy} onClick={()=>void checkReceipt()}>核对回执</button>
      <button type="button" className="btn ghost sm" disabled={pendingBusy || props.disabled || props.row.deleted || props.kindCapability!==true}
        onClick={()=>void retainPending()}>保留旧采纳，允许其他证据包</button>
    </div>}
    {props.visible && pendingMessage && <p role="alert">{pendingMessage}</p>}
    {props.visible && retainedMessage && <p role="status" className="novel-meta">{retainedMessage}</p>}
  </>;
}
type ScopedProps=Props & {pending?:AnnotationApplyReceiptLookup;pendingBusy:boolean;settledPackage?:string;
  onPendingStart:(lookup:AnnotationApplyReceiptLookup)=>void;
  onPendingOutcome:(lookup:AnnotationApplyReceiptLookup,outcome:AnnotationApplyOutcome,allowReplay:boolean,wasPending:boolean)=>void};
function ScopedResponsePanel({ projectId, chapterId, row, draft, disabled, visible, kindCapability, onApply, pending, pendingBusy, settledPackage, onPendingStart, onPendingOutcome }: ScopedProps) {
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [preview, setPreview] = useState<Verified>();

  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const epoch = useRef(0);
  const active = useRef(false);
  const runningAction = useRef(false);
  const editorHash = useRef<Promise<string> | undefined>(undefined);
  const currentReceipts = useRef<Receipt[]>([]);
  // A metadata-only history read does not authorize evidence preview or adoption.
  // Keep old receipts inspectable even when the current record is not an explicit annotation.
  const inspectable = visible && !disabled && !row.deleted;
  const eligible = inspectable && kindCapability === true && !!row.fields.anchorHash && !!row.fields.chapterHash && isExplicitAnnotation(row.fields);
  const canInspect = useRef(inspectable);
  canInspect.current = inspectable;
  const canUse = useRef(eligible);
  canUse.current = eligible;
  const annotationId = row.id;
  const annotationRevision = row.rev;
  const excerpt = row.fields.excerpt;

  useEffect(() => {
    let alive = true;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const clearTimer = () => { if (timer !== undefined) clearTimeout(timer); timer = undefined; };
    const clear = () => {
      currentReceipts.current = [];
      setReceipts([]); setPreview(undefined); setCopied(false); setActionError(""); setError("");
    };
    const focused = () => inspectable && !document.hidden && document.hasFocus();
    const stillCurrent = (captured: number) => alive && active.current && canInspect.current && epoch.current === captured && focused();
    async function fetchReceipts() {
      if (!active.current || !focused() || inFlight) return;
      inFlight = true;
      const captured = epoch.current;
      try {
        editorHash.current ??= hashDraft(draft);
        const editorChapterSha256 = await editorHash.current;
        if (!stillCurrent(captured)) return;
        const rows = await creativeInvoke<Receipt[]>("novel_annotation_revision_response_list", {
          projectId, chapterId, annotationId, expectedAnnotationRevision: annotationRevision, editorChapterSha256,
        });
        if (!stillCurrent(captured)) return;
        if (!Array.isArray(rows) || rows.some(item => !item || item.projectId !== projectId || item.chapterId !== chapterId
          || item.annotationId !== annotationId || !item.id
          || !["recorded", "stale"].includes(item.status)
          || (item.status === "recorded" && item.annotationRevision !== annotationRevision))) {
          throw new Error("修改建议回执范围不匹配");
        }
        currentReceipts.current = rows;
        setReceipts(rows);
        setPreview(old => old && rows.some(item => item.id === old.id && item.status === "recorded") ? old : undefined);
        setError("");
      } catch (err) {
        if (stillCurrent(captured)) {
          clear();
          setError(errorText(err));
        }
      } finally {
        inFlight = false;
        // Resume immediately after a visibility-cycle change; never overlap polls.
        if (alive && active.current && focused()) {
          clearTimer();
          timer = setTimeout(() => void fetchReceipts(), captured === epoch.current ? POLL_MS : 0);
        }
      }
    }
    function syncVisibility() {
      const next = focused();
      if (active.current === next) return;
      active.current = next; epoch.current += 1; clearTimer();
      if (next) void fetchReceipts();
      else clear();
    }
    // Changing eligibility invalidates any old verified suggestion even if the row ID
    // and revision are unchanged (for example after a different host read).
    clear();
    if (inspectable) {
      document.addEventListener("visibilitychange", syncVisibility);
      window.addEventListener("focus", syncVisibility);
      window.addEventListener("blur", syncVisibility);
      syncVisibility();
    }
    return () => {
      alive = false; active.current = false; epoch.current += 1; clearTimer();
      document.removeEventListener("visibilitychange", syncVisibility);
      window.removeEventListener("focus", syncVisibility);
      window.removeEventListener("blur", syncVisibility);
    };
  }, [inspectable, eligible, projectId, chapterId, annotationId, annotationRevision, draft]);

  // If the original preview was invalidated by focus, visibility or a poll,
  // users can explicitly recheck only the same response; never a different proposal.
  const currentPending = useRef(pending); currentPending.current = pending;
  const matchesPendingResponse = (receipt: Receipt) => !!pending && pending.source === "agent_response"
    && pending.responseId === receipt.id && pending.packageId === receipt.packageId
    && pending.annotationRevision === receipt.annotationRevision
    && pending.chapterRevisionBefore === receipt.chapterRevision && pending.chapterSha256Before === receipt.chapterSha256;

  async function verify(receipt: Receipt, copy = false) {
    if (!eligible || !active.current || runningAction.current || pendingBusy || (pending && (copy || !onApply || !matchesPendingResponse(receipt))) || receipt.status !== "recorded"
      || !currentReceipts.current.some(item => item.id === receipt.id && item.status === "recorded")) return;
    runningAction.current = true; setBusy(true); setActionError(""); setCopied(false); setPreview(undefined);
    const captured = epoch.current;
    const stillCurrent = () => active.current && canUse.current && epoch.current === captured
      && !document.hidden && document.hasFocus() && currentPending.current?.operationId === pending?.operationId
      && currentReceipts.current.some(item => item.id === receipt.id && item.status === "recorded");
    try {
      editorHash.current ??= hashDraft(draft);
      const editorChapterSha256 = await editorHash.current;
      if (!stillCurrent()) return;
      if (await novelAnnotationKindVersion() !== 2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if (!stillCurrent()) return;
      const base = { projectId, chapterId, annotationId, expectedAnnotationRevision: annotationRevision, editorChapterSha256 };
      let verified: Verified;
      if (onApply) {
        const request: AnnotationApplyPreviewRequest = { ...base, source: { kind: "agent_response", responseId: receipt.id } };
        const result = await previewAnnotationApply(request);
        verified = { id: receipt.id, proposal: result.proposal, request, previewDigest: result.previewDigest };
      } else {
        const proposal = await creativeInvoke<AnnotationRevisionProposal>("novel_annotation_revision_response_preview", { ...base, responseId: receipt.id });
        verified = { id: receipt.id, proposal };
      }
      const proposal = verified.proposal;
      if (!stillCurrent()) return;
      if (!proposal || proposal.projectId !== projectId || proposal.chapterId !== chapterId
        || proposal.annotationId !== annotationId || proposal.annotationRevision !== annotationRevision
        || proposal.packageId !== receipt.packageId || proposal.chapterRevision !== receipt.chapterRevision
        || proposal.chapterSha256 !== receipt.chapterSha256 || proposal.before !== excerpt
        || !proposal.after.trim() || proposal.status !== "external_proposal_needs_author_review") {
        throw new Error("修改建议与当前原文不匹配");
      }
      if (pending && (!verified.request || !verified.previewDigest ||
        !matchesPendingAnnotationApplyPreview(pending,verified.request,{proposal,previewDigest:verified.previewDigest}))) {
        throw new Error("原修改建议或正文版本已变化，不能重试采纳；请继续核对原回执。");
      }
      setPreview(verified);
      if (copy) {
        if (!await copyText(proposal.after)) throw new Error("复制替换建议失败");
        if (stillCurrent()) setCopied(true);
      }
    } catch (err) {
      if (stillCurrent()) setActionError(errorText(err));
    } finally {
      runningAction.current = false; setBusy(false);
    }
  }

  async function accept(receipt: Receipt) {
    if (!eligible || !onApply || !active.current || runningAction.current || pendingBusy || receipt.status !== "recorded"
      || preview?.id !== receipt.id || !preview.request || !preview.previewDigest || settledPackage===preview.proposal.packageId
      || (pending && !matchesPendingAnnotationApplyPreview(pending,preview.request,
        {proposal:preview.proposal,previewDigest:preview.previewDigest}))
      || !currentReceipts.current.some(item => item.id === receipt.id && item.status === "recorded")
      || document.hidden || !document.hasFocus()) return;
    runningAction.current = true; setBusy(true); setActionError(""); setCopied(false);
    const captured = epoch.current;
    const stillCurrent = () => active.current && canUse.current && epoch.current === captured && !document.hidden && document.hasFocus();
    let lookup:AnnotationApplyReceiptLookup | undefined;
    try {
      if (await novelAnnotationKindVersion() !== 2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if (!stillCurrent() || currentPending.current?.operationId !== pending?.operationId || !currentReceipts.current.some(item => item.id === receipt.id && item.status === "recorded")) return;
      const intent = createAnnotationApplyIntent(preview.request, { proposal: preview.proposal, previewDigest: preview.previewDigest }, draft, pending?.operationId);
      const frozen=annotationApplyReceiptLookup(intent);
      const journal=await prepareAnnotationHistory(frozen,originalApplyGuard(pending));
      rememberApplyJournal(frozen,journal);
      if(!stillCurrent() || currentPending.current?.operationId!==pending?.operationId || !currentReceipts.current.some(item=>item.id===receipt.id && item.status==="recorded"))return;
      lookup=frozen;onPendingStart(lookup);
      const outcome = await onApply({...intent,journal:{generation:journal.generation,digest:journal.entry.digest}});
      if(outcome.status==="committed" && isAnnotationApplyReceipt(outcome.receipt,lookup))void reconcileDispatched(journal);
      // The outer annotation scope owns only metadata even if polling invalidates
      // the preview or the draft generation remounts this private view.
      onPendingOutcome(lookup,outcome,true,!!pending);
      if (stillCurrent() && outcome.status==="committed" && isAnnotationApplyReceipt(outcome.receipt,lookup,true)) setPreview(undefined);
    } catch (err) {
      if(lookup)onPendingOutcome(lookup,{status:"unknown",message:errorText(err)},true,!!pending);
      else if (stillCurrent()) setActionError(errorText(err));
    } finally { runningAction.current = false; setBusy(false); }
  }

  if (!inspectable || !active.current || (receipts.length === 0 && !error)) return null;
  return <div className="novel-form novel-annotation-revision-inline">
    {receipts.length > 0 && <div className="novel-annotation-revision-status">
      <StatusBadge tone="info" size="sm" icon={<ClipboardCheck size={13} aria-hidden="true" />}>{eligible ? "Agent 建议已返回" : "Agent 历史建议记录"}</StatusBadge>
      <span className="novel-meta">仅本机保留，不随便携备份迁移</span>
    </div>}
    {receipts.map(receipt => <div key={receipt.id} className="novel-annotation-revision-inline">
      <div className="novel-form-actions">
        <span className="novel-meta">{receipt.targetAgentId}</span>
        {receipt.status === "stale" || !eligible ? <StatusBadge tone="warning" size="sm">{receipt.status === "stale" ? "历史版本" : "当前不可核对"}</StatusBadge> : (
          <button type="button" className="btn ghost sm" disabled={busy || pendingBusy || (!!pending && (!onApply || !matchesPendingResponse(receipt)))}
            onClick={() => void verify(receipt)} aria-label={"预览 Agent 修改建议 " + receipt.targetAgentId}>{pending && matchesPendingResponse(receipt) ? "重新核对原建议" : "预览建议"}</button>
        )}
      </div>
      {eligible && preview?.id === receipt.id && receipt.status === "recorded" && <section aria-label="已核对的 Agent 修改建议">
        <p className="novel-meta">原文</p><blockquote className="novel-review-evidence-quote">{preview.proposal.before}</blockquote>
        <p className="novel-meta">建议替换文本</p><blockquote className="novel-review-evidence-quote">{preview.proposal.after}</blockquote>
        <p className="novel-meta">理由：{preview.proposal.reason}</p>
        <div className="novel-form-actions">
          {onApply && preview.previewDigest && settledPackage!==preview.proposal.packageId && <button type="button" className="btn primary sm" disabled={busy || pendingBusy || !!pending && pending.previewDigest!==preview.previewDigest}
            onClick={() => void accept(receipt)}>{pending ? "核对并重试采纳" : "采纳并保存原稿快照"}</button>}
          <button type="button" className="btn ghost sm" disabled={busy || !!pending || pendingBusy} onClick={() => void verify(receipt, true)}>再次核对并复制替换建议</button>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => { setPreview(undefined); setCopied(false); }}>收起</button>
        </div>
      </section>}
    </div>)}
    {eligible && copied && <p role="status">已复制替换建议，正文与批注均未修改。</p>}
    {(error || actionError) && <p role="alert">{actionError || error}</p>}
  </div>;
}
