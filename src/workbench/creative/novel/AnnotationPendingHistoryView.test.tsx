/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotationPendingHistory } from "./AnnotationPendingHistoryView";
import { prepareAnnotationHistory, type FrozenHandoff } from "./annotationPendingHistory";
import { creativeInvoke } from "../ipc";
import { novelAnnotationKindVersion } from "./annotationIpc";

vi.mock("../ipc",()=>({creativeInvoke:vi.fn()}));
vi.mock("./annotationIpc",()=>({novelAnnotationKindVersion:vi.fn()}));
const ipc=vi.mocked(creativeInvoke), version=vi.mocked(novelAnnotationKindVersion);
const op="10000000-0000-4000-8000-000000000012",aid="20000000-0000-4000-8000-000000000023";
const scope={projectId:"p",chapterId:"c",annotationId:aid};
const input:FrozenHandoff={...scope,operationId:op,expectedAnnotationRevision:7,editorChapterSha256:"d".repeat(64),
  expectedPackageId:"a".repeat(64),expectedChapterRevision:4,expectedChapterSha256:"b".repeat(64),targetAgentRowId:"agent-row",targetAgentId:"agent"};
const generation="1".repeat(64),digest="2".repeat(64);
const entry={action:"annotation_handoff",requestId:op,input,digest,generation,currentGeneration:true,retained:false};
const readScope={projectId:"p",parentId:"c",targetKind:"annotation",targetId:aid};
const page={protocol:1,scope:readScope,generation,items:[entry],olderCount:0,supportsRetain:true};
beforeEach(()=>{ipc.mockReset();version.mockReset().mockResolvedValue(2);});afterEach(cleanup);

describe("stored author requests are a read-only recovery view",()=>{
  it("remounts from the DB, preserves absence as unknown, and never calls either business writer",async()=>{
    let observed=false;
    ipc.mockImplementation(async (c,args)=>{
      if(c==="novel_pending_list")return {...page,items:observed?[]:[entry]} as never;
      if(c==="novel_pending_resolve") {
        expect(args).toEqual({scope:readScope,generation,action:entry.action,requestId:op,digest,intent:"verify"});
        return {action:entry.action,requestId:op,digest,generation,status:observed?"confirmed":"not_observed"} as never;
      }
      throw Error("unexpected "+c);
    });
    const first=render(<AnnotationPendingHistory {...scope} visible/>);
    await screen.findByRole("button",{name:/Agent 交接待核对/});first.unmount();
    render(<AnnotationPendingHistory {...scope} visible/>);
    fireEvent.click(await screen.findByRole("button",{name:/Agent 交接待核对/}));
    expect(screen.getByText(op)).toBeTruthy();
    expect(ipc.mock.calls.map(c=>c[0])).toEqual(["novel_pending_list","novel_pending_list"]);
    fireEvent.click(screen.getByRole("button",{name:"只读核对原回执"}));
    await screen.findByText("暂未查到匹配回执，不能认定未提交。");
    expect(screen.getByText(op)).toBeTruthy();
    observed=true;fireEvent.click(screen.getByRole("button",{name:"只读核对原回执"}));
    await screen.findByText("已核对原操作回执，未重新发送。");
    await waitFor(()=>expect(screen.queryByText(op)).toBeNull());
    expect(ipc.mock.calls.every(([c])=>c==="novel_pending_list" || c==="novel_pending_resolve")).toBe(true);
  });
  it("refuses recycled generation, different recipient for an existing UUID, or a same-package new UUID before dispatch",async()=>{
    ipc.mockResolvedValue(page as never);
    await expect(prepareAnnotationHistory(input,{generation:"other",digest})).rejects.toThrow(/恢复版本/);
    await expect(prepareAnnotationHistory({...input,targetAgentId:"not-original"},{generation,digest})).rejects.toThrow(/未能安全记录/);
    await expect(prepareAnnotationHistory({...input,operationId:"30000000-0000-4000-8000-000000000034"})).rejects.toThrow(/同一证据/);
    expect(ipc.mock.calls.every(([c])=>c==="novel_pending_list")).toBe(true);
  });
  it("wrong host capability leaves recorded requests visible without verifying or writing",async()=>{
    ipc.mockResolvedValue(page as never);version.mockResolvedValue(null);
    render(<AnnotationPendingHistory {...scope} visible/>);
    fireEvent.click(await screen.findByRole("button",{name:/Agent 交接待核对/}));
    fireEvent.click(screen.getByRole("button",{name:"只读核对原回执"}));
    await screen.findByText(/运行版本未核实/);
    expect(screen.getByText(op)).toBeTruthy();expect(ipc.mock.calls.map(c=>c[0])).toEqual(["novel_pending_list"]);
  });
  it("omits extra private fields before prepare and does not accept a different returned original input",async()=>{
    ipc.mockImplementation(async(c,args)=>{
      if(c==="novel_pending_list")return {...page,items:[]} as never;
      if(c==="novel_pending_prepare"){
        expect(args).toEqual({scope:readScope,generation,action:entry.action,requestId:op,input});
        return {...entry,input:{...input,targetAgentRowId:"substituted"}} as never;
      }
      throw Error("unexpected "+c);
    });
    const extra={...input,capturedDraft:"private draft",proposalJson:"private proposal"};
    await expect(prepareAnnotationHistory(extra)).rejects.toThrow(/未能安全记录/);
    expect(ipc.mock.calls.map(c=>c[0])).toEqual(["novel_pending_list","novel_pending_prepare"]);
  });
  it("old hosts can read history but cannot enter a new write or claim durable retention",async()=>{
    ipc.mockResolvedValue({...page,supportsRetain:undefined} as never);
    render(<AnnotationPendingHistory {...scope} visible/>);
    fireEvent.click(await screen.findByRole("button",{name:/Agent 交接待核对/}));
    expect(screen.queryByRole("button",{name:"保留旧请求，允许其他证据包"})).toBeNull();
    await expect(prepareAnnotationHistory(input)).rejects.toThrow(/保留能力/);
    expect(ipc.mock.calls.every(([name])=>name==="novel_pending_list")).toBe(true);
  });
  it("a distinct package stays blocked until the original pending request is durably retained with an exact echo",async()=>{
    const next={...input,operationId:"30000000-0000-4000-8000-000000000034",expectedPackageId:"c".repeat(64)};
    let retained=false, validEcho=false;
    ipc.mockImplementation(async(name,args)=>{
      if(name==="novel_pending_list")return {...page,items:[{...entry,retained}]} as never;
      if(name==="novel_pending_retain"){
        expect(args).toEqual({scope:readScope,generation,action:entry.action,requestId:op,digest});
        if(validEcho)retained=true;
        return {status:"retained",retainedAt:"2026-12-29T10:00:00+08:00",action:entry.action,
          requestId:validEcho?op:next.operationId,digest,generation} as never;
      }
      if(name==="novel_pending_prepare")return {...entry,requestId:next.operationId,input:next} as never;
      throw Error("unexpected "+name);
    });
    await expect(prepareAnnotationHistory(next)).rejects.toThrow(/保留旧请求/);
    const first=render(<AnnotationPendingHistory {...scope} visible/>);
    fireEvent.click(await screen.findByRole("button",{name:/Agent 交接待核对/}));
    fireEvent.click(screen.getByRole("button",{name:"保留旧请求，允许其他证据包"}));
    await screen.findByText(/未取得原请求的明确保留回执/);
    await expect(prepareAnnotationHistory(next)).rejects.toThrow(/保留旧请求/);
    validEcho=true;fireEvent.click(screen.getByRole("button",{name:"保留旧请求，允许其他证据包"}));
    await screen.findByText(/原请求仍待核对，已保留/);
    first.unmount();render(<AnnotationPendingHistory {...scope} visible/>);
    expect(await screen.findByRole("button",{name:/Agent 交接待核对.*已保留/})).toBeTruthy();
    await expect(prepareAnnotationHistory(input,{generation,digest})).rejects.toThrow(/只能核对原回执/);
    expect((await prepareAnnotationHistory(next)).entry.requestId).toBe(next.operationId);
    await expect(prepareAnnotationHistory({...input,operationId:next.operationId})).rejects.toThrow(/同一证据/);
    expect(ipc.mock.calls.filter(([name])=>name==="novel_pending_prepare")).toHaveLength(1);
  });
});
