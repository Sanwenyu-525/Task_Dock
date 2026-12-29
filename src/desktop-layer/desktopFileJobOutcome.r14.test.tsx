// @vitest-environment jsdom
//! Actual desktop/cabin action callers and bridge serialization; only fake job replies.
//! No filesystem, OS shell operations, registry or real database.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";
import type { FileJobSnapshot } from "../lib/contracts/models/file-workspace";

type Call={command:string;args:Record<string,unknown>};
const m=vi.hoisted(()=>({
 calls:[] as Call[],blocked:[] as string[],result:null as FileJobSnapshot|null,
 startError:null as Error|null,
 refreshQueue:vi.fn(async()=>[]),register:vi.fn(),finish:vi.fn(),
 t:(key:string,params?:Record<string,unknown>)=>key+(params?" "+JSON.stringify(params):""),
}));
vi.mock("@tauri-apps/api/event",()=>({listen:vi.fn(async()=>()=>{})}));
vi.mock("../lib/errors",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("../lib/errors")>();
 return {...actual,invokeCommand:vi.fn(async(command:string,args:Record<string,unknown>={})=>{
  m.calls.push({command,args});
  if(["fs_copy_job_start","fs_move_job_start","fs_delete_job_start","fs_undo_delete_job_start"].includes(command)){
   if(m.startError)throw m.startError;
   return {id:"fixture-accepted"};
  }
  m.blocked.push(command);throw Error("Unexpected native command "+command);
 })};
});
vi.mock("../lib/filesWorkspace/fileJobs",()=>({
 registerFileJob:(job:unknown)=>m.register(job),
 finishFileJob:(id:string)=>m.finish(id),
 refreshFileJobs:()=>m.refreshQueue(),
}));
vi.mock("../hooks/useLocale",()=>({useLocale:()=>({t:m.t,locale:"zh-CN"})}));
vi.mock("../lib/errorReport",async(importOriginal)=>({
 ...await importOriginal<typeof import("../lib/errorReport")>(),reportError:vi.fn(),recordBackgroundError:vi.fn(),
}));
import { useIconFileActions } from "./useIconFileActions";
import { useCabinFileOps } from "./cabin/useCabinFileOps";
const item=(id:string,is_dir=false):DesktopFileItem=>({
 id,name:id,path:"C:\\Fixture\\Desktop\\"+id,is_dir,ext:is_dir?"":"txt",
 size:1,modified_ms:1,zone:"docs",auto_zone:"docs",
});
const a=item("a.txt"),b=item("b.txt"),folder=item("folder",true);
const files:DesktopFiles={user_desktop:"C:\\Fixture\\Desktop",public_desktop:null,items:[a,b,folder],
 view_prefs:{auto_arrange:false,snap_to_grid:true,sort_by:"name",icon_size:"medium",show_icons:true}};
const source=["C:\\Fixture\\Elsewhere\\a.txt","C:\\Fixture\\Elsewhere\\b.txt"];
const complete=(patch:Partial<FileJobSnapshot>={}):FileJobSnapshot=>({
 id:"fixture-accepted",kind:"copy",status:"completed",total:2,done:2,ok:2,partial:0,failed:0,skipped:0,
 phase:"done",cancelable:false,cancelRequested:false,startedMs:1,finishedMs:2,failures:[],message:null,...patch,
});
const partial=()=>complete({kind:"move",status:"partial",ok:1,partial:1});
const cancelled=()=>complete({kind:"move",status:"cancelled",total:3,done:1,ok:1,cancelRequested:true});
const expected=(key:string,ok:number,part:number,failed:number,skipped:number,remaining:number)=>
 m.t("desktopLayer.fileJob."+key,{ok,partial:part,failed,skipped,remaining});
const writes=()=>m.calls.filter(c=>/^fs_(copy|move|delete|undo_delete)_job_start$/.test(c.command));
const pointerBefore=globalThis.PointerEvent;
beforeEach(()=>{
 if(typeof globalThis.PointerEvent==="undefined"){
  class FixturePointerEvent extends MouseEvent {
   readonly pointerId:number;
   constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??0;}
  }
  globalThis.PointerEvent=FixturePointerEvent as unknown as typeof PointerEvent;
 }
 m.calls.length=0;m.blocked.length=0;m.result=complete();m.startError=null;
 m.register.mockClear();m.finish.mockReset();m.finish.mockImplementation(async()=>({job:m.result,report:null}));
 m.refreshQueue.mockClear();
});
afterEach(()=>{cleanup();globalThis.PointerEvent=pointerBefore;expect(m.blocked).toEqual([]);});
function icons(){
 const onRefresh=vi.fn();const hook=renderHook(()=>useIconFileActions({files,onRefresh}));
 return {...hook,onRefresh};
}
const refreshOnce=(f:{onRefresh:ReturnType<typeof vi.fn>})=>expect(f.onRefresh).toHaveBeenCalledTimes(1);

describe("desktop physical job terminal feedback",()=>{
 it("complete job positive control preserves true success, one dispatch and refresh",async()=>{
  const f=icons();
  await act(async()=>{await f.result.current.pasteFiles({sequence:1,files:source,effect:"copy"});});
  expect(f.result.current.toast).toMatchObject({kind:"success",message:m.t("settings.desktopLayer.iconsPasted",{count:2})});
  expect(writes()).toHaveLength(1);refreshOnce(f);expect(m.refreshQueue).not.toHaveBeenCalled();
 });
 it("partially committed cut/move with failed=0 is never shown as full successful paste",async()=>{
  const f=icons();m.result=partial();
  await act(async()=>{await f.result.current.pasteFiles({sequence:2,files:source,effect:"cut"});});
  expect(writes()[0].command).toBe("fs_move_job_start");
  expect(f.result.current.toast).toMatchObject({kind:"warning",message:expected("partial",1,1,0,0,0)});
  refreshOnce(f);
 });
 it("cancelled, all skipped, and incomplete/failed terminal results retain actual unprocessed counts",async()=>{
  for(const [snapshot,message,kind] of [
   [cancelled(),expected("cancelled",1,0,0,0,2),"warning"],
   [complete({status:"partial",ok:0,skipped:2}),expected("partial",0,0,0,2,0),"warning"],
   [complete({status:"partial",total:3,done:1,ok:1}),expected("partial",1,0,0,0,2),"warning"],
   [complete({status:"failed",ok:0,failed:2}),expected("failed",0,0,2,0,0),"error"],
  ] as const){
   const f=icons();m.result=snapshot;
   await act(async()=>{await f.result.current.pasteFiles({sequence:3,files:source,effect:"copy"});});
   expect(f.result.current.toast).toMatchObject({kind,message});
   refreshOnce(f);f.unmount();
  }
  expect(writes()).toHaveLength(4);
 });
 it("unknown submit result is reported and reconciled once, never automatically dispatches again",async()=>{
  const f=icons();m.startError=Error("transport timeout");
  let rejected="";
  await act(async()=>{try{await f.result.current.pasteFiles({sequence:4,files:source,effect:"copy"});}
    catch(cause){rejected=(cause as Error).message;}});
  expect(writes()).toHaveLength(1);
  expect(m.finish).not.toHaveBeenCalled();
  expect(rejected).toContain("desktopLayer.fileJob.unconfirmedReason");
  expect(rejected).toContain("transport timeout");
  refreshOnce(f);expect(m.refreshQueue).toHaveBeenCalledTimes(1);
 });
 it("accepted delete without terminal job result refreshes and reconciles, no success or undo action",async()=>{
  const f=icons();m.result=null;
  await act(async()=>{f.result.current.setDeleteConfirm({paths:[a.path,b.path]});});
  await act(async()=>{await f.result.current.confirmDelete();});
  expect(writes()).toHaveLength(1);expect(m.finish).toHaveBeenCalledTimes(1);
  expect(f.result.current.toast).toMatchObject({kind:"error",message:m.t("desktopLayer.fileJob.unconfirmed")});
  expect(f.result.current.canUndo).toBe(false);refreshOnce(f);expect(m.refreshQueue).toHaveBeenCalledTimes(1);
 });
 it("partial delete preserves legitimate restore proof; partial restore is reported honestly",async()=>{
  const f=icons();m.result=complete({kind:"delete",status:"partial",ok:1,failed:1,canUndoDelete:true});
  await act(async()=>{f.result.current.setDeleteConfirm({paths:[a.path,b.path]});});
  await act(async()=>{await f.result.current.confirmDelete();});
  expect(f.result.current.toast).toMatchObject({kind:"warning",message:expected("partial",1,0,1,0,0)});
  expect(f.result.current.canUndo).toBe(true);
  const undo=f.result.current.toast?.onAction;expect(typeof undo).toBe("function");
  m.result=complete({kind:"restore",status:"partial",ok:1,skipped:1,canUndoDelete:false});
  await act(async()=>{undo?.();await Promise.resolve();});
  await waitFor(()=>expect(f.result.current.toast).toMatchObject({kind:"warning",message:expected("partial",1,0,0,1,0)}));
  expect(writes().map(c=>c.command)).toEqual(["fs_delete_job_start","fs_undo_delete_job_start"]);
  expect(f.onRefresh).toHaveBeenCalledTimes(2);
 });
});

describe("cabin physical job terminal feedback",()=>{
 it("actual drag into a folder with partly committed move reports remaining state, not success",async()=>{
  const notify=vi.fn(),onRefresh=vi.fn(),openPath=vi.fn(),onFiles=vi.fn();
  function Harness(){
   const ops=useCabinFileOps({open:true,searchActive:false,files,items:files.items,onFiles,onRefresh,openPath,t:m.t,notify});
   return <>{[a,folder].map(x=><button key={x.id} data-testid={x.id} data-drop-role="item"
    data-item-id={x.id} onPointerDown={event=>ops.onItemPointerDown(x,event)}>{x.name}</button>)}</>;
  }
  m.result=partial();render(<Harness/>);
  fireEvent.pointerDown(screen.getByTestId(a.id),{button:0,buttons:1,pointerId:11,clientX:10,clientY:10});
  fireEvent.pointerMove(screen.getByTestId(folder.id),{buttons:1,pointerId:11,clientX:60,clientY:60});
  fireEvent.pointerUp(screen.getByTestId(folder.id),{pointerId:11,clientX:60,clientY:60});
  await waitFor(()=>expect(notify).toHaveBeenCalled());
  expect(writes().map(c=>c.command)).toEqual(["fs_move_job_start"]);
  expect(notify.mock.calls.at(-1)?.[0].text).toBe(expected("partial",1,1,0,0,0));
  expect(onRefresh).toHaveBeenCalledTimes(1);
 });
 it("cabin cancelled deletion and accepted lost result do not claim success or repeat the command",async()=>{
  const notify=vi.fn(),onRefresh=vi.fn();
  const f=renderHook(()=>useCabinFileOps({open:true,searchActive:false,files,items:files.items,
    onFiles:vi.fn(),onRefresh,openPath:vi.fn(),t:m.t,notify}));
  m.result=complete({kind:"delete",status:"cancelled",total:3,done:1,ok:1,cancelRequested:true,canUndoDelete:false});
  await act(async()=>{await f.result.current.requestDelete([a.path,b.path]);});
  expect(notify.mock.calls.at(-1)?.[0].text).toBe(expected("cancelled",1,0,0,0,2));
  m.result=null;await act(async()=>{await f.result.current.requestDelete([a.path,b.path]);});
  expect(notify.mock.calls.at(-1)?.[0].text).toBe(m.t("desktopLayer.fileJob.unconfirmed"));
  expect(writes().map(c=>c.command)).toEqual(["fs_delete_job_start","fs_delete_job_start"]);
  expect(onRefresh).toHaveBeenCalledTimes(2);expect(m.refreshQueue).toHaveBeenCalledTimes(1);
 });
});
