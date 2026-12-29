// @vitest-environment jsdom
//! Real layout caller hooks + existing Tauri bridge with an in-memory CAS adapter.
//! No real desktop paths, filesystem operations, registry, database or OS actions.
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFiles, DesktopFileItem } from "../lib/bridge/desktopLayer";

type Key = "zone_overrides" | "item_order" | "view_prefs";
type Snapshot = DesktopFiles & {
  layout_revisions?: Record<Key,string|null>;
  listing_complete?: boolean; listing_truncated?: boolean; listing_read_errors?: number;
};
type Call = { command: string; args: Record<string,unknown> };
const m = vi.hoisted(() => ({
  data: null as Snapshot|null,
  calls: [] as Call[],
  listeners: [] as Array<{name:string;cb:(event:{payload:unknown})=>void;alive:boolean}>,
  reads: [] as Promise<Snapshot>[],
  missingReceipt: false,
  seq: 0,
  t: (key: string) => key,
  blocked: [] as string[],
}));
const clone = <T,>(value:T):T => JSON.parse(JSON.stringify(value)) as T;
const writes = () => m.calls.filter(c=>["desktop_layer_zone_overrides_replace","desktop_layer_item_order_replace","desktop_layer_view_prefs_set"].includes(c.command));
const readCount=()=>m.calls.filter(c=>c.command==="desktop_layer_desktop_files").length;
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name:string,cb:(event:{payload:unknown})=>void) => {
    const item={name,cb,alive:true};m.listeners.push(item);return ()=>{item.alive=false;};
  }),
  emit: vi.fn(async ()=>{throw Error("No native emit in layout fixture")}),
  emitTo: vi.fn(async ()=>{throw Error("No native emit in layout fixture")}),
}));
vi.mock("../lib/errors",async (importOriginal)=>{
  const actual=await importOriginal<typeof import("../lib/errors")>();
  return {...actual,invokeCommand:vi.fn(async (command:string,args:Record<string,unknown>={})=>{
    m.calls.push({command,args:clone(args)});
    if(command==="desktop_layer_desktop_files")return m.reads.shift()??clone(m.data!);
    if(command==="desktop_layer_touch_desktop_watch")return 1;
    if(command==="desktop_layer_shell_badges")return {};
    if(command==="desktop_layer_shell_menu_prepare")return {session:"fixture-menu",items:[]};
    if(command==="desktop_layer_shell_menu_dismiss")return undefined;
    if(command==="fs_thumbnail")return null;
    if(command==="shelf_list")return {items:[],total:0,next_cursor:null};
    if(command==="desktop_layer_agenda")return {month:"2026-12",tasks:[]};
    if(command==="desktop_layer_metrics")return {cpu_percent:0,memory_percent:0,memory_used_bytes:0,memory_total_bytes:0,
      disk_percent:null,disk_label:null,disk_used_bytes:0,disk_total_bytes:0};
    const key=({
      desktop_layer_zone_overrides_replace:"zone_overrides",
      desktop_layer_item_order_replace:"item_order",
      desktop_layer_view_prefs_set:"view_prefs",
    } as Record<string,Key>)[command];
    if(!key){ m.blocked.push(command);throw Error("Unexpected native command "+command); }
    const state=m.data!;
    const rev=state.layout_revisions?.[key];
    if(args.expectedRevision!==undefined&&args.expectedRevision!==rev)throw Error("CAS conflict: stale layout token");
    if(key==="item_order"&&args.intent==="reorder"&&(state.listing_complete!==true||state.listing_truncated||state.listing_read_errors))
      throw Error("incomplete listing");
    const next=clone(state);
    if(key==="zone_overrides"){
      next.zone_overrides=clone(args.overrides as Record<string,string>);
      next.items=next.items.map(item=>({...item,zone:(next.zone_overrides?.[item.path.toLowerCase()]??item.auto_zone??item.zone) as DesktopFileItem["zone"]}));
    }else if(key==="item_order")next.item_order=clone(args.order as string[]);
    else next.view_prefs=clone(args.prefs as NonNullable<DesktopFiles["view_prefs"]>);
    if(next.layout_revisions)next.layout_revisions[key]=key+"-write"+(++m.seq);
    m.data=next;
    if(m.missingReceipt){const receipt=clone(next);delete receipt.layout_revisions;return receipt;}
    return clone(next);
  })};
});
vi.mock("../hooks/useLocale",()=>({useLocale:()=>({t:m.t,locale:"zh-CN"})}));
vi.mock("../lib/errorReport",async(importOriginal)=>({
  ...await importOriginal<typeof import("../lib/errorReport")>(),reportError:vi.fn()
}));
import { useIconFileActions } from "./useIconFileActions";
import { useLayerTidy } from "./useLayerTidy";
import { useCabinActions } from "./cabin/useCabinActions";
import { useCabinFileOps } from "./cabin/useCabinFileOps";
import { useCabinData } from "./cabin/useCabinData";
import { useDesktopLayerIcons } from "./useDesktopLayerIcons";
import DesktopIconSurface from "./DesktopIconSurface";

const makeItem=(id:string,zone:NonNullable<DesktopFileItem["auto_zone"]>="docs"):DesktopFileItem=>({
 id,path:"C:\\Fixture\\Desktop\\"+id+".md",name:id+".md",is_dir:false,ext:"md",size:1,modified_ms:100,zone,auto_zone:zone,
});
const files=(legacy=false):Snapshot=>{
 const data:Snapshot={user_desktop:"C:\\Fixture\\Desktop",public_desktop:null,
   items:[makeItem("a"),makeItem("b"),makeItem("inbox","inbox")],zone_overrides:{},item_order:[],
   view_prefs:{auto_arrange:false,snap_to_grid:true,sort_by:"name",icon_size:"medium",show_icons:true}};
 if(!legacy){data.layout_revisions={zone_overrides:"z1",item_order:"o1",view_prefs:"v1"};data.listing_complete=true;data.listing_truncated=false;data.listing_read_errors=0;}
 return data;
};
const key=(id:string)=>"c:\\fixture\\desktop\\"+id+".md";
function externalZone(value:Snapshot=clone(m.data!)):Snapshot{
 value.zone_overrides={...(value.zone_overrides??{}),[key("b")]:"apps"};
 value.items=value.items.map(i=>i.id==="b"? {...i,zone:"apps"}:i);
 if(value.layout_revisions)value.layout_revisions.zone_overrides="external-new";
 m.data=value;return clone(value);
}
const externalOrder=(state:Snapshot)=>{const result=clone(state);result.item_order=[key("b"),key("a"),key("inbox")];result.layout_revisions!.item_order="other-order";return result;};
const defer=()=>{let resolve!:(value:Snapshot)=>void;const promise=new Promise<Snapshot>(r=>resolve=r);return {promise,resolve};};
const emitSettings=(keys:string[])=>{for(const listener of m.listeners){if(listener.alive&&listener.name==="settings-changed")listener.cb({payload:{keys}});}};
const flush=async()=>{await act(async()=>{await Promise.resolve();await Promise.resolve();});};

const existingPointerEvent=globalThis.PointerEvent;
const noItems: DesktopFileItem[]=[];
beforeEach(()=>{
 if(typeof globalThis.PointerEvent==="undefined"){
   class FixturePointerEvent extends MouseEvent {
     readonly pointerId:number;
     constructor(type:string,init:PointerEventInit={}){super(type,init);this.pointerId=init.pointerId??0;}
   }
   globalThis.PointerEvent=FixturePointerEvent as unknown as typeof PointerEvent;
 }
 m.data=files();m.calls.length=0;m.listeners.length=0;m.reads.length=0;m.seq=0;m.missingReceipt=false;m.blocked.length=0;});
afterEach(()=>{cleanup();globalThis.PointerEvent=existingPointerEvent;expect(m.blocked).toEqual([]);vi.useRealTimers();});

function iconFixture(initial:Snapshot=clone(m.data!)) {
 const onFiles=vi.fn(),onRefresh=vi.fn();
 const hook=renderHook(({snapshot}:{snapshot:Snapshot})=>useIconFileActions({files:snapshot,onFiles,onRefresh}),{initialProps:{snapshot:initial}});
 return {...hook,onFiles,onRefresh};
}
const applyReceipt=(fn:unknown,receipt:Snapshot,origin:Snapshot)=>(fn as (receipt:Snapshot,origin?:Snapshot)=>void)(receipt,origin);

describe("R14 genuine layout mutation callers",()=>{
 it("stale direct grouping sends originating token, does not overwrite another window's successful map",async()=>{
  const f=iconFixture();externalZone();
  await act(async()=>f.result.current.movePathsToZone([files().items[0].path],"dev"));
  expect(writes()).toHaveLength(1);
  expect(writes()[0].args.expectedRevision).toBe("z1");
  expect(m.data!.zone_overrides).toEqual({[key("b")]:"apps"});
  expect(f.onFiles).not.toHaveBeenCalled();expect(f.onRefresh).toHaveBeenCalled();
 });
 it("icon tidy confirmation uses preview origin map + token, never a rerender's newest token",async()=>{
  const f=iconFixture();act(()=>f.result.current.openTidyPreview());
  expect(f.result.current.tidyPreview?.entries.length).toBe(1);
  const newer=externalZone();f.rerender({snapshot:newer});
  await act(async()=>f.result.current.confirmTidy());
  expect(writes()).toHaveLength(1);
  expect(writes()[0].args.expectedRevision).toBe("z1");
  expect((writes()[0].args.overrides as Record<string,string>)[key("b")]).toBeUndefined();
  expect(m.data!.zone_overrides).toEqual({[key("b")]:"apps"});
  expect(f.result.current.tidyPreview).toBeNull();expect(f.onRefresh).toHaveBeenCalled();
 });
 it("zone undo uses exact receipt token and rejects later independent map change without blind retry",async()=>{
  const f=iconFixture();
  await act(async()=>f.result.current.movePathsToZone([files().items[0].path],"dev"));
  const receipt=clone(m.data!);expect(f.result.current.canUndo).toBe(true);
  const newer=externalZone();f.rerender({snapshot:newer});
  await act(async()=>{expect(f.result.current.undoLast()).toBe(true);await Promise.resolve();});
  await waitFor(()=>expect(writes()).toHaveLength(2));
  expect(writes()[1].args.expectedRevision).toBe(receipt.layout_revisions!.zone_overrides);
  expect(m.data!.zone_overrides).toEqual({[key("a")]:"dev",[key("b")]:"apps"});
  expect(f.onRefresh).toHaveBeenCalled();expect(f.result.current.canUndo).toBe(false);
 });
 it("modern null token blocks only that key, view settings can still use their own independent revision",async()=>{
  m.data!.layout_revisions!.zone_overrides=null;
  const f=iconFixture();
  await act(async()=>f.result.current.movePathsToZone([files().items[0].path],"dev"));
  expect(writes()).toHaveLength(0);
  await act(async()=>f.result.current.setViewPrefs({snap_to_grid:false}));
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({command:"desktop_layer_view_prefs_set",args:{expectedRevision:"v1"}});
  expect(m.data!.view_prefs!.snap_to_grid).toBe(false);
 });
 it("known-incomplete modern order, unknown scope modern order, and legacy unseen ranks never write",async()=>{
  for(const snapshot of [
    {...files(),listing_complete:false,listing_truncated:true},
    {...files(),listing_complete:undefined,listing_truncated:undefined,listing_read_errors:undefined},
    {...files(true),item_order:[key("unseen")]},
  ]){
    m.data=snapshot;const f=iconFixture(snapshot);
    await act(async()=>f.result.current.reorderItems([snapshot.items[0].path],snapshot.items[1],"after"));
    expect(writes()).toHaveLength(0);expect(f.onRefresh).toHaveBeenCalled();
    f.unmount();
  }
 });
 it("complete new ordering sends reorder intent and undo sends restore intent with committed revision",async()=>{
  const f=iconFixture();
  await act(async()=>f.result.current.reorderItems([files().items[0].path],files().items[1],"after"));
  expect(writes()[0]).toMatchObject({command:"desktop_layer_item_order_replace",args:{expectedRevision:"o1",intent:"reorder"}});
  const receipt=clone(m.data!);expect(receipt.item_order).toEqual([key("b"),key("a"),key("inbox")]);
  f.rerender({snapshot:receipt});
  await act(async()=>{expect(f.result.current.undoLast()).toBe(true);await Promise.resolve();});
  await waitFor(()=>expect(writes()).toHaveLength(2));
  expect(writes()[1].args).toEqual({order:[],expectedRevision:receipt.layout_revisions!.item_order,intent:"restore"});
  expect(m.data!.item_order).toEqual([]);
 });
 it("old backend legacy small listing remains usable and omits new wire fields (not CAS safe)",async()=>{
  m.data=files(true);const f=iconFixture();
  await act(async()=>f.result.current.movePathsToZone([files().items[0].path],"dev"));
  expect(writes()[0].args).toEqual({overrides:{[key("a")]:"dev"}});
  f.rerender({snapshot:clone(m.data!)});
  await act(async()=>f.result.current.reorderItems([files().items[0].path],files().items[1],"after"));
  expect(writes()[1].args).not.toHaveProperty("expectedRevision");
  expect(writes()[1].args).not.toHaveProperty("intent");
 });
 it("missing revision on modern write receipt does not offer legacy undo fallback",async()=>{
  m.missingReceipt=true;
  const f=iconFixture();
  await act(async()=>f.result.current.movePathsToZone([files().items[0].path],"dev"));
  expect(writes()).toHaveLength(1);
  expect(f.result.current.canUndo).toBe(false);
  expect(f.result.current.toast?.message).toContain("desktopLayer.layout.undoUnavailable");
 });
 it("default layer tidy preview keeps its originating revision and refreshes after a rejected confirmation",async()=>{
  const onFilesChanged=vi.fn();
  const f=renderHook(()=>useLayerTidy({enabled:true,onFilesChanged,t:m.t}));
  await act(async()=>f.result.current.request());expect(f.result.current.pending).not.toBeNull();
  externalZone();
  await act(async()=>f.result.current.confirm());
  expect(writes()[0].args.expectedRevision).toBe("z1");
  expect(m.data!.zone_overrides).toEqual({[key("b")]:"apps"});
  expect(f.result.current.pending).toBeNull();expect(onFilesChanged).toHaveBeenCalled();
 });
 it("cabin direct tidy and undo use the originating and returned revisions, stale undo is reported",async()=>{
  const notify=vi.fn(),reloadFiles=vi.fn(),applyFiles=vi.fn();
  const data={files:clone(m.data!),filesError:null,agenda:null,shelf:null,metrics:null,reloadFiles,
    applyFiles,reloadAgenda:vi.fn(),reloadShelf:vi.fn()};
  const f=renderHook(()=>useCabinActions({runtime:{} as Parameters<typeof useCabinActions>[0]["runtime"],
    data,focus:{} as Parameters<typeof useCabinActions>[0]["focus"],t:m.t,notify}));
  await act(async()=>f.result.current.runTidy());
  expect(writes()[0].args.expectedRevision).toBe("z1");
  const revision=m.data!.layout_revisions!.zone_overrides;
  const toast=notify.mock.calls.at(-1)![0];expect(typeof toast.onAction).toBe("function");
  externalZone();
  await act(async()=>{toast.onAction();await Promise.resolve();});
  await waitFor(()=>expect(writes()).toHaveLength(2));
  expect(writes()[1].args.expectedRevision).toBe(revision);
  expect(m.data!.zone_overrides?.[key("b")]).toBe("apps");expect(reloadFiles).toHaveBeenCalled();
 });
 it("cabin move and actual drag reorder use separate key tokens; incomplete scope blocks drag write",async()=>{
  const onFiles=vi.fn(),onRefresh=vi.fn(),notify=vi.fn();
  function Harness({snapshot}:{snapshot:Snapshot}) {
    const ops=useCabinFileOps({open:true,searchActive:false,files:snapshot,items:snapshot.items,onFiles,onRefresh,
      t:m.t,notify,openPath:vi.fn()});
    return <>{snapshot.items.map(item=><button key={item.id} data-testid={item.id}
       data-drop-role="item" data-item-id={item.id}
       onPointerDown={event=>ops.onItemPointerDown(item,event)}>{item.name}</button>)}
       <button data-testid="zone" onClick={()=>void ops.moveToZone([snapshot.items[0].path],"dev")}>zone</button></>;
  }
  const snapshot=clone(m.data!),r=render(<Harness snapshot={snapshot}/>);
  fireEvent.click(screen.getByTestId("zone"));await waitFor(()=>expect(writes()).toHaveLength(1));
  expect(writes()[0].args.expectedRevision).toBe("z1");
  // Re-render original grouping with updated independent zone ticket, keep a/b in same displayed group.
  const next={...snapshot,layout_revisions:m.data!.layout_revisions};r.rerender(<Harness snapshot={next}/>);
  const drag=()=>{
    fireEvent.pointerDown(screen.getByTestId("a"),{button:0,buttons:1,pointerId:11,clientX:10,clientY:10});
    fireEvent.pointerMove(screen.getByTestId("b"),{buttons:1,pointerId:11,clientX:60,clientY:60});
    fireEvent.pointerUp(screen.getByTestId("b"),{pointerId:11,clientX:60,clientY:60});
  };
  drag();await waitFor(()=>expect(writes()).toHaveLength(2));
  expect(writes()[1].args).toMatchObject({expectedRevision:"o1",intent:"reorder"});
  r.rerender(<Harness snapshot={{...next,layout_revisions:m.data!.layout_revisions,listing_complete:false,listing_truncated:true}}/>);
  drag();await flush();expect(writes()).toHaveLength(2);expect(onRefresh).toHaveBeenCalled();
 });
});

describe("R14 genuine snapshot hooks and filtered layout readbacks",()=>{
 it("late desktop reload cannot replace already returned mutation receipt",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files).not.toBeNull());
  const origin=hook.result.current.files as Snapshot,stale=defer();m.reads.push(stale.promise);
  act(()=>hook.result.current.reload());await waitFor(()=>expect(readCount()).toBe(2));
  const receipt=externalZone();act(()=>applyReceipt(hook.result.current.applyFiles,receipt,origin));
  await act(async()=>stale.resolve(origin));
  expect(hook.result.current.files?.zone_overrides).toEqual(receipt.zone_overrides);
 });
 it("opaque independent-key whole receipts arriving out of order never roll back newer view",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files).not.toBeNull());
  const origin=hook.result.current.files as Snapshot,zone=externalZone(),newer=externalOrder(zone);m.data=newer;
  act(()=>applyReceipt(hook.result.current.applyFiles,newer,origin));
  act(()=>applyReceipt(hook.result.current.applyFiles,zone,origin));
  expect(hook.result.current.files?.item_order).toEqual(newer.item_order);
  await waitFor(()=>expect(hook.result.current.files?.item_order).toEqual(newer.item_order));
 });
 it("committed layout receipt with failed directory scan never erases visible files",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files?.items.length).toBe(3));
  const origin=hook.result.current.files as Snapshot,committed=externalZone();
  const receipt={...committed,items:[],listing_complete:false,listing_read_errors:1};
  act(()=>applyReceipt(hook.result.current.applyFiles,receipt,origin));
  expect(hook.result.current.files?.items.length).toBe(3);
  await waitFor(()=>expect(hook.result.current.files?.zone_overrides).toEqual(committed.zone_overrides));
  expect(hook.result.current.files?.items.length).toBe(3);
 });
 it("layout settings invalidations coalesce without writes; unrelated setting does not reload",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files).not.toBeNull());
  await flush();const reads=readCount();
  act(()=>emitSettings(["theme","desktop_layer_enabled"]));
  await act(async()=>{await new Promise(r=>setTimeout(r,70));});
  expect(readCount()).toBe(reads);
  const receipt=externalZone();
  act(()=>{emitSettings(["desktop_layer_zone_overrides"]);emitSettings(["desktop_layer_item_order"]);emitSettings(["desktop_layer_view_prefs"]);});
  await waitFor(()=>expect(hook.result.current.files?.zone_overrides).toEqual(receipt.zone_overrides));
  expect(readCount()).toBe(reads+1);expect(writes()).toHaveLength(0);
 });
 it("cabin reload uses same stale-read protection; closed cabin ignores delayed external completion",async()=>{
  const hook=renderHook(({open})=>useCabinData(open),{initialProps:{open:true}});
  await waitFor(()=>expect(hook.result.current.files).not.toBeNull());
  const origin=hook.result.current.files as Snapshot,stale=defer();m.reads.push(stale.promise);
  act(()=>{hook.result.current.reloadFiles();});await waitFor(()=>expect(readCount()).toBe(2));
  const receipt=externalZone();act(()=>applyReceipt(hook.result.current.applyFiles,receipt,origin));
  await act(async()=>stale.resolve(origin));
  expect(hook.result.current.files?.zone_overrides).toEqual(receipt.zone_overrides);
  hook.rerender({open:false});await flush();const reads=readCount();
  act(()=>emitSettings(["desktop_layer_zone_overrides"]));await act(async()=>{await new Promise(r=>setTimeout(r,70));});
  expect(readCount()).toBe(reads);
 });
});

const failedListing=(source:Snapshot):Snapshot=>({...clone(source),items:[],listing_complete:false,listing_truncated:false,listing_read_errors:1});

describe("R14 failed enumeration quarantine and shared path normalization",()=>{
 it("empty failed read preserves cached items, revokes all layout tickets and restores real revisions only on valid read",async()=>{
  const hook=renderHook(()=>{
    const data=useDesktopLayerIcons(true);
    const ops=useIconFileActions({files:data.files,onFiles:data.applyFiles,onRefresh:data.reload});
    return {data,ops};
  });
  await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  const original=hook.result.current.data.files as Snapshot;
  await act(async()=>hook.result.current.ops.movePathsToZone([original.items[0].path],"dev"));
  const committed=clone(m.data!);
  expect(hook.result.current.ops.canUndo).toBe(true);
  await act(async()=>hook.result.current.ops.openTidyPreview());
  m.data=failedListing(committed);
  await act(async()=>hook.result.current.data.reload());
  await waitFor(()=>expect(hook.result.current.data.error).toBeTruthy());
  expect(hook.result.current.data.files?.items).toHaveLength(3);
  expect(hook.result.current.data.files?.layout_revisions).toEqual({zone_overrides:null,item_order:null,view_prefs:null});
  expect(hook.result.current.data.files?.listing_complete).toBe(false);
  const previousWrites=writes().length;
  await act(async()=>hook.result.current.ops.confirmTidy()); // stale preview cannot use preserved old paths
  await act(async()=>hook.result.current.ops.movePathsToZone([original.items[0].path],"apps"));
  await act(async()=>hook.result.current.ops.reorderItems([original.items[0].path],original.items[1],"after"));
  await act(async()=>hook.result.current.ops.setViewPrefs({snap_to_grid:false}));
  await act(async()=>{hook.result.current.ops.undoLast();await Promise.resolve();});
  expect(writes()).toHaveLength(previousWrites);
  m.data=committed;await act(async()=>hook.result.current.data.reload());
  await waitFor(()=>expect(hook.result.current.data.error).toBeNull());
  expect(hook.result.current.data.files?.listing_complete).toBe(true);
  expect(hook.result.current.data.files?.layout_revisions).toEqual(committed.layout_revisions);
  await act(async()=>hook.result.current.ops.setViewPrefs({snap_to_grid:false}));
  expect(writes().at(-1)?.args.expectedRevision).toBe(committed.layout_revisions?.view_prefs);
 });
 it("failure receipt immediately quarantines original action tickets before its scheduled readback",async()=>{
  const hook=renderHook(()=>useDesktopLayerIcons(true));
  await waitFor(()=>expect(hook.result.current.files?.items).toHaveLength(3));
  const origin=hook.result.current.files as Snapshot,committed=externalZone();
  m.data=failedListing(committed);
  await act(async()=>applyReceipt(hook.result.current.applyFiles,failedListing(committed),origin));
  expect(hook.result.current.error).toBeTruthy();
  expect(hook.result.current.files?.items).toHaveLength(3);
  expect(hook.result.current.files?.layout_revisions).toEqual({zone_overrides:null,item_order:null,view_prefs:null});
  m.data=committed;await act(async()=>hook.result.current.reload());
  await waitFor(()=>expect(hook.result.current.error).toBeNull());
 });
 it("actual desktop surface keeps failed-read cache visible but closes prior confirmation and forbids old-path menu, delete, open and layout actions",async()=>{
  function Harness(){
    const data=useDesktopLayerIcons(true);
    return <DesktopIconSurface files={data.files} loading={data.loading} error={data.error}
      onFiles={data.applyFiles} onRefresh={data.reload} refreshKey={data.refreshKey}/>;
  }
  render(<Harness/>);
  await waitFor(()=>expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(3));
  const item=screen.getAllByTestId("desktop-layer-desktop-item")[0];
  fireEvent.contextMenu(item);
  await waitFor(()=>expect(screen.getByTestId("desktop-layer-icon-menu")).toBeTruthy());
  fireEvent.click(screen.getByTestId("desktop-layer-delete-action"));
  expect(screen.getByTestId("desktop-layer-delete-confirm")).toBeTruthy();
  m.data=failedListing(m.data!);await act(async()=>{emitSettings(["desktop_layer_zone_overrides"]);});
  // Legacy has no event listener: trigger existing refresh control too.
  fireEvent.click(screen.getAllByTitle("settings.desktopLayer.iconsRefresh")[0]);
  await waitFor(()=>expect(screen.queryByText(/Could not read|desktopLayer\.layout\.readUnavailable/)).toBeTruthy());
  expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();
  expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(3);
  const stale=screen.getAllByTestId("desktop-layer-desktop-item")[0];
  fireEvent.click(stale);fireEvent.click(stale);fireEvent.contextMenu(stale);
  fireEvent.keyDown(window,{key:"Delete"});fireEvent.keyDown(window,{key:"Enter"});
  fireEvent.click(screen.getByTestId("desktop-layer-tidy-btn"));
  await flush();
  expect(screen.queryByTestId("desktop-layer-icon-menu")).toBeNull();
  expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();
  expect(screen.queryByTestId("desktop-layer-tidy-confirm")).toBeNull();
  expect(writes()).toHaveLength(0);
  expect(m.calls.filter(c=>/^(fs_(open|rename|move|delete|drag)|desktop_layer_prompt_open)/.test(c.command))).toEqual([]);
 });
 it("cabin cached old paths cannot be opened, selected, dragged, renamed, deleted or grouped during failed read",async()=>{
  const openPath=vi.fn(),notify=vi.fn();
  const hook=renderHook(()=>{
    const data=useCabinData(true);
    const ops=useCabinFileOps({open:true,searchActive:false,files:data.files,items:data.files?.items??noItems,
      onFiles:data.applyFiles,onRefresh:data.reloadFiles,openPath,t:m.t,notify});
    return {data,ops};
  });
  await waitFor(()=>expect(hook.result.current.data.files?.items).toHaveLength(3));
  const old=hook.result.current.data.files!.items[0];
  await act(async()=>{hook.result.current.ops.onItemClick(old,{});hook.result.current.ops.startRename(old);});
  expect(hook.result.current.ops.selected.has(old.id)).toBe(true);
  m.data=failedListing(m.data!);await act(async()=>hook.result.current.data.reloadFiles());
  await waitFor(()=>expect(hook.result.current.data.filesError).toBeTruthy());
  expect(hook.result.current.ops.selected.size).toBe(0);
  expect(hook.result.current.ops.rename).toBeNull();
  await act(async()=>{
    hook.result.current.ops.openItem(old);
    hook.result.current.ops.startRename(old);
    await hook.result.current.ops.requestDelete([old.path]);
    await hook.result.current.ops.addToShelf([old.path]);
    await hook.result.current.ops.moveToZone([old.path],"apps");
    hook.result.current.ops.openNewMenu();
  });
  expect(openPath).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
  expect(m.calls.filter(c=>/^(fs_(open|rename|move|delete|drag|windows_new_menu)|shelf_add)/.test(c.command))).toEqual([]);
 });
 it("legacy path validation recognizes existing normalized rank with terminal separator, without permitting unseen ranks",async()=>{
  const snapshot=files(true);snapshot.item_order=[snapshot.items[0].path+"\\"];
  m.data=snapshot;const f=iconFixture(snapshot);
  await act(async()=>f.result.current.reorderItems([snapshot.items[0].path],snapshot.items[1],"after"));
  expect(writes()).toHaveLength(1);
  expect(writes()[0].args).not.toHaveProperty("expectedRevision");
 });
});
