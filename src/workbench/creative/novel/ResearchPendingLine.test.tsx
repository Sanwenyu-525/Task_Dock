/** @vitest-environment jsdom */
import {render,screen,fireEvent,waitFor,cleanup} from "@testing-library/react";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {ResearchPendingLine} from "./ResearchPendingLine";
import {retryResearchPending} from "./researchPendingJournal";
import {novelPendingResolve,type PendingEntry,type PendingScope} from "./novelPendingOperations";
const m=vi.hoisted(()=>({call:vi.fn()}));
vi.mock("../ipc",()=>({creativeInvoke:m.call}));
vi.mock("@tauri-apps/api/core",async original=>({...await original<object>(),isTauri:()=>true}));
const scope:PendingScope={projectId:"book",targetId:"world",targetKind:"worldview",parentId:""};
const g="5".repeat(64),d="a".repeat(64),requestId="07484a57-257b-437b-8c7e-b9850f5da4f0";
const input={projectId:"book",targetKind:"worldview",targetId:"world",source:{linkId:"link",noteId:"note",noteRevision:4,sourceExcerpts:["渡口"],appliedText:"查渡口的线索"}};
const entry:PendingEntry={action:"object_research",generation:g,digest:d,currentGeneration:true,requestId,input};
let persisted:PendingEntry[],observed:boolean,capable:boolean,writes:number;
beforeEach(()=>{
 persisted=[entry];observed=false;capable=true;writes=0;m.call.mockReset();
 m.call.mockImplementation(async(name,args)=>{
  if(name==="novel_object_research_list")return {hasMore:false,items:[],supportsRequestId:true,supportsPendingOperations:capable};
  if(name==="novel_pending_list")return {protocol:1,generation:g,scope:args.scope,items:args.scope.projectId===scope.projectId?persisted:[],olderCount:0};
  if(name==="novel_pending_resolve"){
    const {generation,action,requestId,digest,intent}=args;
    if(digest!==d||generation!==g||requestId!==entry.requestId||action!==entry.action)throw new Error("stale");
    const status=intent==="dismiss"?"dismissed":observed?"confirmed":"not_observed";
    const previouslyConfirmed=status==="confirmed"&&persisted.length===0;
    if(status!=="not_observed")persisted=[];
    return {status,digest,generation,action,requestId,previouslyConfirmed,confirmedAt:observed?"2026-12-29T00:00:00Z":null};
  }
  if(name==="novel_object_research_save"){
    expect(args).toEqual({...input,requestId,pendingGuard:{generation:g,digest:d}});writes++;observed=true;
    return {...input.source,targetId:"world",targetKind:"worldview",id:"record",createdAt:"stamp",sourceAvailable:false,targetAvailable:true};
  }
  throw new Error(name);
 });
});
afterEach(cleanup);
it("返回章节/重建组件可找回同一条，查看和只核对均不发写命令",async()=>{
 const v=render(<ResearchPendingLine scope={scope} disabled={false}/>);
 await screen.findByText("调研保存待确认");v.unmount();render(<ResearchPendingLine scope={scope} disabled={false}/>);
 await screen.findByText(/查渡口的线索/);expect(writes).toBe(0);fireEvent.click(screen.getByText("只核对结果"));
 await screen.findByText("暂未查到原请求回执，未重新提交。");expect(persisted).toEqual([entry]);expect(writes).toBe(0);
 observed=true;fireEvent.click(screen.getByText("只核对结果"));await screen.findByText(/原请求已核对/);expect(writes).toBe(0);
});
it("只在显式重试后使用原始输入、同一UUID和原guard；选定其他书无泄露",async()=>{
 const v=render(<ResearchPendingLine key="second" scope={{...scope,projectId:"other"}} disabled={false}/>);
 await waitFor(()=>expect(m.call.mock.calls.some(([n])=>n==="novel_pending_list")).toBe(true));
 expect(screen.queryByText(/查渡口/)).toBeNull();
 v.rerender(<ResearchPendingLine key="first" scope={scope} disabled={false}/>);
 fireEvent.click(await screen.findByText("原样重试"));await screen.findByText(/原请求已核对/);
 expect(writes).toBe(1);expect(m.call.mock.calls.map(([name])=>name)).not.toContain("novel_pending_prepare");
});
it("核对回包丢失后可以读取同库同代精确的既有确认，绝不另发业务命令",async()=>{
 persisted=[];observed=true;await retryResearchPending(scope,entry,()=>true);expect(writes).toBe(0);
 expect(m.call.mock.calls.map(([name])=>name)).toEqual(["novel_object_research_list","novel_pending_list","novel_pending_resolve"]);
});
it("旧宿主/换库/原载荷被替换均不能重发；不把外层成功当确认",async()=>{
 capable=false;await expect(retryResearchPending(scope,entry,()=>true)).rejects.toThrow(/不支持/);
 capable=true;await expect(retryResearchPending(scope,{...entry,generation:"6".repeat(64)},()=>true)).rejects.toThrow(/变化/);
 await expect(retryResearchPending(scope,{...entry,input:{...input,targetId:"other"}},()=>true)).rejects.toThrow(/变化/);
 m.call.mockResolvedValueOnce({status:"confirmed",action:entry.action,generation:g,digest:d,requestId:"wrong"});
 await expect(novelPendingResolve(scope,g,entry,"verify")).rejects.toThrow(/不匹配/);expect(writes).toBe(0);expect(persisted).toHaveLength(1);
});
