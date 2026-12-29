// @vitest-environment jsdom
//! Genuine V5 snapshot hooks, layout callers and desktop component with a synthetic command sink.
//! No actual files, registry, shell invocation or user databases.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFiles, DesktopFileItem } from "../lib/bridge/desktopLayer";
type Key="zone_overrides"|"item_order"|"view_prefs";
type Call={command:string;args:Record<string,unknown>};
const m=vi.hoisted(()=>({
 state:null as DesktopFiles|null,
 rejection:null as Error|null,
 delayed:[] as Promise<DesktopFiles>[],
 calls:[] as Call[],blocked:[] as string[],seq:0,t:(key:string)=>key,
}));
const copy=<T,>(value:T):T=>JSON.parse(JSON.stringify(value)) as T;
vi.mock("@tauri-apps/api/event",()=>({
 listen:vi.fn(async()=>()=>{}),
 emit:vi.fn(async()=>{throw Error("No native emit in rejection fixture");}),
 emitTo:vi.fn(async()=>{throw Error("No native emit in rejection fixture");}),
}));
vi.mock("../lib/errors",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("../lib/errors")>();
 return {...actual,invokeCommand:vi.fn(async(command:string,args:Record<string,unknown>={})=>{
  m.calls.push({command,args:copy(args)});
  if(command==="desktop_layer_desktop_files"){
   if(m.delayed.length)return m.delayed.shift();
   if(m.rejection)throw m.rejection;
   return copy(m.state!);
  }
  switch(command){
   case "desktop_layer_touch_desktop_watch":return 1;
   case "desktop_layer_shell_badges":return {};
   case "desktop_layer_shell_menu_prepare":return {session:"fixture-menu",items:[]};
   case "desktop_layer_shell_menu_dismiss":return undefined;
   case "fs_thumbnail":return null;
   case "shelf_list":return {items:[],total:0,next_cursor:null};
   case "desktop_layer_agenda":return {month:"2026-12",tasks:[]};
   case "desktop_layer_metrics":return {cpu_percent:0,memory_percent:0,memory_used_bytes:0,memory_total_bytes:0,
      disk_percent:null,disk_label:null,disk_used_bytes:0,disk_total_bytes:0};
   // Fake sink commands are deliberately accepted/failed locally so red tests record actual attempted calls.
   case "fs_open":return undefined;
   case "fs_delete_job_start":case "fs_move_job_start":case "fs_rename":case "fs_drag_out":
   case "fs_windows_new_menu_list":case "shelf_add_paths":
      throw Error("synthetic filesystem sink - no actual operation");
  }
  const key=({
    desktop_layer_zone_overrides_replace:"zone_overrides",
    desktop_layer_item_order_replace:"item_order",
    desktop_layer_view_prefs_set:"view_prefs",
  } as Record<string,Key>)[command];
  if(!key){m.blocked.push(command);throw Error("Unexpected command "+command);}
  const next=copy(m.state!),rev=next.layout_revisions?.[key];
  if(args.expectedRevision!==undefined&&args.expectedRevision!==rev)throw Error("CAS conflict");
  if(key==="zone_overrides")next.zone_overrides=copy(args.overrides as Record<string,string>);
  else if(key==="item_order")next.item_order=copy(args.order as string[]);
  else next.view_prefs=copy(args.prefs as NonNullable<DesktopFiles["view_prefs"]>);
  if(next.layout_revisions)next.layout_revisions[key]=key+"-write"+(++m.seq);
  m.state=next;return copy(next);
 })};
});
vi.mock("../hooks/useLocale",()=>({useLocale:()=>({t:m.t,locale:"zh-CN"})}));
vi.mock("../lib/errorReport",async(importOriginal)=>({
 ...await importOriginal<typeof import("../lib/errorReport")>(),reportError:vi.fn(),recordBackgroundError:vi.fn(),
}));
import { useDesktopLayerIcons } from "./useDesktopLayerIcons";
import { useIconFileActions } from "./useIconFileActions";
import DesktopIconSurface from "./DesktopIconSurface";
import { useCabinData } from "./cabin/useCabinData";
import { useCabinFileOps } from "./cabin/useCabinFileOps";
import { layoutSnapshotUnavailable } from "./desktopLayoutContract";

const makeItem=(id:string,zone:NonNullable<DesktopFileItem["auto_zone"]>="docs"):DesktopFileItem=>({
 id,name:id+".txt",path:"C:\\Fixture\\Desktop\\"+id+".txt",is_dir:false,ext:"txt",
 size:1,modified_ms:1,zone,auto_zone:zone,
});
const files=(legacy=false):DesktopFiles=>{
 const f:DesktopFiles={user_desktop:"C:\\Fixture\\Desktop",public_desktop:"C:\\Fixture\\Public",
    items:[makeItem("a"),makeItem("b"),makeItem("inbox","inbox")],zone_overrides:{},item_order:[],
    view_prefs:{auto_arrange:false,snap_to_grid:true,sort_by:"name",icon_size:"medium",show_icons:true}};
 if(!legacy){f.layout_revisions={zone_overrides:"z1",item_order:"o1",view_prefs:"v1"};
    f.listing_complete=true;f.listing_truncated=false;f.listing_read_errors=0;}
 return f;
};
const writes=()=>m.calls.filter(c=>/desktop_layer_(zone_overrides_replace|item_order_replace|view_prefs_set)/.test(c.command));
const physical=()=>m.calls.filter(c=>/^(fs_(open|delete_job_start|move_job_start|rename|drag_out|windows_new_menu_list)|shelf_add_paths|desktop_layer_prompt_open)/.test(c.command));
const reads=()=>m.calls.filter(c=>c.command==="desktop_layer_desktop_files").length;
const emptyItems:DesktopFileItem[]=[];
function deferred(){
 let reject!:(cause:Error)=>void;let resolve!:(files:DesktopFiles)=>void;
 const promise=new Promise<DesktopFiles>((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};
}
beforeEach(()=>{m.state=files();m.rejection=null;m.delayed.length=0;m.calls.length=0;m.blocked.length=0;m.seq=0;});
afterEach(()=>{cleanup();expect(m.blocked).toEqual([]);});
function iconOps(){
 return renderHook(()=>{
  const data=useDesktopLayerIcons(true);
  const ops=useIconFileActions({files:data.files,onFiles:data.applyFiles,onRefresh:data.reload});
  return {data,ops};
 });
}
const rejectRead=()=>{m.rejection=Error("desktop read-timeout");};
const blockedRevisions={zone_overrides:null,item_order:null,view_prefs:null};
describe("ordinary desktop enumeration rejection quarantine",()=>{
 it("modern rejected read blocks stale preview, all three writes and receipt undo; valid read permits explicit fresh edit",async()=>{
  const hook=iconOps();
  await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  const a=hook.result.current.data.files!.items[0],b=hook.result.current.data.files!.items[1];
  await act(async()=>{await hook.result.current.ops.movePathsToZone([a.path],"dev");});
  await waitFor(()=>expect(reads()).toBe(2));
  await waitFor(()=>expect(hook.result.current.data.loading).toBe(false));
  expect(hook.result.current.ops.canUndo).toBe(true);
  await act(async()=>{hook.result.current.ops.openTidyPreview();});
  expect(hook.result.current.ops.tidyPreview).not.toBeNull();

  rejectRead();await act(async()=>{hook.result.current.data.reload();});
  await waitFor(()=>expect(hook.result.current.data.error).toContain("read-timeout"));
  const blocked=hook.result.current.data.files,priorWrites=writes().length;
  await act(async()=>{await hook.result.current.ops.confirmTidy();});
  await act(async()=>{await hook.result.current.ops.movePathsToZone([a.path],"apps");});
  await act(async()=>{await hook.result.current.ops.reorderItems([a.path],b,"after");});
  await act(async()=>{await hook.result.current.ops.setViewPrefs({snap_to_grid:false});});
  await act(async()=>{hook.result.current.ops.undoLast();await Promise.resolve();});
  expect(writes()).toHaveLength(priorWrites);
  expect(blocked?.items).toHaveLength(3);
  expect(blocked?.layout_revisions).toEqual(blockedRevisions);
  expect(blocked?.listing_complete).toBe(false);
  expect(blocked?.listing_read_errors).toBeUndefined();
  expect(layoutSnapshotUnavailable(blocked)).toBe(true);

  m.rejection=null;m.state={...copy(m.state!),layout_revisions:{zone_overrides:"z-fresh",item_order:"o-fresh",view_prefs:"v-fresh"}};
  await act(async()=>{hook.result.current.data.reload();});
  await waitFor(()=>expect(hook.result.current.data.error).toBeNull());
  expect(writes()).toHaveLength(priorWrites);
  expect(layoutSnapshotUnavailable(hook.result.current.data.files)).toBe(false);
  await act(async()=>{await hook.result.current.ops.setViewPrefs({snap_to_grid:false});});
  expect(writes().at(-1)?.args.expectedRevision).toBe("v-fresh");
 });
 it("legacy rejection cannot silently fall back to old no-token writes, later genuine legacy read stays compatible",async()=>{
  m.state=files(true);const hook=iconOps();
  await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  const a=hook.result.current.data.files!.items[0];
  rejectRead();await act(async()=>{hook.result.current.data.reload();});
  await waitFor(()=>expect(hook.result.current.data.error).toBeTruthy());
  await act(async()=>{await hook.result.current.ops.movePathsToZone([a.path],"dev");});
  expect(writes()).toHaveLength(0);
  expect(hook.result.current.data.files?.layout_revisions).toEqual(blockedRevisions);
  m.rejection=null;await act(async()=>{hook.result.current.data.reload();});
  await waitFor(()=>expect(hook.result.current.data.error).toBeNull());
  await act(async()=>{await hook.result.current.ops.movePathsToZone([a.path],"dev");});
  expect(writes()).toHaveLength(1);
  expect(writes()[0].args).not.toHaveProperty("expectedRevision");
 });
 it("actual desktop surface rejection closes already pending physical delete, blocks cached item actions, and restores fresh interaction",async()=>{
  function Harness(){
   const data=useDesktopLayerIcons(true);
   return <DesktopIconSurface files={data.files} loading={data.loading} error={data.error}
     onFiles={data.applyFiles} onRefresh={data.reload} refreshKey={data.refreshKey}/>;
  }
  render(<Harness/>);
  await waitFor(()=>expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(3));
  const target=screen.getAllByTestId("desktop-layer-desktop-item")[0];
  fireEvent.contextMenu(target);
  await waitFor(()=>expect(screen.getByTestId("desktop-layer-icon-menu")).toBeTruthy());
  fireEvent.click(screen.getByTestId("desktop-layer-delete-action"));
  expect(screen.getByTestId("desktop-layer-delete-confirm")).toBeTruthy();

  rejectRead();fireEvent.click(screen.getAllByTitle("settings.desktopLayer.iconsRefresh")[0]);
  await waitFor(()=>expect(screen.queryByText(/read-timeout/)).toBeTruthy());
  const staleConfirm=screen.queryByTestId("desktop-layer-delete-confirm-btn");
  // On an old implementation these are actual reachable physical command attempts captured only by the fake sink.
  if(staleConfirm)fireEvent.click(staleConfirm);
  const cached=screen.getAllByTestId("desktop-layer-desktop-item")[0];
  fireEvent.click(cached);fireEvent.click(cached);fireEvent.contextMenu(cached);
  fireEvent.keyDown(window,{key:"Delete"});fireEvent.keyDown(window,{key:"Enter"});
  await act(async()=>{await Promise.resolve();});
  expect(physical()).toEqual([]);
  expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();
  expect(screen.queryByTestId("desktop-layer-icon-menu")).toBeNull();
  expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(3);

  m.rejection=null;fireEvent.click(screen.getAllByTitle("settings.desktopLayer.iconsRefresh")[0]);
  await waitFor(()=>expect(screen.queryByText(/read-timeout/)).toBeNull());
  const current=screen.getAllByTestId("desktop-layer-desktop-item")[0];
  fireEvent.click(current);fireEvent.click(current);
  await waitFor(()=>expect(physical()).toHaveLength(1));
  expect(physical()[0].command).toBe("fs_open");
 });
 it("cabin retains cached data but rejects selected stale keyboard/delete/rename/open/group operations on read error",async()=>{
  const openPath=vi.fn(),notify=vi.fn();
  const hook=renderHook(()=>{
   const data=useCabinData(true);
   const ops=useCabinFileOps({open:true,searchActive:false,files:data.files,items:data.files?.items??emptyItems,
     onFiles:data.applyFiles,onRefresh:data.reloadFiles,openPath,t:m.t,notify});
   return {data,ops};
  });
  await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  const old=hook.result.current.data.files!.items[0];
  await act(async()=>{hook.result.current.ops.onItemClick(old,{});hook.result.current.ops.startRename(old);});
  expect(hook.result.current.ops.selected.has(old.id)).toBe(true);
  rejectRead();await act(async()=>{hook.result.current.data.reloadFiles();});
  await waitFor(()=>expect(hook.result.current.data.filesError).toContain("read-timeout"));
  fireEvent.keyDown(window,{key:"Delete"});
  await act(async()=>{
    hook.result.current.ops.openItem(old);
    hook.result.current.ops.startRename(old);
    await hook.result.current.ops.requestDelete([old.path]);
    await hook.result.current.ops.moveToZone([old.path],"dev");
  });
  expect(physical()).toEqual([]);
  expect(openPath).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
  expect(hook.result.current.ops.selected.size).toBe(0);expect(hook.result.current.ops.rename).toBeNull();
  expect(hook.result.current.data.files?.items).toHaveLength(3);
  m.rejection=null;await act(async()=>{hook.result.current.data.reloadFiles();});
  await waitFor(()=>expect(hook.result.current.data.filesError).toBeNull());
  await act(async()=>{hook.result.current.ops.openItem(hook.result.current.data.files!.items[0]);});
  expect(openPath).toHaveBeenCalledWith(old.path);
 });
 it("late rejection from superseded read cannot quarantine a newer successful write receipt",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files?.items).toHaveLength(3));
  const origin=hook.result.current.files!,d=deferred();m.delayed.push(d.promise);
  await act(async()=>{hook.result.current.reload();});
  await waitFor(()=>expect(reads()).toBe(2));
  const receipt={...copy(origin),zone_overrides:{[origin.items[0].path.toLowerCase()]:"dev"},
    layout_revisions:{zone_overrides:"z-new",item_order:"o1",view_prefs:"v1"}};
  m.state=receipt;
  await act(async()=>{hook.result.current.applyFiles(receipt,origin);d.reject(Error("stale old timeout"));});
  expect(hook.result.current.files?.layout_revisions?.zone_overrides).toBe("z-new");
  expect(hook.result.current.error).toBeNull();
  await waitFor(()=>expect(reads()).toBe(3));
  expect(layoutSnapshotUnavailable(hook.result.current.files)).toBe(false);
 });
 it("receipt from pre-rejection origin cannot reopen old cached paths before a good authoritative read",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files?.items).toHaveLength(3));
  const origin=hook.result.current.files!;
  rejectRead();await act(async()=>{hook.result.current.reload();});
  await waitFor(()=>expect(hook.result.current.error).toBeTruthy());
  const receipt={...copy(origin),layout_revisions:{zone_overrides:"z-late",item_order:"o1",view_prefs:"v1"}};
  m.state=receipt;
  await act(async()=>{hook.result.current.applyFiles(receipt,origin);});
  expect(hook.result.current.error).toContain("read-timeout");
  expect(hook.result.current.files?.layout_revisions).toEqual(blockedRevisions);
  m.rejection=null;await act(async()=>{hook.result.current.reload();});
  await waitFor(()=>expect(hook.result.current.error).toBeNull());
  expect(hook.result.current.files?.layout_revisions?.zone_overrides).toBe("z-late");
 });
 it("real nonempty partial read and per-key null remain independently usable rather than globally quarantined",async()=>{
  m.state={...files(),listing_complete:false,listing_truncated:true,layout_revisions:{zone_overrides:null,item_order:"o1",view_prefs:"v1"}};
  const hook=iconOps();await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  expect(hook.result.current.data.error).toBeNull();
  expect(layoutSnapshotUnavailable(hook.result.current.data.files)).toBe(false);
  const a=hook.result.current.data.files!.items[0],b=hook.result.current.data.files!.items[1];
  await act(async()=>{await hook.result.current.ops.movePathsToZone([a.path],"dev");});
  await act(async()=>{await hook.result.current.ops.reorderItems([a.path],b,"after");});
  expect(writes()).toHaveLength(0);
  await act(async()=>{await hook.result.current.ops.setViewPrefs({snap_to_grid:false});});
  expect(writes()).toHaveLength(1);
  expect(writes()[0].args.expectedRevision).toBe("v1");
 });
});
