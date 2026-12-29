/** @vitest-environment jsdom */
import {cleanup,fireEvent,render,screen} from "@testing-library/react";
import {afterEach,beforeEach,describe,expect,it,vi} from "vitest";
import {AnnotationRevisionProposalPanel} from "./AnnotationRevisionProposalPanel";
import {creativeInvoke} from "../ipc";
import {copyText} from "../../../lib/clipboard";
import {novelAnnotationKindVersion,type AnnotationRow} from "./annotationIpc";
import {annotationApplyReceiptLookup,type AnnotationApplyHandler,type AnnotationApplyReceiptHandler,type AnnotationApplyObservation} from "./annotationRevisionApplyIpc";
import {resetJournalFixture,annotationTestJournal} from "./annotationPendingHistory.testFixtures";
vi.mock("./novelPendingOperations",async()=>(await import("./annotationPendingHistory.testFixtures")).annotationTestJournal);
beforeEach(resetJournalFixture);
vi.mock("./annotationIpc", ()=>({ novelAnnotationKindVersion: vi.fn() }));
const capability = vi.mocked(novelAnnotationKindVersion);
vi.mock("../ipc",()=>({creativeInvoke:vi.fn()}));
vi.mock("../../../lib/clipboard",()=>({copyText:vi.fn()}));
const invoke=vi.mocked(creativeInvoke), copy=vi.mocked(copyText);
const row:AnnotationRow={entity:"novel_annotation",id:"a",rev:3,deleted:false,updated_at:1,
  fields:{projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"杜衡",note:"增加动作",kind:"annotation",anchorHash:"a".repeat(64),chapterHash:"b".repeat(64),timestamp:1}};
const proposed={packageId:"p1",before:"杜衡",after:"杜衡抬手",reason:"补足动作"};
const preview={...proposed,projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:3,
  chapterRevision:2,chapterSha256:"b".repeat(64),byteStart:0,byteEnd:6,status:"external_proposal_needs_author_review"};
// Legacy means absent kind, not an explicit annotation inferred from nonempty text.
function nonExplicit(kind: "legacy" | "unknown" | "excerpt", source: AnnotationRow = row): AnnotationRow {
  const fields = { ...source.fields };
  if (kind === "legacy") { delete fields.kind; return { ...source, fields }; }
  return { ...source, fields: { ...fields, kind: kind === "unknown" ? "future_kind" : "excerpt" } } as unknown as AnnotationRow;
}

describe("external proposal is preview-only",()=>{
  beforeEach(()=>{capability.mockReset();capability.mockResolvedValue(2);invoke.mockReset();copy.mockReset();copy.mockResolvedValue(true);
    vi.spyOn(document,"hidden","get").mockReturnValue(false);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)}});});
  afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
  function enter(payload=proposed){
    fireEvent.click(screen.getByRole("button",{name:"导入外部修改建议"}));
    fireEvent.change(screen.getByRole("textbox",{name:"外部修改建议 JSON"}),{target:{value:JSON.stringify(payload)}});
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
  }
  it("validates raw proposal first, copies only after rechecking, never writes",async()=>{
    invoke.mockResolvedValue(preview);
    render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    enter();
    expect(await screen.findByText("杜衡抬手")).toBeTruthy();
    expect(copy).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("novel_annotation_revision_proposal_preview",{
      projectId:"p",chapterId:"c",annotationId:"a",expectedAnnotationRevision:3,
      editorChapterSha256:"0".repeat(64),proposalJson:JSON.stringify(proposed)});
    fireEvent.click(screen.getByRole("button",{name:"再次核对并复制替换建议"}));
    expect(await screen.findByText("已复制替换建议，正文与批注均未修改。")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith("杜衡抬手");
    expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_proposal_preview","novel_annotation_revision_proposal_preview"]);
  });
  it("rejects wrong scope and invalidates preview on source change",async()=>{
    invoke.mockResolvedValueOnce({...preview,chapterId:"other"});
    const {rerender}=render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    enter();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    invoke.mockResolvedValueOnce(preview);
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
    expect(await screen.findByText("杜衡抬手")).toBeTruthy();
    rerender(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="修改后" />);
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
  it("author-only mode verifies exact digest, requires an explicit action and retries unknown outcome with same operation",async()=>{
    const pkg="a".repeat(64), previewDigest="d".repeat(64), operationId="00000000-0000-4000-8000-000000000010";
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const verified={...preview,packageId:pkg};
    invoke.mockResolvedValue({proposal:verified,previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"尚未确认采纳结果"});
    render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" onApply={onApply}/>);
    const payload={...proposed,packageId:pkg};
    enter(payload);await screen.findByText("杜衡抬手");
    expect(onApply).not.toHaveBeenCalled();expect(randomUUID).not.toHaveBeenCalled();
    expect(invoke.mock.calls[0]).toEqual(["novel_annotation_revision_apply_preview",{request:{projectId:"p",chapterId:"c",annotationId:"a",expectedAnnotationRevision:3,editorChapterSha256:"0".repeat(64),source:{kind:"manual_import",proposalJson:JSON.stringify(payload)}}}]);
    fireEvent.click(screen.getByRole("button",{name:"采纳并保存原稿快照"}));
    await screen.findByText("尚未确认采纳结果");
    expect(onApply.mock.calls[0][0]).toMatchObject({request:{packageId:pkg,previewDigest,operationId},proposal:verified,capturedDraft:"杜衡"});
    fireEvent.click(screen.getByRole("button",{name:"核对并重试采纳"}));
    await screen.findByText("尚未确认采纳结果");
    expect(onApply.mock.calls[1][0].request).toEqual(onApply.mock.calls[0][0].request);
    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(copy).not.toHaveBeenCalled();expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_apply_preview"]);
  });
  it("unknown commit retains read-only receipt lookup after hiding and source invalidation",async()=>{
    const operationId="00000000-0000-4000-8000-000000000020", packageId="a".repeat(64), previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const payload={...proposed,packageId};invoke.mockResolvedValue({proposal:{...preview,packageId},previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>().mockResolvedValue({status:"unknown",message:"尚未观察到回执"});
    const props={projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true,onApply,onCheckApplyReceipt};
    const view=render(<AnnotationRevisionProposalPanel kindCapability {...props}/>);enter(payload);
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    expect((screen.getByRole("button",{name:"核对并预览建议"}) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button",{name:"再次核对并复制替换建议"}) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} draft="新的正文" visible={false}/>);
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} draft="新的正文"/>);
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(JSON.stringify(payload));
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"核对回执"}));await screen.findByText("尚未观察到回执");
    expect(onCheckApplyReceipt.mock.calls[0][0]).toMatchObject({operationId,packageId,previewDigest,chapterId:"c",annotationId:"a",source:"manual_import",responseId:null});
    expect(JSON.stringify(onCheckApplyReceipt.mock.calls[0][0])).not.toContain("proposalJson");
    expect(onApply).toHaveBeenCalledTimes(1);expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("explicitly retains an uncertain adoption, preserves the pasted JSON, and does not retry the old package",async()=>{
    const oldId="00000000-0000-4000-8000-000000000071",newId="00000000-0000-4000-8000-000000000072";
    const randomUUID=vi.fn().mockReturnValueOnce(oldId).mockReturnValueOnce(newId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const packageId="a".repeat(64),previewDigest="d".repeat(64);
    const payload={...proposed,packageId};
    invoke.mockResolvedValue({proposal:{...preview,packageId},previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" onApply={onApply}/>);
    enter(payload);
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));
    await screen.findByText("采纳响应丢失");
    fireEvent.click(screen.getByRole("button",{name:"保留旧采纳，允许其他证据包"}));
    await screen.findByText(/原采纳仍待核对，已保留/);
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    const text=screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement;
    expect(text.value).toBe(JSON.stringify(payload));expect(text.disabled).toBe(false);
    const scope={projectId:"p",targetKind:"annotation" as const,targetId:"a",parentId:"c"};
    const original=(await annotationTestJournal.novelPendingList(scope)).items[0];
    expect(original).toMatchObject({requestId:oldId,retained:true});
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));
    await screen.findByText(/同一证据已有待核对请求/);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect((await annotationTestJournal.novelPendingList(scope)).items).toEqual([original]);
  });
  it("rechecks the exact pending preview after closing and reopening without ever minting a new operation",async()=>{
    const operationId="00000000-0000-4000-8000-000000000060",packageId="a".repeat(64),previewDigest="d".repeat(64);
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const payload={...proposed,packageId};const checked={proposal:{...preview,packageId},previewDigest};
    invoke.mockResolvedValue(checked);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const props={projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true,onApply};
    const view=render(<AnnotationRevisionProposalPanel kindCapability {...props}/>);enter(payload);
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} visible={false}/>);
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props}/>);
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    invoke.mockResolvedValueOnce({...checked,previewDigest:"f".repeat(64)});
    fireEvent.click(screen.getByRole("button",{name:"重新核对原建议"}));await screen.findByText(/不能重试采纳/);
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    expect(onApply).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button",{name:"重新核对原建议"}));
    fireEvent.click(await screen.findByRole("button",{name:"核对并重试采纳"}));
    await screen.findByText("采纳响应丢失");
    expect(onApply).toHaveBeenCalledTimes(2);
    expect(onApply.mock.calls[1][0].request).toEqual(onApply.mock.calls[0][0].request);
    expect(randomUUID).toHaveBeenCalledTimes(1);expect(copy).not.toHaveBeenCalled();
  });
  it("independent exact observation settles only matching pending operation with historical status and retained input",async()=>{
    const operationId="00000000-0000-4000-8000-000000000040", packageId="a".repeat(64),previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const payload={...proposed,packageId};invoke.mockResolvedValue({proposal:{...preview,packageId},previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>();
    const props={projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true,onApply,onCheckApplyReceipt};
    const view=render(<AnnotationRevisionProposalPanel kindCapability {...props}/>);enter(payload);
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    const lookup=annotationApplyReceiptLookup(onApply.mock.calls[0][0]);
    const observedReceipt:AnnotationApplyObservation={status:"committed",editorUpdated:false,receipt:{...lookup,
      preSnapshotId:"00000000-0000-4000-8000-000000000041",chapterRevisionAfter:3,chapterSha256After:"e".repeat(64),
      appliedAt:"2026-12-28T00:00:00Z",replayed:false,epochChanged:true,snapshotAvailable:true}};
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} draft="新的正文" observedReceipt={{...observedReceipt,receipt:{...observedReceipt.receipt,previewDigest:"f".repeat(64)}}}/>);
    expect(screen.getByRole("button",{name:"核对回执"})).toBeTruthy();
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} draft="新的正文" visible={false} observedReceipt={observedReceipt}/>);
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} draft="新的正文" observedReceipt={observedReceipt}/>);
    expect(await screen.findByText("这是恢复前的历史采纳回执，当前正文未更新。")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(JSON.stringify(payload));
    expect(onApply).toHaveBeenCalledTimes(1);expect(onCheckApplyReceipt).not.toHaveBeenCalled();expect(invoke).toHaveBeenCalledTimes(1);
  });
  it("preserves typed JSON when same annotation source changes but invalidates adoption",async()=>{
    const onApply=vi.fn<AnnotationApplyHandler>();
    invoke.mockResolvedValue({proposal:{...preview,packageId:"a".repeat(64)},previewDigest:"d".repeat(64)});
    const {rerender}=render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" visible onApply={onApply}/>);
    const payload={...proposed,packageId:"a".repeat(64)};
    enter(payload);await screen.findByRole("button",{name:"采纳并保存原稿快照"});
    rerender(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={row} draft="作者又修改了正文" visible onApply={onApply}/>);
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(JSON.stringify(payload));
    expect(screen.queryByRole("button",{name:"采纳并保存原稿快照"})).toBeNull();expect(onApply).not.toHaveBeenCalled();
  });

  it.each(["legacy","unknown","excerpt"] as const)("forbids new proposal import/preview for %s even with a nonempty note",kind=>{
    render(<AnnotationRevisionProposalPanel kindCapability projectId="p" chapterId="c" row={nonExplicit(kind)} draft="杜衡"/>);
    const button=screen.getByRole("button",{name:"导入外部修改建议"}) as HTMLButtonElement;
    expect(button.disabled).toBe(true);fireEvent.click(button);
    expect(screen.queryByRole("textbox",{name:"外部修改建议 JSON"})).toBeNull();
    expect(invoke).not.toHaveBeenCalled();expect(copy).not.toHaveBeenCalled();
  });
  it("retains pasted JSON read-only and pending exact lookup after a record loses explicit annotation eligibility",async()=>{
    const operationId="00000000-0000-4000-8000-000000000070",packageId="a".repeat(64),previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const payload={...proposed,packageId};
    invoke.mockResolvedValue({proposal:{...preview,packageId},previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>().mockResolvedValue({status:"unknown",message:"尚未观察到回执"});
    const props={projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true,onApply,onCheckApplyReceipt};
    const view=render(<AnnotationRevisionProposalPanel kindCapability {...props}/>);enter(payload);
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    view.rerender(<AnnotationRevisionProposalPanel kindCapability {...props} row={nonExplicit("excerpt")}/>);
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    const text=screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement;
    expect(text.value).toBe(JSON.stringify(payload));expect(text.readOnly).toBe(true);
    expect((screen.getByRole("button",{name:"重新核对原建议"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"收起"}));
    fireEvent.click(screen.getByRole("button",{name:"查看已保留建议"}));
    expect((screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement).value).toBe(JSON.stringify(payload));
    fireEvent.click(screen.getByRole("button",{name:"核对回执"}));
    await screen.findByText("尚未观察到回执");
    expect(onCheckApplyReceipt.mock.calls[0][0]).toEqual(annotationApplyReceiptLookup(onApply.mock.calls[0][0]));
    expect(invoke).toHaveBeenCalledTimes(1);expect(onApply).toHaveBeenCalledOnce();expect(copy).not.toHaveBeenCalled();
  });

  it("denies old-host previews and rechecks capability before a previously verified new adoption",async()=>{
    const operationId="00000000-0000-4000-8000-000000000080",packageId="a".repeat(64),previewDigest="d".repeat(64);
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const payload={...proposed,packageId};
    invoke.mockResolvedValue({proposal:{...preview,packageId},previewDigest});
    const onApply=vi.fn<AnnotationApplyHandler>();
    const props={projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true,onApply};
    const view=render(<AnnotationRevisionProposalPanel {...props}/>);
    expect((screen.getByRole("button",{name:"导入外部修改建议"}) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<AnnotationRevisionProposalPanel {...props} kindCapability/>);
    capability.mockResolvedValueOnce(1);
    enter(payload);await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(invoke).not.toHaveBeenCalled();expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"核对并预览建议"}));
    await screen.findByRole("button",{name:"采纳并保存原稿快照"});
    capability.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_apply_preview"]);
    expect(onApply).not.toHaveBeenCalled();expect(randomUUID).not.toHaveBeenCalled();expect(capability).toHaveBeenCalledTimes(3);
  });

});
