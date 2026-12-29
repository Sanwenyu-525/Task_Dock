// @vitest-environment jsdom
import { act, cleanup, fireEvent, isInaccessible, render, renderHook, screen, waitFor } from "@testing-library/react";
import { createHash, webcrypto } from "node:crypto";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelChapter } from "../lib/bridge";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { annotationApplyReceiptLookup, type AnnotationApplyHandler, type AnnotationApplyReceiptHandler,
  type AnnotationApplyIntent, type AnnotationApplyReceipt, type AnnotationApplyOutcome } from "./creative/novel/annotationRevisionApplyIpc";
import { useManuscriptRecovery } from "./creative/novel/useManuscriptRecovery";
import type { AnnotationRow } from "./creative/novel/annotationIpc";
import type { AnnotationApplyObservation } from "./creative/novel/annotationRevisionApplyIpc";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(), novelChapterList: vi.fn(), novelChapterGet: vi.fn(), novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(), novelDailyGoalRecordDesktop: vi.fn(), novelDailyGoalGet: vi.fn(),
  novelHandoffGet: vi.fn(), novelHandoffSaveComputer: vi.fn(), creativeInvoke: vi.fn(), impactInvoke: vi.fn(),
  novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelEntityRefList: vi.fn(),
  handlers: null as { onApply?: AnnotationApplyHandler; onCheckApplyReceipt?: AnnotationApplyReceiptHandler } | null,
  childRow: null as AnnotationRow | null,
}));
vi.mock("../lib/bridge", () => ({ ...api, novelDraftInboxList: vi.fn(async () => ({items:[]})), novelMobileIntakeList: vi.fn(async () => ({ items: [], nextCursor: null })),
  novelMobileCompanionGet: vi.fn(async () => null), novelMobileCompanionPush: vi.fn(),
  novelMobileReviewResolve: vi.fn(), novelReviewIssueMobileDrafts: vi.fn(async () => []) }));
vi.mock("./creative/novel/ipc", () => api);
// The production annotation adapter imports ../ipc (creative/ipc), not
// novel/ipc. Mock the actual transport boundary, not the adapter itself.
vi.mock("./creative/ipc", () => ({
  creativeInvoke: (cmd: string, args: unknown) => cmd === "novel_manuscript_revision_impact_preview"
    ? api.impactInvoke(cmd, args) : api.creativeInvoke(cmd, args),
}));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/ChapterResearchPanel", () => ({ ChapterResearchHistory: () => null, ChapterResearchPanel: () => null }));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () =>
  (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);
// Only the child confirmation boundary is isolated; the real parent, actual
// typed receipt adapter, editor, navigation and mutation/flush guards execute.
vi.mock("./creative/novel/ManuscriptAnnotations", async importOriginal => {
  const actual = await importOriginal<typeof import("./creative/novel/ManuscriptAnnotations")>();
  const { AnnotationRevisionProposalPanel } = await import("./creative/novel/AnnotationRevisionProposalPanel");
  return {
    ...actual,
    captureAnnotation: () => null,
    inspectAnnotationSelection: () => ({ capture: null, reason: "请先选中需要记录的原文。" }),
    ManuscriptAnnotations: (props: {projectId:string;chapterId:string;draft:string;visible?:boolean;onClose:()=>void;
      onApply?:AnnotationApplyHandler;onCheckApplyReceipt?:AnnotationApplyReceiptHandler;observedReceipt?:AnnotationApplyObservation;revisionImpact?:ReactNode}) => {
      api.handlers = props;
      return <div aria-label="采纳测试接线">{props.revisionImpact}{api.childRow && <>
        <button type="button" onClick={props.onClose}>收起批注</button>
        {/* The sole real-child fixture represents an already negotiated v2 kind host. */}
        <AnnotationRevisionProposalPanel {...props} row={api.childRow} kindCapability />
      </>}</div>;
    },
  };
});

import NovelManuscriptPanel from "./NovelManuscriptPanel";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const original = "原来的句子 😀\n保留后文。";
const replacement = "作者确认的替换 😀\n保留后文。";
const APPLY = "novel_annotation_revision_apply", RECEIPT = "novel_annotation_revision_apply_receipt";
let serial=0;
function deferred<T>() {let resolve!: (value:T)=>void, reject!: (error:unknown)=>void;
  const promise=new Promise<T>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};}
function fixture() {
  const projectId=`synthetic-apply-project-${++serial}`, chapterId=`synthetic-apply-chapter-${serial}`;
  const volume={id:`v${serial}`,projectId,title:"第一卷",sortOrder:0,createdAt:"",updatedAt:""};
  const chapter:NovelChapter={id:chapterId,projectId,volumeId:volume.id,title:"第一章",content:original,
    contentSha256:sha(original),wordCount:12,targetWords:null,goalRevision:0,sortOrder:0,createdAt:"",updatedAt:""};
  const second={...chapter,id:`second-${serial}`,title:"第二章",sortOrder:1,content:"第二章正文",contentSha256:sha("第二章正文")};
  const tail=serial.toString(16).padStart(12,"0");
  const annotationId=`aaaa0000-0000-4000-8000-${tail}`, operationId=`bbbb0000-0000-4000-8000-${tail}`;
  const packageId=sha(`package-${serial}`),previewDigest=sha(`digest-${serial}`);
  const proposal={packageId,projectId,chapterId,annotationId,annotationRevision:1,chapterRevision:2,chapterSha256:sha(original),
    byteStart:0,byteEnd:Buffer.byteLength("原来的句子"),before:"原来的句子",after:"作者确认的替换",reason:"合成测试",status:"external_proposal_needs_author_review" as const};
  const intent:AnnotationApplyIntent={journal:{generation:sha("fixture local DB"),digest:sha("fixture prepared intent")},request:{preview:{projectId,chapterId,annotationId,expectedAnnotationRevision:1,editorChapterSha256:sha(original),
    source:{kind:"manual_import",proposalJson:"synthetic proposal"}},packageId,previewDigest,operationId},proposal,capturedDraft:original};
  const receipt:AnnotationApplyReceipt={...annotationApplyReceiptLookup(intent),preSnapshotId:"cccc0000-0000-4000-8000-000000000001",
    chapterRevisionAfter:3,chapterSha256After:sha(replacement),appliedAt:"2026-12-28T08:00:00Z",replayed:false,epochChanged:false,snapshotAvailable:true};
  const updated={...chapter,content:replacement,contentSha256:sha(replacement),wordCount:18};
  api.novelVolumeList.mockResolvedValue({volumes:[volume]});
  api.novelChapterList.mockResolvedValue({chapters:[chapter,second],volumes:[volume]});
  api.novelChapterGet.mockImplementation(async (id:string)=>({chapter:id===second.id?second:chapter}));
  api.novelChapterSaveContent.mockImplementation(async (id:string,body:string)=>({chapter:{...chapter,id,content:body,contentSha256:sha(body)}}));
  return {projectId,volume,chapter,second,intent,receipt,updated};
}
function callCount(command:string) {return api.creativeInvoke.mock.calls.filter(([cmd])=>cmd===command).length;}
async function openHost(f:ReturnType<typeof fixture>) {
  const flush={current:null as (()=>Promise<boolean>)|null};
  const onNotice=vi.fn();
  const view=render(<NovelManuscriptPanel projectId={f.projectId} archived={false} initialChapterId={f.chapter.id}
    onNotice={onNotice} registerFlush={fn=>{flush.current=fn;}} />);
  const editor=await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
  fireEvent.click(await screen.findByRole("button",{name:"本章批注"}));
  await screen.findByLabelText("采纳测试接线");
  expect(api.handlers?.onApply).toBeTypeOf("function");expect(api.handlers?.onCheckApplyReceipt).toBeTypeOf("function");
  return {view,editor,flush,onNotice};
}
async function apply(intent:AnnotationApplyIntent) {
  let outcome!:AnnotationApplyOutcome;
  await act(async()=>{outcome=await api.handlers!.onApply!(intent);});return outcome;
}
beforeEach(()=>{
  vi.clearAllMocks();api.handlers=null;api.childRow=null;vi.stubGlobal("crypto",webcrypto);
  setWindowHostRole("workbench");useAgentOperationsStore.setState({recent:[]});localStorage.clear();
  api.novelCharacterList.mockResolvedValue({characters:[]});api.novelWorldviewList.mockResolvedValue({entries:[],total:0});
  api.novelEntityRefList.mockResolvedValue({refs:[]});api.creativeInvoke.mockResolvedValue(null);
  api.impactInvoke.mockReset();
  api.impactInvoke.mockImplementation(async (_cmd, args: {
    projectId:string;chapterId:string;fromRevisionId:string;toRevisionId:string|null;
    expectedFromSha256:string;expectedToSha256:string;
  }) => ({
    projectId:args.projectId,chapterId:args.chapterId,
    from:{revisionId:args.fromRevisionId,contentSha256:args.expectedFromSha256,revisionNo:1,label:"before",wordCount:1,charCount:1},
    to:{revisionId:args.toRevisionId,contentSha256:args.expectedToSha256,revisionNo:null,label:"current",wordCount:2,charCount:2},
    changedLines:[],candidates:[],coverage:"no_link_evidence",truncated:false,uncertainty:"synthetic read-only evidence",
  }));
  api.novelDailyGoalGet.mockResolvedValue(null);api.novelHandoffGet.mockResolvedValue(null);api.novelHandoffSaveComputer.mockResolvedValue(null);
});
afterEach(()=>{cleanup();__resetWindowHostForTests();vi.restoreAllMocks();vi.unstubAllGlobals();});

describe("正文采纳 parent 实际接线",()=>{
  it.each([
    {code:"VALIDATION_ERROR",category:"validation",severity:"warning",retryable:true},
    {code:"CONFLICT",category:"conflict",severity:"warning",retryable:false},
    {code:"NOT_FOUND",category:"not_found",severity:"warning",retryable:false},
    {code:"PERMISSION_DENIED",category:"permission",severity:"error",retryable:false},
  ])("真实结构化业务拒绝 %j 不留下永久待回执锁",async error=>{
    const f=fixture(),{editor}=await openHost(f);
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw {...error,message:"合成业务请求被拒绝"};return null;});
    expect((await apply(f.intent)).status).toBe("rejected");
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(0);
    expect(api.creativeInvoke).toHaveBeenCalledWith(APPLY,{request:f.intent.request,journal:f.intent.journal});
    expect(screen.queryByRole("button",{name:"核对采纳回执"})).toBeNull();expect(editor.value).toBe(original);
    // The user explicitly retries after this definite rejection, not a background retry.
    api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?f.receipt:null);
    api.novelChapterGet.mockResolvedValueOnce({chapter:f.updated});
    expect(await apply(f.intent)).toEqual({status:"committed",receipt:f.receipt,editorUpdated:true});
    expect(callCount(APPLY)).toBe(2);expect(editor.value).toBe(replacement);
  });
  it.each([
    {code:"CONFLICT",category:"conflict",message:"缺少真实错误元数据"},
    {code:"DATABASE_BUSY",category:"database",severity:"warning",retryable:true,message:"提交结果待确认"},
    Object.assign(new Error("本地适配错误"),{code:"CONFLICT",category:"conflict",severity:"warning",retryable:false}),
  ])("模糊或适配错误不得伪装成确定回滚 %j",async cause=>{
    const f=fixture(),{editor}=await openHost(f);
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw cause;return null;});
    expect((await apply(f.intent)).status).toBe("unknown");
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(1);
    expect(await screen.findByRole("button",{name:"核对采纳回执"})).toBeTruthy();expect(editor.value).toBe(original);
  });
  it("有未保存正文时拒绝写请求，不自动 flush 或覆盖",async()=>{
    const f=fixture(),{editor}=await openHost(f);
    fireEvent.change(editor,{target:{value:"作者尚未保存的内容"}});
    expect((await apply(f.intent)).status).toBe("rejected");
    expect(callCount(APPLY)).toBe(0);expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
    expect(editor.value).toBe("作者尚未保存的内容");
  });
  it("锁内阻止保存和切章，确认回执与实际正文后只回读、更新保存基线",async()=>{
    const f=fixture(),{editor,flush}=await openHost(f);
    const gate=deferred<AnnotationApplyReceipt>();api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?gate.promise:null);
    let pending!:Promise<AnnotationApplyOutcome>;
    act(()=>{pending=api.handlers!.onApply!(f.intent);});
    await waitFor(()=>expect(callCount(APPLY)).toBe(1));
    expect(editor.readOnly).toBe(true);
    await act(async()=>{expect(await flush.current!()).toBe(false);});
    fireEvent.click(screen.getByText("第二章",{exact:true}));
    expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain(f.second.id);
    api.novelChapterGet.mockResolvedValueOnce({chapter:f.updated});
    let result!:AnnotationApplyOutcome;
    await act(async()=>{gate.resolve(f.receipt);result=await pending;});
    expect(result).toEqual({status:"committed",receipt:f.receipt,editorUpdated:true});
    expect(editor.value).toBe(replacement);expect(editor.readOnly).toBe(false);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();expect(api.novelDailyGoalRecordDesktop).not.toHaveBeenCalled();
    // A child that remounted after the receipt can recheck; the same operation
    // uses only the existing receipt, even after the editor already read back.
    api.creativeInvoke.mockImplementation(async cmd=>cmd===RECEIPT?f.receipt:null);
    expect(await apply(f.intent)).toEqual({status:"committed",receipt:f.receipt,editorUpdated:false});
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(1);
    fireEvent.change(editor,{target:{value:replacement+"作者继续写"}});
    await act(async()=>{expect(await flush.current!()).toBe(true);});
    expect(api.novelChapterSaveContent).toHaveBeenCalledWith(f.chapter.id,replacement+"作者继续写",sha(replacement));
  });
  it("未知结果仅核对同一回执，不重提交；正确回执可恢复干净编辑器",async()=>{
    const f=fixture(),{editor}=await openHost(f);let observed=false;
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw Error("lost reply");if(cmd===RECEIPT)return observed?f.receipt:null;return null;});
    expect((await apply(f.intent)).status).toBe("unknown");
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(1);expect(editor.value).toBe(original);
    // Re-clicking the exact operation performs only its receipt lookup.
    expect((await apply(f.intent)).status).toBe("unknown");expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(2);
    const lookup=annotationApplyReceiptLookup(f.intent);
    let outcome!:AnnotationApplyOutcome;
    await act(async()=>{outcome=await api.handlers!.onCheckApplyReceipt!({...lookup,previewDigest:sha("wrong digest")});});
    expect(outcome.status).toBe("unknown");expect(callCount(RECEIPT)).toBe(2);
    observed=true;api.novelChapterGet.mockResolvedValueOnce({chapter:f.updated});
    await act(async()=>{outcome=await api.handlers!.onCheckApplyReceipt!(lookup);});
    expect(outcome).toEqual({status:"committed",receipt:f.receipt,editorUpdated:true});
    expect(editor.value).toBe(replacement);expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(3);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
  it("切章返回仍有独立回执入口，不依赖批注行重新挂载",async()=>{
    const f=fixture(),{editor}=await openHost(f);let observed=false;
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw Error("lost reply");if(cmd===RECEIPT)return observed?f.receipt:null;return null;});
    expect((await apply(f.intent)).status).toBe("unknown");
    const pending=await screen.findByRole("button",{name:"核对采纳回执"});
    fireEvent.click(pending);
    await waitFor(()=>expect(callCount(RECEIPT)).toBe(2));
    await waitFor(()=>expect(screen.getByRole("button",{name:"核对采纳回执"})).toBeTruthy());
    expect(callCount(APPLY)).toBe(1);expect(editor.value).toBe(original);
    fireEvent.click(screen.getByText("第二章",{exact:true}));
    await screen.findByLabelText("第二章正文");
    expect(screen.queryByRole("button",{name:"核对采纳回执"})).toBeNull();
    fireEvent.click(screen.getByText("第一章",{exact:true}));
    const returned=await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    const independent=await screen.findByRole("button",{name:"核对采纳回执"});
    // 已保存标记的读取器随正文挂载，但返回章节不能自动打开批注栏。
    // 核对入口由正文单独提供，不能靠隐藏的批注面板或某一条记录触发。
    const annotationPanel = screen.getByLabelText("采纳测试接线");
    expect(isInaccessible(annotationPanel)).toBe(true);
    expect(annotationPanel.contains(independent)).toBe(false);
    expect(isInaccessible(independent)).toBe(false);
    expect(api.childRow).toBeNull();
    observed=true;api.novelChapterGet.mockResolvedValueOnce({chapter:f.updated});
    fireEvent.click(independent);
    await waitFor(()=>expect(returned.value).toBe(replacement));
    expect(screen.queryByRole("button",{name:"核对采纳回执"})).toBeNull();
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(3);expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
  it("隐藏的真实建议子面板收到编辑器独立回执后复开不再误报待核对",async()=>{
    const f=fixture(), {projectId,chapterId,annotationId}=f.intent.proposal;
    api.childRow={entity:"novel_annotation",id:annotationId,rev:1,deleted:false,updated_at:1,
      fields:{projectId,chapterId,paragraphIndex:0,excerpt:f.intent.proposal.before,note:"合成批注",kind:"annotation",anchorHash:sha(f.intent.proposal.before),
        chapterHash:sha(original),timestamp:1}};
    let observed=false;
    vi.spyOn(document,"hidden","get").mockReturnValue(false);
    // Bind the synthetic receipt to the actual operation created by the child.
    let observedReceipt=f.receipt;
    api.creativeInvoke.mockImplementation(async (cmd,args)=>{
      if(cmd==="novel_annotation_kind_version")return 2;
      if(cmd==="novel_pending_list")return {protocol:1,scope:args.scope,generation:sha("fixture local DB"),items:[],olderCount:0,supportsRetain:true};
      if(cmd==="novel_pending_prepare")return {generation:args.generation,action:args.action,requestId:args.requestId,input:args.input,
        digest:sha("fixture prepared intent"),currentGeneration:true,retained:false};
      if(cmd==="novel_annotation_revision_apply_preview")return {proposal:f.intent.proposal,previewDigest:f.receipt.previewDigest};
      if(cmd===APPLY){observedReceipt={...f.receipt,operationId:args.request.operationId};throw Error("lost reply");}
      if(cmd===RECEIPT)return observed?observedReceipt:null;
      return null;
    });
    const {editor}=await openHost(f);
    fireEvent.click(screen.getByRole("button",{name:"导入外部修改建议"}));
    const raw=JSON.stringify({packageId:f.receipt.packageId,before:f.intent.proposal.before,after:f.intent.proposal.after,reason:f.intent.proposal.reason});
    fireEvent.change(screen.getByRole("textbox",{name:"外部修改建议 JSON"}),{target:{value:raw}});
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));
    await screen.findByRole("button",{name:"核对回执"});
    fireEvent.click(screen.getByRole("button",{name:"收起批注"}));
    const independent=await screen.findByRole("button",{name:"核对采纳回执"});
    observed=true;api.novelChapterGet.mockResolvedValueOnce({chapter:f.updated});
    fireEvent.click(independent);
    await waitFor(()=>expect(editor.value).toBe(replacement));
    await waitFor(()=>expect(screen.queryByRole("button",{name:"核对采纳回执"})).toBeNull());
    fireEvent.click(screen.getByRole("button",{name:"本章批注"}));
    expect(await screen.findByText("原采纳回执已核对。")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(raw);
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(2);expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
  it("跨项目不显示旧项目待核对回执，回到原项目仍可精确只读核对",async()=>{
    const f=fixture(),{view,flush,onNotice}=await openHost(f);
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw Error("lost reply");return null;});
    expect((await apply(f.intent)).status).toBe("unknown");
    expect(await screen.findByRole("button",{name:"核对采纳回执"})).toBeTruthy();
    const other=fixture();
    api.novelChapterGet.mockResolvedValue({chapter:{...other.chapter,title:"其他项目章"}});
    const props=(project:ReturnType<typeof fixture>)=>({projectId:project.projectId,archived:false,initialChapterId:project.chapter.id,onNotice,
      registerFlush:(fn:(()=>Promise<boolean>)|null)=>{flush.current=fn;}});
    view.rerender(<NovelManuscriptPanel {...props(other)} />);
    await screen.findByLabelText("其他项目章正文");
    expect(screen.queryByRole("button",{name:"核对采纳回执"})).toBeNull();
    expect(callCount(APPLY)).toBe(1);expect(callCount(RECEIPT)).toBe(1);
    api.novelVolumeList.mockResolvedValue({volumes:[f.volume]});
    api.novelChapterList.mockResolvedValue({chapters:[f.chapter,f.second],volumes:[f.volume]});
    api.novelChapterGet.mockResolvedValue({chapter:f.chapter});
    view.rerender(<NovelManuscriptPanel {...props(f)} />);
    await screen.findByLabelText("第一章正文");
    fireEvent.click(await screen.findByRole("button",{name:"核对采纳回执"}));
    await waitFor(()=>expect(callCount(RECEIPT)).toBe(2));
    expect(api.creativeInvoke.mock.calls.filter(([cmd])=>cmd===RECEIPT).at(-1)?.[1]).toEqual({
      projectId:f.projectId,chapterId:f.chapter.id,annotationId:f.intent.proposal.annotationId,packageId:f.intent.proposal.packageId,
    });
    expect(callCount(APPLY)).toBe(1);
    await waitFor(()=>expect(screen.getByRole("button",{name:"核对采纳回执"})).toBeTruthy());
  });
  it("回执核对时用户已输入新稿，只记录历史采纳，不覆写本地正文",async()=>{
    const f=fixture(),{editor}=await openHost(f);let observed=false;
    api.creativeInvoke.mockImplementation(async cmd=>{if(cmd===APPLY)throw Error("lost reply");if(cmd===RECEIPT)return observed?f.receipt:null;return null;});
    expect((await apply(f.intent)).status).toBe("unknown");
    fireEvent.change(editor,{target:{value:"作者继续写的未保存稿"}});observed=true;
    let outcome!:AnnotationApplyOutcome;
    await act(async()=>{outcome=await api.handlers!.onCheckApplyReceipt!(annotationApplyReceiptLookup(f.intent));});
    expect(outcome).toEqual({status:"committed",receipt:f.receipt,editorUpdated:false});
    expect(editor.value).toBe("作者继续写的未保存稿");expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
    expect(callCount(APPLY)).toBe(1);expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
  it("已提交但其他作者已再次修改正文，只显示历史回执",async()=>{
    const f=fixture(),{editor}=await openHost(f);
    api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?f.receipt:null);
    api.novelChapterGet.mockResolvedValueOnce({chapter:{...f.updated,content:"另一个作者继续修改",contentSha256:sha("另一个作者继续修改")}});
    expect(await apply(f.intent)).toEqual({status:"committed",receipt:f.receipt,editorUpdated:false});
    expect(editor.value).toBe(original);expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });
  it.each([{epochChanged:true,snapshotAvailable:true},{epochChanged:false,snapshotAvailable:false}])("历史恢复或缺失原稿快照不得更新当前编辑器 %j",async flags=>{
    const f=fixture(),{editor}=await openHost(f);const receipt={...f.receipt,...flags};
    api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?receipt:null);
    expect(await apply(f.intent)).toEqual({status:"committed",receipt,editorUpdated:false});
    expect(editor.value).toBe(original);expect(api.novelChapterGet).toHaveBeenCalledTimes(1);
  });
  it("实际正文指纹与声明不符时拒绝并释放编辑锁",async()=>{
    const f=fixture(),wrong=sha("different content");
    api.novelChapterGet.mockResolvedValue({chapter:{...f.chapter,contentSha256:wrong}});
    const {editor}=await openHost(f);
    const intent={...f.intent,proposal:{...f.intent.proposal,chapterSha256:wrong},request:{...f.intent.request,preview:{...f.intent.request.preview,editorChapterSha256:wrong}}};
    expect((await apply(intent)).status).toBe("rejected");expect(callCount(APPLY)).toBe(0);
    expect(editor.readOnly).toBe(false);expect(editor.value).toBe(original);
  });
});

it("恢复预览在真正采用前由 live mutation guard 阻止，不回写或捕获另一份草稿",async()=>{
  const f=fixture();const project={current:f.projectId},selected={current:stringOrNull(f.chapter.id)},draft={current:"恢复候选"},saved={current:original};
  const onApply=vi.fn(),flush={current:vi.fn(async()=>true)},canApply=vi.fn(()=>true);
  const {result}=renderHook(()=>useManuscriptRecovery({projectId:f.projectId,chapterId:f.chapter.id,ready:true,archived:false,
    project,selected,draft,saved,sha:{current:sha(original)},saving:{current:null},flush,editor:{current:null},rememberPosition:vi.fn(),canApply,onApply}));
  await act(async()=>{await result.current.review();});expect(result.current.preview?.content).toBe("恢复候选");
  canApply.mockReturnValue(false);
  await act(async()=>{expect(await result.current.apply()).toBe(false);});
  expect(onApply).not.toHaveBeenCalled();expect(flush.current).not.toHaveBeenCalled();expect(result.current.preview?.content).toBe("恢复候选");
});
function stringOrNull(value:string):string|null{return value;}

it("verified adoption automatically analyzes the exact persisted snapshot once and hides obsolete results", async () => {
  const f=fixture(),{editor}=await openHost(f);
  const gate=deferred<AnnotationApplyReceipt>();
  api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?gate.promise:null);
  const readback=deferred<{chapter:NovelChapter}>();
  api.novelChapterGet.mockImplementationOnce(()=>readback.promise);
  let pending!:Promise<AnnotationApplyOutcome>;
  act(()=>{pending=api.handlers!.onApply!(f.intent);});
  await waitFor(()=>expect(callCount(APPLY)).toBe(1));
  expect(api.impactInvoke).not.toHaveBeenCalled();
  await act(async()=>{gate.resolve(f.receipt);});
  expect(api.impactInvoke).not.toHaveBeenCalled();
  await act(async()=>{readback.resolve({chapter:f.updated});expect((await pending).status).toBe("committed");});
  await waitFor(()=>expect(api.impactInvoke).toHaveBeenCalledExactlyOnceWith("novel_manuscript_revision_impact_preview",{
    projectId:f.projectId,chapterId:f.chapter.id,fromRevisionId:f.receipt.preSnapshotId,toRevisionId:null,
    expectedFromSha256:f.receipt.chapterSha256Before,expectedToSha256:f.receipt.chapterSha256After,
  }));
  expect(await screen.findByRole("region",{name:"改稿影响分析"})).toBeTruthy();
  expect(editor.value).toBe(replacement);
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  // An ordinary dirty edit permanently retires the previous receipt's view.
  fireEvent.change(editor,{target:{value:"new unsaved draft"}});
  expect(screen.queryByRole("region",{name:"改稿影响分析"})).toBeNull();
  fireEvent.change(editor,{target:{value:replacement}});
  await act(async()=>{});
  expect(api.impactInvoke).toHaveBeenCalledTimes(1);
});

it("unknown or historical adoption never triggers automatic impact analysis",async()=>{
  const first=fixture(),host=await openHost(first);
  api.creativeInvoke.mockImplementation(async cmd=>{
    if(cmd===APPLY)throw new Error("unknown");
    return null;
  });
  expect((await apply(first.intent)).status).toBe("unknown");
  expect(api.impactInvoke).not.toHaveBeenCalled();
  host.view.unmount();
  const next=fixture();
  await openHost(next);
  api.creativeInvoke.mockImplementation(async cmd=>cmd===APPLY?{...next.receipt,epochChanged:true}:null);
  expect(await apply(next.intent)).toMatchObject({status:"committed",editorUpdated:false});
  expect(api.impactInvoke).not.toHaveBeenCalled();
});
