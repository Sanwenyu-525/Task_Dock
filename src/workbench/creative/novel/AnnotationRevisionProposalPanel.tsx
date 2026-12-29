import { useEffect, useRef, useState } from "react";
import { creativeInvoke } from "../ipc";
import { prepareAnnotationHistory, reconcileDispatched, rememberApplyJournal, originalApplyGuard, retainOriginalApply,
  originalApplyWasRetained, subscribeAnnotationHistory } from "./annotationPendingHistory";
import { copyText } from "../../../lib/clipboard";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";
import { isExplicitAnnotation } from "./annotationKind";
import { errorText } from "./shared";
import { annotationApplyReceiptLookup, checkAnnotationApplyReceipt, createAnnotationApplyIntent, isAnnotationApplyReceipt, matchesPendingAnnotationApplyPreview, previewAnnotationApply,
  type AnnotationApplyHandler, type AnnotationApplyOutcome, type AnnotationApplyReceiptHandler, type AnnotationApplyReceiptLookup,
  type AnnotationApplyRequest, type AnnotationApplyPreviewRequest, type AnnotationRevisionProposal, type AnnotationApplyObservation } from "./annotationRevisionApplyIpc";

type Props = { projectId:string; chapterId:string; row:AnnotationRow; draft:string; disabled?:boolean; visible?:boolean; kindCapability?:boolean; onApply?:AnnotationApplyHandler; onCheckApplyReceipt?:AnnotationApplyReceiptHandler; observedReceipt?:AnnotationApplyObservation };
type Verified = { proposal:AnnotationRevisionProposal; request?:AnnotationApplyPreviewRequest; previewDigest?:string; version:number; input:string };

export function AnnotationRevisionProposalPanel(props:Props) {
  // Keep the author's pasted JSON while the same annotation's manuscript/revision
  // changes. Only the checked preview is invalidated; no stale proposal can apply.
  const key=JSON.stringify([props.projectId,props.chapterId,props.row.id]);
  return <ScopedProposal key={key} {...props}/>;
}
function ScopedProposal({projectId,chapterId,row,draft,disabled,visible=true,kindCapability,onApply,onCheckApplyReceipt,observedReceipt}:Props) {
  const alive=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;}},[]);
  const running=useRef(false);
  const [open,setOpen]=useState(false);
  const [input,setInput]=useState("");
  const [preview,setPreview]=useState<Verified>();
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const [observedMessage,setObservedMessage]=useState("");
  const [copied,setCopied]=useState(false);
  const [pending,setPending]=useState<AnnotationApplyReceiptLookup>();
  const pendingRef=useRef<AnnotationApplyReceiptLookup | undefined>(undefined);
  const updatePending=(lookup:AnnotationApplyReceiptLookup | undefined)=>{pendingRef.current=lookup;setPending(lookup);};
  const attempt=useRef<Pick<AnnotationApplyRequest,"packageId"|"previewDigest"|"operationId"> | undefined>(undefined);
  const mode=!!onApply;
  const eligible=!disabled && visible && !row.deleted && kindCapability===true && !!row.fields.anchorHash && !!row.fields.chapterHash && isExplicitAnnotation(row.fields);
  const generation=useRef({draft,revision:row.rev,disabled,visible,mode,eligible,version:0});
  const previous=generation.current;
  if(previous.draft!==draft || previous.revision!==row.rev || previous.disabled!==disabled || previous.visible!==visible || previous.mode!==mode || previous.eligible!==eligible) {
    generation.current={draft,revision:row.rev,disabled,visible,mode,eligible,version:previous.version+1};
  }
  const version=generation.current.version;
  const inputRef=useRef(input); inputRef.current=input;
  const current=preview?.version===version && preview.input===input ? preview : undefined;
  useEffect(()=>{setPreview(undefined);setCopied(false);if(!pendingRef.current)setError("");},[version]);
  const stillCurrent=(captured:number,text:string)=>alive.current && generation.current.version===captured && inputRef.current===text;
  async function verify(copy=false,recheck=false) {
    const original=pendingRef.current;
    // While a commit is uncertain, only re-check its original JSON. This is a
    // read, not a new adoption, and a changed package/digest must never unlock it.
    if(!eligible || running.current || !input.trim() || (original
      ? !recheck || copy || !mode || original.source!=="manual_import" || original.annotationRevision!==row.rev
      : recheck))return;
    const checkingCurrent=()=>stillCurrent(version,input) && pendingRef.current?.operationId===original?.operationId;
    running.current=true;setBusy(true);setError("");setObservedMessage("");setCopied(false);setPreview(undefined);
    try {
      if(!crypto.subtle)throw new Error("当前环境无法校验正文指纹");
      const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(draft));
      if(!checkingCurrent())return;
      if(await novelAnnotationKindVersion()!==2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if(!checkingCurrent())return;
      const editorChapterSha256=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      const base={projectId,chapterId,annotationId:row.id,expectedAnnotationRevision:row.rev,editorChapterSha256};
      let checked:Verified;
      if(mode) {
        const request:AnnotationApplyPreviewRequest={...base,source:{kind:"manual_import",proposalJson:input}};
        const result=await previewAnnotationApply(request);
        checked={proposal:result.proposal,request,previewDigest:result.previewDigest,version,input};
      } else {
        const proposal=await creativeInvoke<AnnotationRevisionProposal>("novel_annotation_revision_proposal_preview",{...base,proposalJson:input});
        checked={proposal,version,input};
      }
      if(!checkingCurrent())return;
      const result=checked.proposal;
      if(!result || result.projectId!==projectId || result.chapterId!==chapterId || result.annotationId!==row.id ||
        result.annotationRevision!==row.rev || result.before!==row.fields.excerpt || !result.after.trim() ||
        result.status!=="external_proposal_needs_author_review")throw new Error("修改建议范围不匹配");
      if(original && (!checked.request || !checked.previewDigest ||
        !matchesPendingAnnotationApplyPreview(original,checked.request,{proposal:result,previewDigest:checked.previewDigest})))
        throw new Error("原修改建议或正文版本已变化，不能重试采纳；请继续核对原回执。");
      setPreview(checked);
      if(copy) {
        if(!await copyText(result.after))throw new Error("复制替换建议失败");
        if(stillCurrent(version,input))setCopied(true);
      }
    }catch(err){if(checkingCurrent())setError(errorText(err));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  function settle(outcome:AnnotationApplyOutcome,lookup:AnnotationApplyReceiptLookup,allowReplay:boolean,mayClearInput:boolean,wasPending:boolean) {
    if(!alive.current || pendingRef.current?.operationId!==lookup.operationId)return;
    if(outcome.status==="unknown") {setError(outcome.message);return;}
    if(outcome.status==="rejected") {if(allowReplay&&!wasPending)updatePending(undefined);setError(outcome.message);return;}
    if(!isAnnotationApplyReceipt(outcome.receipt,lookup,allowReplay))throw new Error("采纳回执与当前已核对建议不匹配，仍待确认");
    updatePending(undefined);setPreview(undefined);
    if(outcome.editorUpdated && !outcome.receipt.epochChanged && outcome.receipt.snapshotAvailable) {
      if(mayClearInput){setOpen(false);setInput("");attempt.current=undefined;}
      setError("");
    } else setError(outcome.receipt.epochChanged ? "这是恢复前的历史采纳回执，当前正文未更新。"
      : !outcome.receipt.snapshotAvailable ? "采纳回执存在，但原稿快照未通过校验；请检查备份。"
      : "采纳已记录，请刷新正文核对；当前输入已保留。");
  }
  useEffect(()=>{
    const lookup=pendingRef.current;
    if(!lookup || !observedReceipt || !isAnnotationApplyReceipt(observedReceipt.receipt,lookup))return;
    // Only the exact independent check may settle this pending proposal. Retain
    // pasted JSON: the hidden source/draft might have changed during readback.
    updatePending(undefined);setPreview(undefined);setError("");
    setObservedMessage(observedReceipt.receipt.epochChanged ? "这是恢复前的历史采纳回执，当前正文未更新。"
      : !observedReceipt.receipt.snapshotAvailable ? "采纳回执存在，但原稿快照未通过校验；请检查备份。"
      : !observedReceipt.editorUpdated ? "采纳已记录，请刷新正文核对；当前输入已保留。" : "原采纳回执已核对。");
  },[observedReceipt]);
  useEffect(()=>{
    if(!pending || busy || !visible)return;
    let active=true,seq=0;
    const load=()=>{
      const ticket=++seq;
      void originalApplyWasRetained(pending).then(retained=>{
        if(active && ticket===seq && retained && !running.current && pendingRef.current?.operationId===pending.operationId){
          updatePending(undefined);setPreview(undefined);attempt.current=undefined;setError("");
          setObservedMessage("原采纳仍待核对，已保留。可核对不同证据包；未清除粘贴的建议。");
        }
      }).catch(()=>{/* Failed read never unlocks pending local action. */});
    };
    const unsubscribe=subscribeAnnotationHistory(load);load();
    return ()=>{active=false;unsubscribe();};
  },[pending,busy,visible]);
  async function checkReceipt() {
    const lookup=pendingRef.current;
    if(!lookup || !visible || running.current)return;
    running.current=true;setBusy(true);setError("");
    try{settle(await checkAnnotationApplyReceipt(lookup,onCheckApplyReceipt),lookup,false,false,true);}
    catch(err){if(alive.current && pendingRef.current?.operationId===lookup.operationId)setError(errorText(err));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  async function retainPending() {
    const lookup=pendingRef.current;
    if(!lookup || !eligible || running.current)return;
    running.current=true;setBusy(true);setError("");
    try{
      await retainOriginalApply(lookup);
      if(!alive.current || pendingRef.current?.operationId!==lookup.operationId)return;
      updatePending(undefined);setPreview(undefined);attempt.current=undefined;
      setObservedMessage("原采纳仍待核对，已保留。可核对不同证据包；未清除粘贴的建议。");
    }catch(err){if(alive.current)setError(errorText(err));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  async function accept() {
    if(!eligible || !onApply || running.current || document.hidden || !current?.request || !current.previewDigest
      || (pendingRef.current && !matchesPendingAnnotationApplyPreview(pendingRef.current,current.request,
        {proposal:current.proposal,previewDigest:current.previewDigest})))return;
    running.current=true;setBusy(true);setError("");setCopied(false);
    try {
      const original=pendingRef.current;
      if(await novelAnnotationKindVersion()!==2) throw new Error("运行版本未核实批注修改能力，请刷新后重试。");
      if(!stillCurrent(version,input) || !generation.current.eligible || document.hidden || pendingRef.current?.operationId!==original?.operationId)return;
      const existing=attempt.current;
      const operationId=pendingRef.current?.operationId
        ?? (existing?.previewDigest===current.previewDigest && existing.packageId===current.proposal.packageId ? existing.operationId : undefined);
      const intent=createAnnotationApplyIntent(current.request,{proposal:current.proposal,previewDigest:current.previewDigest},draft,operationId);
      attempt.current={operationId:intent.request.operationId,packageId:intent.request.packageId,previewDigest:intent.request.previewDigest};
      const lookup=annotationApplyReceiptLookup(intent);
      const wasPending=!!pendingRef.current;
      const journal=await prepareAnnotationHistory(lookup,originalApplyGuard(original));
      rememberApplyJournal(lookup,journal);
      if(!stillCurrent(version,input) || !generation.current.eligible || document.hidden || pendingRef.current?.operationId!==original?.operationId)return;
      updatePending(lookup);
      const outcome=await onApply({...intent,journal:{generation:journal.generation,digest:journal.entry.digest}});
      if(outcome.status==="committed" && isAnnotationApplyReceipt(outcome.receipt,lookup))void reconcileDispatched(journal);
      settle(outcome,lookup,true,stillCurrent(version,input),wasPending);
    }catch(err){if(alive.current)setError(errorText(err));}
    finally{running.current=false;if(alive.current)setBusy(false);}
  }
  return <>
    {!open && <button type="button" className="btn ghost sm" disabled={!eligible && !input}
      onClick={()=>setOpen(true)}>{!eligible && input ? "查看已保留建议" : "导入外部修改建议"}</button>}
    {pending && visible && <div className="novel-annotation-revision-inline">
      <p role="status" className="novel-meta">采纳结果待核对，不代表未提交。</p>
      <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>void checkReceipt()}>核对回执</button>
      <button type="button" className="btn ghost sm" disabled={!eligible||busy}
        onClick={()=>void retainPending()}>保留旧采纳，允许其他证据包</button>
      {!current && mode && pending.source==="manual_import" && pending.annotationRevision===row.rev && input.trim() &&
        <button type="button" className="btn ghost sm" disabled={!eligible||busy}
          onClick={()=>{setOpen(true);void verify(false,true);}}>重新核对原建议</button>}
    </div>}
    {observedMessage && visible && <p role="status">{observedMessage}</p>}
    {!open && error && visible && <p role="alert">{error}</p>}
    {open && <div className="novel-form novel-annotation-revision-inline">
      <p className="novel-meta">粘贴 AI 返回的 JSON（packageId、before、after、reason）。{mode?"核对后由作者决定是否采纳。":"仅预览，不修改正文或批注。"}</p>
      <textarea className="input" aria-label="外部修改建议 JSON" rows={4} value={input} maxLength={32768} readOnly={!eligible} disabled={busy || !!pending}
        onChange={event=>{setInput(event.target.value);setPreview(undefined);setCopied(false);setError("");setObservedMessage("");}} />
      <div className="novel-form-actions">
        <button type="button" className="btn primary sm" disabled={!eligible||busy||!!pending||!input.trim()}
          onClick={()=>void verify()}>{busy?"处理中…":"核对并预览建议"}</button>
        <button type="button" className="btn ghost sm" disabled={busy} onClick={()=>{setOpen(false);if(!pendingRef.current && eligible){setInput("");setPreview(undefined);setError("");setCopied(false);attempt.current=undefined;}}}>{pending || !eligible ? "收起" : "取消"}</button>
      </div>
      {current && <section aria-label="已核对的外部修改建议">
        <p className="novel-meta">原文（待作者修改）</p><blockquote className="novel-review-evidence-quote">{current.proposal.before}</blockquote>
        <p className="novel-meta">建议替换文本</p><blockquote className="novel-review-evidence-quote">{current.proposal.after}</blockquote>
        <p className="novel-meta">理由：{current.proposal.reason}</p>
        <div className="novel-form-actions">
          {mode && current.previewDigest && <button type="button" className="btn primary sm" disabled={!eligible||busy}
            onClick={()=>void accept()}>{pending?"核对并重试采纳":"采纳并保存原稿快照"}</button>}
          <button type="button" className="btn ghost sm" disabled={!eligible||busy||!!pending} onClick={()=>void verify(true)}>再次核对并复制替换建议</button>
        </div>
      </section>}
      {copied && <p role="status">已复制替换建议，正文与批注均未修改。</p>}
      {error && <p role="alert">{error}</p>}
    </div>}
  </>;
}
