import { useEffect, useRef, useState } from "react";
import { Dialog } from "../ui";
import { EMPTY_ISSUE_DRAFT } from "../collab/IssueFields";
import { LifecycleIssueDialog, type ScreenshotFixCreateContext, type ScreenshotFixCreatedContext } from "../../workbench/creative/development/lifecycle/LifecycleIssueDialog";
import { queryLifecycleItems, queryLifecycleObject, type EntityRef, type LifecyclePlan } from "../../lib/developmentLifecycle";
import { collabAssetRead, collabVisualLinkAdd, collabVisualWorkspaceGet, collabVisualEvidenceReceipt, type VisualDocument, type VisualLink } from "../../lib/collab";
import { errorMessage, invokeCommand } from "../../lib/errors";
import { readScreenshotReceipt, saveScreenshotReceipt, clearScreenshotReceipt, screenshotReceiptKey, validScreenshotReceipt, type ScreenshotReceipt } from "./screenshotIssueReceipt";
import { validateScreenshotReceipt } from "./ScreenshotEvidenceReceipt";
import { openVisualCollabTarget, openVisualTask } from "./visualTargetNavigation";
import { beginScreenshotFix, freezeScreenshotFixDispatch, isOriginalScreenshotFixScope, readScreenshotFixPending,
  recordScreenshotFixCompletion, recordScreenshotFixIssue, recordScreenshotFixLink, screenshotFixRetryDispatch,
  type ScreenshotFixRead, type ScreenshotFixSource, type ScreenshotFixDispatch, type ScreenshotFixResult, type ScreenshotFixRecord } from "./screenshotFixPending";

type Props = { source: VisualDocument; workspaceProjectId: string; onLinked: (link: VisualLink) => void; onClose: () => void };
const assetIdFor = (source: VisualDocument): string | undefined => {
  const content = JSON.parse(source.sourceContent);
  return [content.assetId, content.asset, content.image, source.previewAsset]
    .find((value) => typeof value === "string" && value.startsWith("va_"));
};
const legacyState = (key: string, root: string, doc: string) => {
  try {
    const raw = localStorage.getItem(key), result = readScreenshotReceipt(key,root,doc);
    return { receipt: result, unavailable: raw !== null && !result };
  } catch { return { receipt: null, unavailable: true }; }
};
function checkedLink(link:VisualLink, source: ScreenshotFixSource, issueId:string) {
  if (!link?.id?.trim() || link.workspaceProjectId !== source.workspaceProjectId || link.documentId !== source.documentId ||
    link.targetKind !== "issue" || link.targetId !== issueId || link.relation !== "evidence_for")
    throw new Error("关联回执范围不一致，请刷新后重试。");
  return link;
}
const requireReady = (value: ScreenshotFixRead) => {
  if(value.status!=="ready")throw new Error("本机无法保存原操作回执；不会继续写入，请重新打开核对。");
  return value;
};

export default function ScreenshotIssueFlow(props: Props) {
  return <ScopedScreenshotIssueFlow key={JSON.stringify([props.workspaceProjectId,props.source.id,props.source.revision])} {...props}/>;
}
function ScopedScreenshotIssueFlow({ source, workspaceProjectId, onLinked, onClose }: Props) {
  const key = screenshotReceiptKey(workspaceProjectId, source.id);
  const [legacy] = useState(() => legacyState(key, workspaceProjectId, source.id));
  const [receipt, setReceipt] = useState(legacy.receipt);
  const [fixState,setFixState] = useState(() => readScreenshotFixPending(workspaceProjectId,source.id));
  const fix = fixState.status==="ready"?fixState.journal.active:null;
  const fixSameRevision = !!fix && fix.source.documentRevision===source.revision && fix.source.version===source.version && fix.source.planningProjectId===source.projectId;
  const unresolvedFix = !!fix && fix.phase!=="committed";
  const showFixReceipt = !!fix && (unresolvedFix && (!fixSameRevision || fix.phase!=="bug_pending") || fix.phase==="committed" && fixSameRevision);
  const incompatible = legacy.unavailable || fixState.status==="unavailable" || !!receipt && unresolvedFix;
  const [plan, setPlan] = useState<LifecyclePlan | null>(null);
  const [image, setImage] = useState<{ id: string; sha256: string } | null>(null);
  const [loading, setLoading] = useState(!receipt && !showFixReceipt && !incompatible);
  const [error, setError] = useState("");
  const [linking, setLinking] = useState(false);
  const [receiptPersisted, setReceiptPersisted] = useState(true);
  const [knownIssue, setKnownIssue] = useState<string|null>(null);
  const [knownLink, setKnownLink] = useState<string|null>(null);
  const [revisionBlocked,setRevisionBlocked] = useState(false);
  const [reload, setReload] = useState(0);
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const remember=(value:ScreenshotFixRead)=>{if(live.current)setFixState(value);return value;};
  const fresh=()=>readScreenshotFixPending(workspaceProjectId,source.id);
  const capturedSource=(verified:{id:string;sha256:string}):ScreenshotFixSource=>({
    workspaceProjectId,documentId:source.id,planningProjectId:source.projectId,
    documentRevision:source.revision,version:source.version,assetId:verified.id,assetSha256:verified.sha256.toLowerCase(),
  });
  async function activePlan() {
    const data=await queryLifecycleItems({workspaceProjectId,planScope:"current",limit:1});
    const match=data.plans.find(p=>p.id===source.projectId&&p.active&&!p.archived);
    if(data.workspaceProjectId!==workspaceProjectId||data.readOnly||!match)throw new Error("截图不属于当前可写计划，不能继续登记。");
    return match;
  }
  async function exactSource(expected:ScreenshotFixSource,verifyBytes=false) {
    if(!live.current)throw new Error("当前截图窗口已关闭。");
    const current=await collabVisualWorkspaceGet(workspaceProjectId,source.id);
    if(!live.current||current.id!==expected.documentId||current.workspaceProjectId!==workspaceProjectId||
      current.projectId!==expected.planningProjectId||current.revision!==expected.documentRevision||current.version!==expected.version||
      current.kind!=="bug_annotation"||current.status==="archived"||assetIdFor(current)!==expected.assetId)
      throw new Error("截图修订或所属计划已变化；原操作已保留，不会改绑或重复创建。");
    await activePlan();
    if(!live.current)throw new Error("当前截图窗口已关闭。");
    if(verifyBytes){
      const asset=await collabAssetRead(expected.assetId,expected.documentId);
      if(!live.current||asset.id!==expected.assetId||!/^image\//.test(asset.mime)||!asset.base64||asset.sha256?.toLowerCase()!==expected.assetSha256)
        throw new Error("当前截图原图无法核对。");
    }
  }
  async function exactIssue(active:Extract<ScreenshotFixRecord,{issue:unknown}>) {
    const detail=await queryLifecycleObject({workspaceProjectId,planningProjectId:active.source.planningProjectId,kind:"issue",id:active.issue.issueId});
    const item=detail.item,ref=item.ref;
    if(!live.current||ref.workspaceProjectId!==workspaceProjectId||ref.planningProjectId!==active.source.planningProjectId||
      ref.kind!=="issue"||ref.id!==active.issue.issueId||item.displayKind!=="bug"||item.archived||
      item.nativeRevision!==active.issue.revision||!["open","triaged","in_progress"].includes(item.nativeStatus.value)||
      item.actions.some(action=>action.reasonCode==="DUPLICATE")){
      if(live.current)setRevisionBlocked(true);
      throw new Error("原 Bug 已变化或不可处理。请打开原 Bug 核对，未重新绑定或创建修复任务。");
    }
    return item;
  }
  useEffect(() => {
    if (receipt || showFixReceipt || incompatible || knownIssue) return;
    let current = true;
    setLoading(true);setError("");
    void (async () => {
      const match=await activePlan();
      if (!current) return;
      const assetId=assetIdFor(source);
      if (!assetId) throw new Error("截图缺少已保存的原图，不能创建截图反馈。");
      const asset=await collabAssetRead(assetId,source.id);
      if(!current)return;
      if(asset.id!==assetId||!/^image\//.test(asset.mime)||!asset.base64||!asset.sha256||!/^[a-f0-9]{64}$/i.test(asset.sha256))
        throw new Error("原图校验未通过，不能创建截图反馈。");
      const verified={id:asset.id,sha256:asset.sha256.toLowerCase()};
      if(unresolvedFix&&fix&&!isOriginalScreenshotFixScope(fix,capturedSource(verified)))
        throw new Error("原登记截图或原图已变化，未重复创建 Bug。");
      setImage(verified);setPlan(match);
    })().catch(e=>{if(current)setError(errorMessage(e));}).finally(()=>{if(current)setLoading(false);});
    return () => { current=false; };
    // Changing bug_pending journal while a confirmed create is in flight
    // must not remount the original intake or discard its exact request.
  }, [source.projectId,workspaceProjectId,receipt,showFixReceipt,incompatible,reload]);

  async function attach(value: ScreenshotReceipt) {
    if(inFlight.current)return;
    if(!validScreenshotReceipt(value,workspaceProjectId,source.id)||value.revision!==source.revision||value.planningProjectId!==source.projectId){
      setError("截图修订已变化，原 Bug 已保留。请核对原修订和 Bug 后手动关联，不会自动替换证据。");return;
    }
    const combinedState=fresh();
    if(combinedState.status==="unavailable"||combinedState.status==="ready"&&combinedState.journal.active.phase!=="committed"){setError("本机原操作无法核对，未继续关联。");return;}
    inFlight.current=true;setLinking(true);setError("");
    try {
      const link=await collabVisualLinkAdd(source.id,"issue",value.issueId,"evidence_for",{workspaceProjectId,expectedRevision:value.revision});
      if(link.workspaceProjectId!==workspaceProjectId||link.documentId!==source.id||link.targetKind!=="issue"||link.targetId!==value.issueId||link.relation!=="evidence_for")
        throw new Error("关联回执范围不一致，请刷新后重试。");
      clearScreenshotReceipt(key,value);
      if(live.current){onLinked(link);onClose();}
    }catch(reason){if(live.current)setError(errorMessage(reason));}
    finally{inFlight.current=false;if(live.current)setLinking(false);}
  }
  function created(ref:EntityRef):boolean {
    if(!live.current)return false;
    if(ref.workspaceProjectId!==workspaceProjectId||ref.planningProjectId!==source.projectId||ref.kind!=="issue"||!ref.id){
      setError("Bug 回执范围不一致，未建立截图关联。");setPlan(null);return false;
    }
    const newState=fresh();
    if(newState.status==="unavailable"||newState.status==="ready"&&newState.journal.active.phase!=="committed"){
      setKnownIssue(ref.id);setError("原操作记录冲突，未继续写入。请核对原 Bug。");return false;
    }
    const value:ScreenshotReceipt={workspaceProjectId,documentId:source.id,planningProjectId:source.projectId,
      revision:source.revision,version:source.version,issueId:ref.id};
    const persisted=saveScreenshotReceipt(key,value);
    setReceiptPersisted(persisted);setReceipt(value);
    if(!persisted){setError("本机无法保存 Bug 回执，未建立关联；原登记请求已保留。");return false;}
    void attach(value);return true;
  }

  function beforePlainCreate() {
    const state=fresh();
    if(state.status==="unavailable"||state.status==="ready"&&(state.journal.active.phase!=="committed"||state.journal.active.source.documentRevision>=source.revision))
      throw new Error("已有原截图登记，请重新打开核对，未重复创建 Bug。");
  }
  async function beforeCombined(context:ScreenshotFixCreateContext) {
    if(!image||context.workspaceProjectId!==workspaceProjectId||context.planningProjectId!==source.projectId)
      throw new Error("截图登记范围不一致。");
    const intended=capturedSource(image);
    await exactSource(intended,true);
    const oldPlain=legacyState(key,workspaceProjectId,source.id);
    if(oldPlain.receipt||oldPlain.unavailable)throw new Error("存在未核对的普通截图登记，不能重复创建。");
    const started=requireReady(beginScreenshotFix(fresh(),intended,{clientRequestId:context.clientRequestId,inputDigest:context.inputDigest}));
    remember(started);
  }
  function combinedCreated(ref:EntityRef,context:ScreenshotFixCreatedContext):boolean {
    const state=fresh();
    if(state.status!=="ready"||state.journal.active.phase!=="bug_pending"||ref.workspaceProjectId!==workspaceProjectId||
      ref.planningProjectId!==source.projectId||ref.kind!=="issue"||!ref.id||context.workspaceProjectId!==workspaceProjectId||
      context.planningProjectId!==source.projectId||state.journal.active.bug.clientRequestId!==context.clientRequestId||
      state.journal.active.bug.inputDigest!==context.inputDigest||!Number.isSafeInteger(context.issueRevision)||
      context.issueRevision<1||typeof context.idempotentReplay!=="boolean"||(!context.idempotentReplay&&context.issueRevision!==1)){
      if(live.current){setPlan(null);setError("Bug 回执无法核对；已保留原登记请求，未继续写入。");}return false;
    }
    // A create replay gives the latest Bug row, not its original revision.
    // The actual initial revision is 1; never turn a later edit into approval.
    const persisted=recordScreenshotFixIssue(state,{issueId:ref.id,revision:1});
    if(persisted.status!=="ready"){
      if(live.current){setKnownIssue(ref.id);setError("Bug 已创建，但本机未保存回执；不会自动生成修复任务。");}return false;
    }
    remember(persisted);
    if(live.current&&context.issueRevision!==1){
      setRevisionBlocked(true);setError("原 Bug 已创建但已被修改。请打开原 Bug 核对，不会自动生成修复任务。");
    }else if(live.current)void continueFix(); // same explicit confirmation, no mount/reopen writes
    return true;
  }
  async function continueFix() {
    if(inFlight.current||!live.current||revisionBlocked)return;
    const initial=fresh();
    if(initial.status!=="ready"||initial.journal.active.phase==="committed"||initial.journal.active.phase==="bug_pending")return;
    const intended=initial.journal.active.source;
    if(!isOriginalScreenshotFixScope(initial.journal.active,capturedSource({id:intended.assetId,sha256:intended.assetSha256}))){
      setError("原截图修订已变化，已保留原操作，不会继续写入。");return;
    }
    const oldPlain=legacyState(key,workspaceProjectId,source.id);
    if(oldPlain.receipt||oldPlain.unavailable){setError("存在其他原登记，不能继续写入。");return;}
    inFlight.current=true;setLinking(true);setError("");
    try{
      let state=initial;
      let active:ScreenshotFixRecord=state.journal.active;
      if(active.phase==="issue_known"){
        await exactIssue(active);await exactSource(active.source);
        if(!live.current)return;
        const link=checkedLink(await collabVisualLinkAdd(source.id,"issue",active.issue.issueId,"evidence_for",
          {workspaceProjectId,expectedRevision:active.source.documentRevision}),active.source,active.issue.issueId);
        const next=recordScreenshotFixLink(state,link.id);
        if(next.status!=="ready"){if(live.current)setKnownLink(link.id);throw new Error("截图关联已创建，但本机回执保存失败；未继续生成任务。");}
        remember(next);state=next;active=state.journal.active;
        if(live.current)onLinked(link);
      }
      if(!live.current)return;
      if(active.phase==="link_known"){
        await exactIssue(active);await exactSource(active.source);
        const proof=validateScreenshotReceipt(await collabVisualEvidenceReceipt({workspaceProjectId,documentId:active.source.documentId,
          linkId:active.screenshotLinkId,includeImage:true}),{workspaceProjectId,planningProjectId:active.source.planningProjectId,
          documentId:active.source.documentId,linkId:active.screenshotLinkId,targetKind:"issue",targetId:active.issue.issueId});
        const p=proof.receipt;
        if(proof.status!=="verified_image"||!p||p.documentRevision!==active.source.documentRevision||p.version!==active.source.version||
          p.assetId!==active.source.assetId||p.assetSha256!==active.source.assetSha256)
          throw new Error("原截图历史证据未通过核验，已保留原 Bug 和关联。");
        await exactIssue(active);await exactSource(active.source);
        if(!live.current)return;
        const uuid=globalThis.crypto?.randomUUID?.();
        if(!uuid)throw new Error("无法生成安全修复操作标识。");
        const dispatch:ScreenshotFixDispatch={workspaceProjectId,request:{planId:active.source.planningProjectId,
          issueId:active.issue.issueId,expectedRevision:active.issue.revision,operationId:uuid,operation:{
            kind:"screenshotFix",documentId:p.documentId,linkId:p.linkId,documentRevision:p.documentRevision,versionId:p.versionId,
            version:p.version,snapshotSha256:p.snapshotSha256,assetId:p.assetId,assetSha256:p.assetSha256}}};
        const next=requireReady(await freezeScreenshotFixDispatch(state,dispatch));
        remember(next);state=next;active=state.journal.active;
      }
      if(active.phase!=="fix_pending"||!live.current)return;
      // Re-read current scope, but retry never substitutes a fresh operation,
      // revision, evidence proof, or new UUID (even after losing the response).
      await exactIssue(active);await exactSource(active.source);
      const dispatch=await screenshotFixRetryDispatch(state,active.source);
      if(!dispatch||!live.current)throw new Error("原修复操作无法核对，未重新发送。");
      const result=await invokeCommand<ScreenshotFixResult>("development_issue_execute",{workspaceProjectId:dispatch.workspaceProjectId,request:dispatch.request});
      const saved=await recordScreenshotFixCompletion(state,result);
      if(saved.status!=="ready")throw new Error("修复任务结果尚未确认。请重新打开并核对原操作，不会另建任务。");
      remember(saved);
    }catch(reason){if(live.current)setError(errorMessage(reason));}
    finally{inFlight.current=false;if(live.current)setLinking(false);}
  }

  async function openOriginal(kind:"issue"|"task",id:string,planId:string|null){
    if(!live.current||inFlight.current)return;
    inFlight.current=true;setLinking(true);setError("");
    try{
      const detail=await queryLifecycleObject({workspaceProjectId,planningProjectId:planId,kind,id});
      const ref=detail.item.ref;
      if(!live.current||ref.workspaceProjectId!==workspaceProjectId||ref.kind!==kind||ref.id!==id||
        (kind==="issue"&&ref.planningProjectId!==planId))throw new Error("原对象范围无法核对。");
      const opened=kind==="issue"?await openVisualCollabTarget({id,kind:"issue",name:detail.item.title,status:detail.item.nativeStatus.value,
        planningProjectId:planId??undefined},{workspaceProjectId,documentId:source.id},()=>live.current):
        await openVisualTask(id,()=>live.current);
      if(opened&&live.current)onClose();
    }catch(reason){if(live.current)setError(errorMessage(reason));}
    finally{inFlight.current=false;if(live.current)setLinking(false);}
  }

  if(incompatible||showFixReceipt||knownIssue||receipt||loading||!plan||!image){
    const activeIssue=fix&&"issue" in fix?fix.issue.issueId:knownIssue;
    const task=fix?.phase==="committed"?fix.receipt.taskId:null;
    const linkId=fix&&"screenshotLinkId" in fix?fix.screenshotLinkId:knownLink;
    const complete=fix?.phase==="committed"&&fixSameRevision;
    const canRetry=!incompatible&&showFixReceipt&&fixSameRevision&&!revisionBlocked&&fix&&fix.phase!=="bug_pending"&&fix.phase!=="committed";
    return <Dialog open title={showFixReceipt||knownIssue||incompatible?"截图反馈进度":receipt?"Bug 截图证据关联":"读取截图所属计划"}
      onClose={()=>{if(!inFlight.current)onClose();}} dismissOnScrim={false}
      footer={<>
        {canRetry&&<button type="button" className="btn primary" disabled={linking} onClick={()=>void continueFix()}>{linking?"处理中…":fix?.phase==="fix_pending"?"核对并重试原修复任务":"继续原截图反馈"}</button>}
        {receipt&&!incompatible&&!showFixReceipt&&<button type="button" className="btn primary" disabled={linking||!receiptPersisted||receipt.revision!==source.revision||receipt.planningProjectId!==source.projectId}
          onClick={()=>void attach(receipt)}>{linking?"关联中…":"重试关联（不重复创建 Bug）"}</button>}
        {!receipt&&!showFixReceipt&&!knownIssue&&!incompatible&&!loading&&<button type="button" className="btn" onClick={()=>setReload(n=>n+1)}>重试</button>}
        {activeIssue&&<button type="button" className="btn" disabled={linking} onClick={()=>void openOriginal("issue",activeIssue,fix?.source.planningProjectId??source.projectId)}>打开原 Bug</button>}
        {task&&<button type="button" className="btn" disabled={linking} onClick={()=>void openOriginal("task",task,null)}>打开修复任务</button>}
        <button type="button" className="btn" disabled={linking} onClick={onClose}>关闭</button>
      </>}>
      {incompatible&&<p role="alert">本机原登记记录无法核对或存在冲突；未继续写入，请核对原操作。</p>}
      {showFixReceipt&&fix&&<p>原截图 v{fix.source.version} · 修订 {fix.source.documentRevision}。</p>}
      {activeIssue&&<p>Bug {activeIssue} 已登记。</p>}
      {linkId&&<p>截图证据关联 {linkId} 已获得。</p>}
      {task&&<p role="status">修复任务 {task} 已确认。{complete&&fix?.phase==="committed"&&fix.receipt.replayed?"原回执已核对，本次未重新核验原图。":""} 未自动启动 Agent；不代表测试通过。</p>}
      {showFixReceipt&&!fixSameRevision&&<p role="alert">原截图修订或计划已变化，保留原反馈，不会自动改绑。</p>}
      {fix?.phase==="fix_pending"&&<p role="status">修复任务结果待核对；只重试原操作，不另建任务。</p>}
      {receipt&&!showFixReceipt&&<p>Bug {receipt.issueId} 已创建；来源截图 v{receipt.version} · 修订 {receipt.revision}。关联独立重试，不会再次创建 Bug；截图关联不代表测试通过。</p>}
      {receipt&&(receipt.revision!==source.revision||receipt.planningProjectId!==source.projectId)&&<p role="alert">当前截图修订或计划已变化。原 Bug 保留，请核对原截图版本；不会自动改绑。</p>}
      {receipt&&!receiptPersisted&&<p role="alert">本机未能保存关联回执，请保留上面的 Bug ID；原登记请求仍保留。</p>}
      {loading&&<p role="status">正在核对当前计划…</p>}
      {error&&<p role="alert">{error}</p>}
    </Dialog>;
  }
  return <LifecycleIssueDialog workspaceProjectId={workspaceProjectId} plans={[plan]} preferredPlanId={plan.id}
    bug sourceKey={key+":"+source.revision} sourceDraftKey={key+":"+source.revision}
    screenshotFix={{lockedRequestId:unresolvedFix&&fix?.phase==="bug_pending"?fix.bug.clientRequestId:undefined,beforeCreate:beforeCombined,beforePlainCreate,onCreated:combinedCreated}}
    prefill={{...EMPTY_ISSUE_DRAFT,kind:"bug",title:Array.from("截图反馈："+source.title).slice(0,200).join(""),
      description:"来源截图："+source.title+"\n画布 ID："+source.id+"\n版本 "+source.version+" · 修订 "+source.revision+"\n原图 ID："+image.id+"\n原图 SHA-256："+image.sha256}}
    onClose={onClose} onCreated={created}/>;
}
