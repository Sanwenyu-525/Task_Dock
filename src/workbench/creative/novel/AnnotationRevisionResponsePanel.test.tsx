/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationRevisionResponsePanel } from "./AnnotationRevisionResponsePanel";
import { AnnotationRevisionEvidenceAction } from "./AnnotationRevisionEvidenceAction";
import { creativeInvoke } from "../ipc";
import { copyText } from "../../../lib/clipboard";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";
import { annotationApplyReceiptLookup, type AnnotationApplyHandler, type AnnotationApplyReceiptHandler, type AnnotationApplyObservation } from "./annotationRevisionApplyIpc";

import {resetJournalFixture} from "./annotationPendingHistory.testFixtures";
vi.mock("./novelPendingOperations",async()=>(await import("./annotationPendingHistory.testFixtures")).annotationTestJournal);
beforeEach(resetJournalFixture);
vi.mock("./annotationIpc", ()=>({ novelAnnotationKindVersion: vi.fn() }));
const capability = vi.mocked(novelAnnotationKindVersion);
vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
vi.mock("../../../lib/clipboard", () => ({ copyText: vi.fn() }));
const invoke = vi.mocked(creativeInvoke);
const copy = vi.mocked(copyText);
const row: AnnotationRow = { entity:"novel_annotation", id:"a", rev:3, deleted:false, updated_at:1,
  fields:{projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"杜衡",note:"增加动作",kind:"annotation",
    anchorHash:"a".repeat(64),chapterHash:"b".repeat(64),timestamp:1}};
const receipt = { id:"response",requestId:"r",handoffId:"h",projectId:"p",chapterId:"c",annotationId:"a",
  annotationRevision:3,packageId:"pkg",chapterRevision:2,chapterSha256:"b".repeat(64),targetAgentId:"agent",
  receivedAt:"now",status:"recorded" };
const proposal = { packageId:"pkg",projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:3,
  chapterRevision:2,chapterSha256:"b".repeat(64),before:"杜衡",after:"杜衡抬手",reason:"补动作",
  status:"external_proposal_needs_author_review" };
const props = {projectId:"p",chapterId:"c",row,draft:"杜衡",visible:true};
const list = "novel_annotation_revision_response_list";
const preview = "novel_annotation_revision_response_preview";
let focused = true;
let hidden = false;
function mockResponses() {
  invoke.mockImplementation(async command => command === list ? [receipt] as never : proposal as never);
}

// Legacy means absent kind, not an explicit annotation inferred from nonempty text.
function nonExplicit(kind: "legacy" | "unknown" | "excerpt", source: AnnotationRow = row): AnnotationRow {
  const fields = { ...source.fields };
  if (kind === "legacy") { delete fields.kind; return { ...source, fields }; }
  return { ...source, fields: { ...fields, kind: kind === "unknown" ? "future_kind" : "excerpt" } } as unknown as AnnotationRow;
}

describe("private Agent response is author preview only", () => {
  beforeEach(() => {
    capability.mockReset();capability.mockResolvedValue(2);focused = true; hidden = false; invoke.mockReset(); copy.mockReset(); copy.mockResolvedValue(true);
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    vi.stubGlobal("crypto", {subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)}});
  });
  afterEach(() => {cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();});
  it("discovers a scoped metadata receipt, requires explicit preview, and revalidates copy", async () => {
    mockResponses();
    render(<AnnotationRevisionResponsePanel kindCapability {...props} />);
    expect(await screen.findByText("Agent 建议已返回")).toBeTruthy();
    expect(invoke.mock.calls.map(c => c[0])).toEqual([list]);
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    fireEvent.click(screen.getByRole("button", {name:"预览 Agent 修改建议 agent"}));
    expect(await screen.findByText("杜衡抬手")).toBeTruthy();
    expect(invoke).toHaveBeenCalledWith(preview,{
      projectId:"p",chapterId:"c",annotationId:"a",expectedAnnotationRevision:3,
      editorChapterSha256:"0".repeat(64),responseId:"response"
    });
    expect(copy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"再次核对并复制替换建议"}));
    expect(await screen.findByText("已复制替换建议，正文与批注均未修改。")).toBeTruthy();
    expect(copy).toHaveBeenCalledWith("杜衡抬手");
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list,preview,preview]);
  });
  it("does not poll while collapsed or unfocused; drops late list results and refreshes on focus", async () => {
    let finish!: (value: unknown)=>void;
    invoke.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}) as never);
    mockResponses();
    const {rerender}=render(<AnnotationRevisionResponsePanel kindCapability {...props} visible={false}/>);
    expect(invoke).not.toHaveBeenCalled();
    focused=false;
    rerender(<AnnotationRevisionResponsePanel kindCapability {...props}/>);
    expect(invoke).not.toHaveBeenCalled();
    focused=true;
    await act(async()=>{window.dispatchEvent(new Event("focus"));});
    await waitFor(()=>expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]));
    hidden=true;
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));finish([receipt]);});
    expect(screen.queryByText("Agent 建议已返回")).toBeNull();
    hidden=false;
    await act(async()=>{document.dispatchEvent(new Event("visibilitychange"));});
    expect(await screen.findByText("Agent 建议已返回")).toBeTruthy();
    rerender(<AnnotationRevisionResponsePanel kindCapability {...props} visible={false}/>);
    expect(screen.queryByText("Agent 建议已返回")).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list,list]);
  });
  it("ignores stale preview on source change and only shows historical metadata without a preview action", async () => {
    let finish!: (value: unknown)=>void;
    invoke.mockImplementation(async command => command===list ? [receipt] as never : new Promise(resolve=>{finish=resolve;}) as never);
    const {rerender}=render(<AnnotationRevisionResponsePanel kindCapability {...props}/>);
    await screen.findByText("Agent 建议已返回");
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    await waitFor(()=>expect(invoke.mock.calls.some(c=>c[0]===preview)).toBe(true));
    invoke.mockImplementation(async()=>[{...receipt,status:"stale"}] as never);
    rerender(<AnnotationRevisionResponsePanel kindCapability {...props} draft="新版正文"/>);
    await act(async()=>{finish(proposal);});
    expect(await screen.findByText("历史版本")).toBeTruthy();
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    expect(screen.queryByRole("button",{name:"预览 Agent 修改建议 agent"})).toBeNull();
    expect(copy).not.toHaveBeenCalled();
  });
  it("rejects a mismatched project receipt and never opens a private preview",async()=>{
    invoke.mockResolvedValue([{...receipt,projectId:"other"}] as never);
    render(<AnnotationRevisionResponsePanel kindCapability {...props}/>);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Agent 建议已返回")).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]);
  });
  it("keeps the independent manual JSON draft while automatic private receipt arrives",async()=>{
    let finish!: (value: unknown)=>void;
    invoke.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}) as never);
    mockResponses();
    render(<AnnotationRevisionEvidenceAction kindCapability {...props}/>);
    await waitFor(()=>expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]));
    fireEvent.click(screen.getByRole("button",{name:"导入外部修改建议"}));
    const text=screen.getByRole("textbox",{name:"外部修改建议 JSON"}) as HTMLTextAreaElement;
    fireEvent.change(text,{target:{value:"作者未完成的 JSON 草稿"}});
    await act(async()=>{finish([receipt]);});
    expect(await screen.findByText("Agent 建议已返回")).toBeTruthy();
    expect(text.value).toBe("作者未完成的 JSON 草稿");
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]);
  });
  it("unknown Agent adoption remains queryable after response becomes stale and old preview disappears",async()=>{
    const packageId="a".repeat(64), responseId="00000000-0000-4000-8000-000000000021",operationId="00000000-0000-4000-8000-000000000022",previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};let stale=false;
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId,status:stale?"stale":"recorded"}] as never:checked as never);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>().mockResolvedValue({status:"unknown",message:"尚未观察到回执"});
    const view=render(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    await screen.findByText("Agent 建议已返回");fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    stale=true;view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} draft="更新正文" visible={false} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} draft="更新正文" onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    await screen.findByText("历史版本");expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"核对回执"}));await screen.findByText("尚未观察到回执");
    expect(onCheckApplyReceipt.mock.calls[0][0]).toMatchObject({operationId,packageId,previewDigest,source:"agent_response",responseId});
    expect(JSON.stringify(onCheckApplyReceipt.mock.calls[0][0])).not.toContain("proposalJson");expect(onApply).toHaveBeenCalledTimes(1);
  });
  it("independent observation matches exact Agent response before clearing hidden pending state",async()=>{
    const packageId="a".repeat(64),responseId="00000000-0000-4000-8000-000000000051",operationId="00000000-0000-4000-8000-000000000052",previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};let stale=false;
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId,status:stale?"stale":"recorded"}] as never:checked as never);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>();
    const view=render(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    await screen.findByText("Agent 建议已返回");fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    const lookup=annotationApplyReceiptLookup(onApply.mock.calls[0][0]);
    const observedReceipt:AnnotationApplyObservation={status:"committed",editorUpdated:false,receipt:{...lookup,
      preSnapshotId:"00000000-0000-4000-8000-000000000053",chapterRevisionAfter:lookup.chapterRevisionBefore+1,
      chapterSha256After:"e".repeat(64),appliedAt:"2026-12-28T00:00:00Z",replayed:false,epochChanged:false,snapshotAvailable:false}};
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}
      observedReceipt={{...observedReceipt,receipt:{...observedReceipt.receipt,responseId:"00000000-0000-4000-8000-000000000054"}}}/>);
    expect(screen.getByRole("button",{name:"核对回执"})).toBeTruthy();
    stale=true;view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} draft="更新正文" visible={false} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt} observedReceipt={observedReceipt}/>);
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} draft="更新正文" onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt} observedReceipt={observedReceipt}/>);
    expect(await screen.findByText("采纳回执存在，但原稿快照未通过校验；请检查备份。")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"核对回执"})).toBeNull();expect(onApply).toHaveBeenCalledTimes(1);expect(onCheckApplyReceipt).not.toHaveBeenCalled();
  });
  it("rechecks only the original response after a pending preview is dismissed",async()=>{
    const packageId="a".repeat(64),responseId="00000000-0000-4000-8000-000000000061",operationId="00000000-0000-4000-8000-000000000062",previewDigest="d".repeat(64);
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};
    let changed=false;
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId},{...receipt,id:"other-response",packageId,targetAgentId:"other"}] as never
      : (changed?{...checked,previewDigest:"f".repeat(64)}:checked) as never);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const view=render(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply}/>);
    await screen.findByText("Agent 建议已返回");fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} visible={false} onApply={onApply}/>);
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply}/>);
    await screen.findByText("Agent 建议已返回");
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    expect((screen.getByRole("button",{name:"预览 Agent 修改建议 other"}) as HTMLButtonElement).disabled).toBe(true);
    changed=true;
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));await screen.findByText(/不能重试采纳/);
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    expect(onApply).toHaveBeenCalledTimes(1);
    changed=false;
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    fireEvent.click(await screen.findByRole("button",{name:"核对并重试采纳"}));
    await waitFor(()=>expect(onApply).toHaveBeenCalledTimes(2));
    expect(onApply.mock.calls[1][0].request).toEqual(onApply.mock.calls[0][0].request);
    expect(randomUUID).toHaveBeenCalledTimes(1);expect(copy).not.toHaveBeenCalled();
  });
  it("returned Agent proposal is never auto-applied; explicit adoption uses source ID and same retry operation", async () => {
    const packageId="a".repeat(64), responseId="00000000-0000-4000-8000-000000000011", operationId="00000000-0000-4000-8000-000000000012", previewDigest="d".repeat(64);
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId}] as never:checked as never);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"回执尚未确认"});
    render(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply}/>);
    await screen.findByText("Agent 建议已返回");expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    await screen.findByRole("button",{name:"采纳并保存原稿快照"});expect(onApply).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("novel_annotation_revision_apply_preview",{request:{projectId:"p",chapterId:"c",annotationId:"a",expectedAnnotationRevision:3,editorChapterSha256:"0".repeat(64),source:{kind:"agent_response",responseId}}});
    fireEvent.click(screen.getByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("回执尚未确认");
    expect(onApply.mock.calls[0][0]).toMatchObject({request:{packageId,previewDigest,operationId,preview:{source:{kind:"agent_response",responseId}}},capturedDraft:"杜衡"});
    fireEvent.click(screen.getByRole("button",{name:"核对并重试采纳"}));await waitFor(()=>expect(onApply).toHaveBeenCalledTimes(2));
    expect(onApply.mock.calls[1][0].request).toEqual(onApply.mock.calls[0][0].request);expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(copy).not.toHaveBeenCalled();
  });

  it.each(["legacy","unknown","excerpt"] as const)("offers only read-only historical metadata for %s even if an old host says recorded",async kind=>{
    mockResponses();
    const onApply=vi.fn<AnnotationApplyHandler>();
    render(<AnnotationRevisionResponsePanel kindCapability {...props} row={nonExplicit(kind)} onApply={onApply}/>);
    expect(await screen.findByText("Agent 历史建议记录")).toBeTruthy();
    expect(screen.getByText("当前不可核对")).toBeTruthy();
    expect(screen.queryByRole("button",{name:"预览 Agent 修改建议 agent"})).toBeNull();
    expect(screen.queryByText("杜衡抬手")).toBeNull();
    expect(invoke.mock.calls.map(c=>c[0])).toEqual([list]);
    expect(onApply).not.toHaveBeenCalled();expect(copy).not.toHaveBeenCalled();
  });
  it("invalidates old Agent adoption previews when type changes but retains an exact pending receipt check",async()=>{
    const packageId="a".repeat(64),responseId="00000000-0000-4000-8000-000000000071",operationId="00000000-0000-4000-8000-000000000072",previewDigest="d".repeat(64);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn(()=>operationId)});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId}] as never:checked as never);
    const onApply=vi.fn<AnnotationApplyHandler>().mockResolvedValue({status:"unknown",message:"采纳响应丢失"});
    const onCheckApplyReceipt=vi.fn<AnnotationApplyReceiptHandler>().mockResolvedValue({status:"unknown",message:"尚未观察到回执"});
    const view=render(<AnnotationRevisionResponsePanel kindCapability {...props} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    await screen.findByText("Agent 建议已返回");fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    fireEvent.click(await screen.findByRole("button",{name:"采纳并保存原稿快照"}));await screen.findByText("采纳响应丢失");
    view.rerender(<AnnotationRevisionResponsePanel kindCapability {...props} row={nonExplicit("excerpt")} onApply={onApply} onCheckApplyReceipt={onCheckApplyReceipt}/>);
    await screen.findByText("Agent 历史建议记录");
    expect(screen.queryByRole("button",{name:"核对并重试采纳"})).toBeNull();
    expect(screen.queryByRole("button",{name:"预览 Agent 修改建议 agent"})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"核对回执"}));await screen.findByText("尚未观察到回执");
    expect(onCheckApplyReceipt.mock.calls[0][0]).toEqual(annotationApplyReceiptLookup(onApply.mock.calls[0][0]));
    expect(invoke.mock.calls.filter(c=>c[0]!==list)).toHaveLength(1);
    expect(onApply).toHaveBeenCalledOnce();expect(copy).not.toHaveBeenCalled();
  });

  it("keeps old-host typed receipt metadata read-only and rechecks support before fresh preview/adoption",async()=>{
    const packageId="a".repeat(64),responseId="00000000-0000-4000-8000-000000000081",operationId="00000000-0000-4000-8000-000000000082",previewDigest="d".repeat(64);
    const randomUUID=vi.fn(()=>operationId);
    vi.stubGlobal("crypto",{subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID});
    const checked={proposal:{...proposal,packageId,byteStart:0,byteEnd:6},previewDigest};
    invoke.mockImplementation(async cmd=>cmd===list?[{...receipt,id:responseId,packageId}] as never:checked as never);
    const onApply=vi.fn<AnnotationApplyHandler>();
    const view=render(<AnnotationRevisionResponsePanel {...props} onApply={onApply}/>);
    await screen.findByText("Agent 历史建议记录");
    expect(screen.queryByRole("button",{name:"预览 Agent 修改建议 agent"})).toBeNull();
    expect(capability).not.toHaveBeenCalled();
    view.rerender(<AnnotationRevisionResponsePanel {...props} onApply={onApply} kindCapability/>);
    await screen.findByText("Agent 建议已返回");
    capability.mockResolvedValueOnce(1);
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(invoke.mock.calls.every(c=>c[0]===list)).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"预览 Agent 修改建议 agent"}));
    await screen.findByRole("button",{name:"采纳并保存原稿快照"});
    capability.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button",{name:"采纳并保存原稿快照"}));
    await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(invoke.mock.calls.filter(c=>c[0]!==list).map(c=>c[0])).toEqual(["novel_annotation_revision_apply_preview"]);
    expect(onApply).not.toHaveBeenCalled();expect(randomUUID).not.toHaveBeenCalled();expect(capability).toHaveBeenCalledTimes(3);
  });

});
