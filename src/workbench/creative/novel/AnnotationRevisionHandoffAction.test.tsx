/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationRevisionHandoffAction } from "./AnnotationRevisionHandoffAction";
import { creativeInvoke } from "../ipc";
import { novelAnnotationKindVersion, type AnnotationRow } from "./annotationIpc";

import {resetJournalFixture,annotationTestJournal} from "./annotationPendingHistory.testFixtures";
import {AnnotationPendingHistory} from "./AnnotationPendingHistoryView";
vi.mock("./novelPendingOperations",async()=>(await import("./annotationPendingHistory.testFixtures")).annotationTestJournal);
beforeEach(resetJournalFixture);
vi.mock("./annotationIpc", ()=>({ novelAnnotationKindVersion: vi.fn() }));
const capability = vi.mocked(novelAnnotationKindVersion);
vi.mock("../ipc", () => ({ creativeInvoke: vi.fn() }));
const invoke = vi.mocked(creativeInvoke);
const row: AnnotationRow = {entity:"novel_annotation",id:"a",rev:3,deleted:false,updated_at:1,
  fields:{projectId:"p",chapterId:"c",paragraphIndex:0,excerpt:"杜衡",note:"私有意见",kind:"annotation",
    anchorHash:"a".repeat(64),chapterHash:"b".repeat(64),timestamp:1}};
const evidence={packageId:"handoff-package",projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:3,
  chapterRevision:2,chapterSha256:"b".repeat(64),paragraphIndex:0,quote:"杜衡",note:"私有意见",byteStart:0,byteEnd:6,providerStatus:"external_agent_manual"};
const agent={rowId:"target-row",agentId:"target",displayName:"作者 Agent"};
const receipt={id:"op-1",projectId:"p",chapterId:"c",annotationId:"a",annotationRevision:3,
  packageId:evidence.packageId,chapterRevision:2,chapterSha256:evidence.chapterSha256,
  targetAgentRowId:agent.rowId,targetAgentId:agent.agentId,handoffId:"handoff-1",createdAt:"now"};

// Legacy means absent kind, not an explicit annotation inferred from nonempty text.
function nonExplicit(kind: "legacy" | "unknown" | "excerpt", source: AnnotationRow = row): AnnotationRow {
  const fields = { ...source.fields };
  if (kind === "legacy") { delete fields.kind; return { ...source, fields }; }
  return { ...source, fields: { ...fields, kind: kind === "unknown" ? "future_kind" : "excerpt" } } as unknown as AnnotationRow;
}

describe("explicit private annotation handoff",()=>{
  beforeEach(()=>{capability.mockReset();capability.mockResolvedValue(2);invoke.mockReset();vi.stubGlobal("crypto",{
    subtle:{digest:vi.fn().mockResolvedValue(new Uint8Array(32).buffer)},randomUUID:vi.fn().mockReturnValue("op-1")
  });});
  afterEach(()=>{cleanup();vi.unstubAllGlobals();});
  const open=async()=>{
    const button=screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement;
    await waitFor(()=>expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await screen.findByRole("combobox",{name:"指定接收 Agent"});
  };
  const choose=()=>{
    fireEvent.click(screen.getByRole("combobox",{name:"指定接收 Agent"}));
    fireEvent.click(screen.getByRole("option",{name:/作者 Agent/}));
  };
  it("does not submit until explicit recipient selection and confirmation, retries exact unknown result without content",async()=>{
    invoke.mockImplementation(async (command)=> {
      if(command==="novel_annotation_revision_evidence")return evidence as never;
      if(command==="novel_annotation_revision_agents")return [agent] as never;
      const count=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request").length;
      if(count===1)throw new Error("transport unknown");
      return receipt as never;
    });
    render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    await open();
    const confirm=screen.getByRole("button",{name:"确认创建待处理交接"}) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(invoke.mock.calls).toHaveLength(2);
    choose();
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);
    await screen.findByRole("alert");
    const first=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request")[0][1];
    expect(JSON.stringify(first)).not.toContain("私有意见");
    expect(JSON.stringify(first)).not.toContain("杜衡");
    fireEvent.click(screen.getByRole("button",{name:"重试原修改交接"}));
    expect(await screen.findByText("已记录交接")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("未启动 Agent");
    expect(screen.getByText("仅指定且获授权的 Agent 可读证据；不自动启动或改写正文。")).toBeTruthy();
    expect(screen.getByText("私有建议可直接返回此处；也可手动导入。")).toBeTruthy();
    const details=screen.getByRole("button",{name:"交接详情"});
    expect(details.getAttribute("aria-expanded")).toBe("false");
    const id=screen.getByText("handoff-1",{exact:true});
    expect(id.closest(".ui-inline-content")?.hasAttribute("hidden")).toBe(true);
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(id.closest(".ui-inline-content")?.hasAttribute("hidden")).toBe(false);
    expect(screen.getByText("taskdock agent handoff evidence handoff-1",{exact:true})).toBeTruthy();
    expect(screen.getByText("不得在通用报告或共享位置返回建议。")).toBeTruthy();
    fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request")[1][1]).toEqual(first);
  });
  it("has no eligible agent and invalidates prepared authorization when source changes",async()=>{
    invoke.mockImplementation(async command=>command==="novel_annotation_revision_agents"? [] as never:evidence as never);
    const {rerender}=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    await open();
    expect(await screen.findByText(/暂无符合权限要求/)).toBeTruthy();
    expect((screen.getByRole("button",{name:"确认创建待处理交接"}) as HTMLButtonElement).disabled).toBe(true);
    rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={row} draft="修改了" />);
    await waitFor(()=>expect(screen.queryByRole("button",{name:"确认创建待处理交接"})).toBeNull());
    expect(invoke.mock.calls.every(c=>c[0]!=="novel_annotation_revision_request")).toBe(true);
  });
  it.each(["legacy", "unknown", "excerpt"] as const)("does not generate handoff evidence for %s", kind => {
    render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={nonExplicit(kind)} draft="杜衡" />);
    const button=screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement;
    expect(button.disabled).toBe(true);fireEvent.click(button);
    expect(invoke).not.toHaveBeenCalled();
  });
  it("invalidates a prepared recipient when the author intent is no longer explicit",async()=>{
    invoke.mockImplementation(async command=>command==="novel_annotation_revision_agents"? [agent] as never:evidence as never);
    const view=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡" />);
    await open();choose();
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={nonExplicit("excerpt")} draft="杜衡" />);
    expect(screen.queryByRole("button",{name:"确认创建待处理交接"})).toBeNull();
    expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(true);
    expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_evidence","novel_annotation_revision_agents"]);
  });
  it("keeps frozen historical requests and only checks exact original parameters after a real v2 host response",async()=>{
    const frozenRow={...row,id:"history-annotation"};
    const frozenEvidence={...evidence,annotationId:frozenRow.id,packageId:"history-package"};
    const frozenReceipt={...receipt,annotationId:frozenRow.id,packageId:frozenEvidence.packageId};
    let version: number|string|null=2;
    capability.mockImplementation(async()=>version as never);
    let responseOkay=false;
    invoke.mockImplementation(async command => {
      if(command==="novel_annotation_revision_evidence")return frozenEvidence as never;
      if(command==="novel_annotation_revision_agents")return [agent] as never;
      if(responseOkay)return frozenReceipt as never;
      throw new Error("transport unknown");
    });
    const view=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={frozenRow} draft="杜衡" />);
    await open();choose();fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));
    await screen.findByRole("alert");
    const frozen=invoke.mock.calls.find(c=>c[0]==="novel_annotation_revision_request")![1];
    version=1;
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={nonExplicit("legacy",frozenRow)} draft="杜衡" />);
    expect(screen.getByText("op-1",{exact:true})).toBeTruthy();
    const replay=()=>fireEvent.click(screen.getByRole("button",{name:"核对原交接回执"}));
    replay();await screen.findByText(/当前版本无法安全核对原交接/);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request")).toHaveLength(1);
    version="2";replay();await screen.findByText(/当前版本无法安全核对原交接/);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request")).toHaveLength(1);
    version=2;responseOkay=true;replay();
    await screen.findByText("历史交接已记录");
    const calls=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request");
    expect(calls).toHaveLength(1);expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request_receipt").map(c=>c[1])).toEqual([frozen]);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_evidence")).toHaveLength(1);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button",{name:"核对原交接回执"})).toBeNull();
  });

  it("rechecks host support both before preparing fresh evidence and before creating a handoff",async()=>{
    capability.mockResolvedValueOnce(1);
    invoke.mockImplementation(async command=>command==="novel_annotation_revision_agents" ? [agent] as never:evidence as never);
    const view=render(<AnnotationRevisionHandoffAction kindCapability={false} projectId="p" chapterId="c" row={row} draft="杜衡"/>);
    expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(true);
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={row} draft="杜衡"/>);
    await waitFor(()=>expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button",{name:"建立 Agent 修改交接"}));
    await screen.findByText(/运行版本未核实批注修改能力，请刷新后重试/);
    expect(invoke).not.toHaveBeenCalled();expect(crypto.randomUUID).not.toHaveBeenCalled();
    await open();choose();
    capability.mockRejectedValueOnce(new Error("版本查询失败"));
    fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));
    await screen.findByText(/版本查询失败/);
    expect(invoke.mock.calls.map(c=>c[0])).toEqual(["novel_annotation_revision_evidence","novel_annotation_revision_agents"]);
    expect(capability).toHaveBeenCalledTimes(3);expect(crypto.randomUUID).not.toHaveBeenCalled();
  });

  it("shows an uncertain original request after same-annotation note/manuscript revision changes and blocks fresh evidence",async()=>{
    const originalRow={...row,id:"same-note-history"};
    const originalEvidence={...evidence,annotationId:originalRow.id,packageId:"same-note-original-package"};
    const originalReceipt={...receipt,annotationId:originalRow.id,packageId:originalEvidence.packageId};
    let observed=false;
    invoke.mockImplementation(async command=>{
      if(command==="novel_annotation_revision_evidence")return originalEvidence as never;
      if(command==="novel_annotation_revision_agents")return [agent] as never;
      if(observed)return originalReceipt as never;
      throw new Error("lost original reply");
    });
    const view=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={originalRow} draft="杜衡"/>);
    await open();choose();fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));
    await screen.findByText("lost original reply");
    const first=invoke.mock.calls.find(c=>c[0]==="novel_annotation_revision_request")![1];
    const changed={...originalRow,rev:4,fields:{...originalRow.fields,note:"修改后的明确批注"}};
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={changed} draft="更新正文"/>);
    expect(screen.getByText("op-1",{exact:true})).toBeTruthy();
    const fresh=screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement;
    expect(fresh.disabled).toBe(true); fireEvent.click(fresh);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_evidence")).toHaveLength(1);
    observed=true;fireEvent.click(screen.getByRole("button",{name:"核对原交接回执"}));
    await screen.findByText("历史交接已记录");
    const requests=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request");
    expect(requests).toHaveLength(1);expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request_receipt").map(c=>c[1])).toEqual([first]);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("op-1",{exact:true})).toBeNull();
    await waitFor(()=>expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(false));
  });

  it("keeps the exact original ID when proof disappears and scopes history through a project switch",async()=>{
    const originalRow={...row,id:"proof-history"};
    const originalEvidence={...evidence,annotationId:originalRow.id,packageId:"proof-original-package"};
    const originalReceipt={...receipt,annotationId:originalRow.id,packageId:originalEvidence.packageId};
    let observed=false;
    invoke.mockImplementation(async command=>{
      if(command==="novel_annotation_revision_evidence")return originalEvidence as never;
      if(command==="novel_annotation_revision_agents")return [agent] as never;
      if(observed)return originalReceipt as never;
      throw new Error("lost proof reply");
    });
    const view=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={originalRow} draft="杜衡"/>);
    await open();choose();fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));
    await screen.findByText("lost proof reply");
    const first=invoke.mock.calls.find(c=>c[0]==="novel_annotation_revision_request")![1];
    const other={...originalRow,fields:{...originalRow.fields,projectId:"other"}};
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="other" chapterId="c" row={other} draft="杜衡"/>);
    expect(screen.queryByText("op-1",{exact:true})).toBeNull();expect(screen.queryByRole("button",{name:"核对原交接回执"})).toBeNull();
    const missing={...originalRow,fields:{...originalRow.fields,chapterHash:null}};
    view.rerender(<AnnotationRevisionHandoffAction kindCapability={false} projectId="p" chapterId="c" row={missing} draft="更新正文"/>);
    expect(screen.getByText("op-1",{exact:true})).toBeTruthy();
    expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(true);
    capability.mockResolvedValueOnce(null);
    fireEvent.click(screen.getByRole("button",{name:"核对原交接回执"}));await screen.findByText(/当前版本无法安全核对原交接/);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request")).toHaveLength(1);
    expect(screen.getByText("op-1",{exact:true})).toBeTruthy();
    observed=true;
    fireEvent.click(screen.getByRole("button",{name:"核对原交接回执"}));await screen.findByText("历史交接已记录");
    const requests=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request");
    expect(requests).toHaveLength(1);expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request_receipt").map(c=>c[1])).toEqual([first]);
    expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_evidence")).toHaveLength(1);
    expect(crypto.randomUUID).toHaveBeenCalledTimes(1);
  });

  it("explicitly retaining history permits a distinct new revision without replacing or hiding the original operation",async()=>{
    const oldId="00000000-0000-4000-8000-000000000091",newId="00000000-0000-4000-8000-000000000092";
    vi.mocked(crypto.randomUUID).mockReturnValueOnce(oldId).mockReturnValueOnce(newId);
    const originalRow={...row,id:"retain-history"};
    const originalEvidence={...evidence,annotationId:originalRow.id,packageId:"retain-old-package"};
    const originalReceipt={...receipt,id:oldId,annotationId:originalRow.id,packageId:originalEvidence.packageId,handoffId:"retain-old-handoff"};
    const nextRow={...originalRow,rev:4,fields:{...originalRow.fields,note:"新意见"}};
    const nextEvidence={...originalEvidence,annotationRevision:4,note:nextRow.fields.note,packageId:"retain-new-package"};
    const nextReceipt={...originalReceipt,id:newId,annotationRevision:4,packageId:nextEvidence.packageId,handoffId:"retain-new-handoff"};
    let allowOld=false;
    invoke.mockImplementation(async(command,args)=>{
      if(command==="novel_annotation_revision_evidence") {
        const revision=(args as {expectedAnnotationRevision:number}).expectedAnnotationRevision;
        return (revision===4?nextEvidence:originalEvidence) as never;
      }
      if(command==="novel_annotation_revision_agents")return [agent] as never;
      const input=(args as {input:{operationId:string}}).input;
      if(input.operationId===newId)return nextReceipt as never;
      if(allowOld && input.operationId===oldId)return originalReceipt as never;
      throw Error("lost retained reply");
    });
    const view=render(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={originalRow} draft="杜衡"/>);
    await open();choose();fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));await screen.findByText("lost retained reply");
    const first=invoke.mock.calls.find(c=>c[0]==="novel_annotation_revision_request")![1];
    view.rerender(<AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={nextRow} draft="更新正文"/>);
    expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button",{name:"保留旧请求，继续新交接"}));
    expect(screen.getByText(oldId,{exact:true})).toBeTruthy();
    expect(await screen.findByText(/已保留待核对/)).toBeTruthy();
    await open();choose();fireEvent.click(screen.getByRole("button",{name:"确认创建待处理交接"}));await screen.findByText("已记录交接");
    const requests=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request");
    expect(requests).toHaveLength(2);
    expect(requests[1][1]).toMatchObject({input:{operationId:newId,expectedPackageId:nextEvidence.packageId,expectedAnnotationRevision:4}});
    expect(screen.getByText(oldId,{exact:true})).toBeTruthy();
    allowOld=true;fireEvent.click(screen.getByRole("button",{name:"核对原交接回执"}));await screen.findByText("历史交接已记录");
    const final=invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request");
    expect(final).toHaveLength(2);expect(invoke.mock.calls.filter(c=>c[0]==="novel_annotation_revision_request_receipt").map(c=>c[1])).toEqual([first]);
    expect(screen.queryByText(oldId,{exact:true})).toBeNull();expect(crypto.randomUUID).toHaveBeenCalledTimes(2);
  });

  it("reopens an older durable request without session memory and blocks new handoff until the author retains it",async()=>{
    const annotationId="durable-restart-only";
    const nextRow={...row,id:annotationId,rev:4};
    const scope={projectId:"p",targetKind:"annotation" as const,targetId:annotationId,parentId:"c"};
    const operationId="00000000-0000-4000-8000-000000000097";
    const prior={operationId,projectId:"p",chapterId:"c",annotationId,expectedAnnotationRevision:3,
      expectedPackageId:"old-pkg",expectedChapterRevision:2,editorChapterSha256:"a".repeat(64),
      expectedChapterSha256:"b".repeat(64),targetAgentRowId:agent.rowId,targetAgentId:agent.agentId};
    await annotationTestJournal.novelPendingPrepare(scope,"b".repeat(64),"annotation_handoff",operationId,prior);
    const widgets=<><AnnotationPendingHistory projectId="p" chapterId="c" annotationId={annotationId} visible/>
      <AnnotationRevisionHandoffAction kindCapability projectId="p" chapterId="c" row={nextRow} draft="杜衡"/></>;
    const first=render(widgets);
    await screen.findByText(/仍有旧交接待核对/);
    const create=screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement;
    expect(create.disabled).toBe(true);fireEvent.click(create);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button",{name:/Agent 交接待核对/}));
    fireEvent.click(screen.getByRole("button",{name:"保留旧请求，允许其他证据包"}));
    await waitFor(()=>expect(create.disabled).toBe(false));
    expect(invoke).not.toHaveBeenCalled();
    first.unmount();render(widgets);
    await waitFor(()=>expect((screen.getByRole("button",{name:"建立 Agent 修改交接"}) as HTMLButtonElement).disabled).toBe(false));
    expect(await screen.findByRole("button",{name:/Agent 交接待核对.*已保留/})).toBeTruthy();
    expect((await annotationTestJournal.novelPendingList(scope)).items).toMatchObject([{requestId:operationId,input:prior,retained:true}]);
  });

});
