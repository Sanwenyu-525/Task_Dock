// @vitest-environment jsdom
//! Actual read-only Drawer + real filtered layout event bridge; synthetic IPC responses only.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";

const m=vi.hoisted(()=>({
  read:vi.fn(),shelf:vi.fn(),state:vi.fn(),
  drawer:null as null|((value:{open:boolean;zone:"docs"|"dev"|"shelf"|null})=>void),
  settings:[] as Array<{cb:(event:{payload:unknown})=>void;active:boolean}>,
  blocked:[] as string[],
}));
vi.mock("@tauri-apps/api/event",()=>({
  listen:vi.fn(async(name:string,cb:(event:{payload:unknown})=>void)=>{
    if(name!=="settings-changed"){m.blocked.push(name);throw Error("Unexpected native event "+name);}
    const listener={cb,active:true};m.settings.push(listener);return ()=>{listener.active=false;};
  }),
}));
vi.mock("../lib/bridge/desktopLayer",async(importOriginal)=>({
  ...await importOriginal<typeof import("../lib/bridge/desktopLayer")>(),
  desktopLayerDesktopFiles:()=>m.read(),
}));
vi.mock("../lib/bridge/shelf",()=>({shelfList:()=>m.shelf()}));
vi.mock("../lib/bridge/desktopLayerDrawer",()=>({
  desktopLayerDrawerState:()=>m.state(),
  onDesktopLayerDrawer:async(cb:NonNullable<typeof m.drawer>)=>{m.drawer=cb;return ()=>{m.drawer=null;};},
}));
vi.mock("./cabin/CabinFileIcon",()=>({default:()=>null}));
import DesktopLayerDrawer from "./DesktopLayerDrawer";

const item=(id:string,zone:NonNullable<DesktopFileItem["auto_zone"]>):DesktopFileItem=>({
 id,name:id+".txt",path:"C:\\Fixture\\Desktop\\"+id+".txt",is_dir:false,ext:"txt",
 size:1,modified_ms:1,zone,auto_zone:zone,
});
const full=(items:DesktopFileItem[]=[]):DesktopFiles=>({
 user_desktop:"C:\\Fixture\\Desktop",public_desktop:"C:\\Fixture\\Public",items,
 listing_complete:true,listing_truncated:false,listing_read_errors:0,
 layout_revisions:{zone_overrides:"z1",item_order:"o1",view_prefs:"v1"},
});
const failed=():DesktopFiles=>({...full(),listing_complete:false,listing_read_errors:1});
const count=()=>screen.getByTestId("desktop-layer-drawer-count").textContent;
const failure=()=>screen.queryByTestId("desktop-layer-drawer-error");
const empty=()=>screen.queryByTestId("desktop-layer-drawer-empty");
const grid=()=>screen.queryByTestId("desktop-layer-drawer-grid");
const text=()=>screen.getByTestId("desktop-layer-drawer").textContent;
const emit=async(value:{open:boolean;zone:"docs"|"dev"|"shelf"|null})=>{await act(async()=>{m.drawer?.(value);});};
const invalidate=async()=>{await act(async()=>{
 for(const l of m.settings)if(l.active)l.cb({payload:{keys:["desktop_layer_zone_overrides"]}});
});};
beforeEach(()=>{
 m.read.mockReset();m.read.mockResolvedValue(full());
 m.shelf.mockReset();m.shelf.mockResolvedValue({items:[],total:0});
 m.state.mockReset();m.state.mockResolvedValue({open:false,zone:null});
 m.drawer=null;m.settings.length=0;m.blocked.length=0;
});
afterEach(()=>{cleanup();expect(m.blocked).toEqual([]);});
async function openDocs(){
 render(<DesktopLayerDrawer/>);
 await waitFor(()=>expect(m.drawer).not.toBeNull());
 await emit({open:true,zone:"docs"});
}
describe("desktop drawer enumeration scope contract",()=>{
 it("resolved empty directory with read errors is a real error, neither count zero nor empty success",async()=>{
  m.read.mockResolvedValue(failed());
  await openDocs();
  await waitFor(()=>expect(failure()?.textContent).toBe("读取分区内容失败"));
  expect(count()).toBe("—");
  expect(empty()).toBeNull();expect(grid()).toBeNull();
  expect(m.shelf).not.toHaveBeenCalled();
 });
 it("complete zero directory remains affirmative empty and count zero",async()=>{
  m.read.mockResolvedValue(full());
  await openDocs();
  await waitFor(()=>expect(empty()).not.toBeNull());
  expect(count()).toBe("0 项");
  expect(failure()).toBeNull();
 });
 it("truncated or read-error nonempty listing displays real preview as scope-limited data, not exact count",async()=>{
  const observed=[item("known-doc","docs"),item("known-dev","dev")];
  m.read.mockResolvedValue({...full(observed),listing_complete:false,listing_truncated:true});
  await openDocs();
  await waitFor(()=>expect(grid()?.textContent).toContain("known-doc.txt"));
  expect(count()).toBe("已读 1 项");
  expect(text()).toContain("仅显示已读取内容");
  expect(failure()).toBeNull();
  m.read.mockResolvedValue({...full(observed),listing_complete:false,listing_read_errors:2});
  await emit({open:true,zone:"docs"});
  await waitFor(()=>expect(grid()?.textContent).toContain("known-doc.txt"));
  expect(count()).toBe("已读 1 项");
  expect(failure()).toBeNull();
 });
 it("zero matches in an incomplete scan is explicitly unknown, never claims that the zone is empty",async()=>{
  m.read.mockResolvedValue({...full([item("only-dev","dev")]),listing_complete:false,listing_truncated:true});
  await openDocs();
  await waitFor(()=>expect(empty()?.textContent).toBe("已读取内容中暂无匹配项，分区尚未读全"));
  expect(count()).toBe("已读 0 项");
  expect(failure()).toBeNull();expect(grid()).toBeNull();
 });
 it("settings readback failure clears old preview; following complete empty response clears failure, without replay",async()=>{
  m.read.mockResolvedValueOnce(full([item("known","docs")])).mockResolvedValueOnce(failed()).mockResolvedValueOnce(full());
  await openDocs();
  await waitFor(()=>expect(grid()?.textContent).toContain("known.txt"));
  await waitFor(()=>expect(m.settings.some(l=>l.active)).toBe(true));
  await invalidate();
  await waitFor(()=>expect(failure()).not.toBeNull());
  expect(count()).toBe("—");expect(grid()).toBeNull();expect(empty()).toBeNull();
  await invalidate();
  await waitFor(()=>expect(empty()).not.toBeNull());
  expect(failure()).toBeNull();expect(count()).toBe("0 项");
  expect(m.read).toHaveBeenCalledTimes(3);
  expect(m.shelf).not.toHaveBeenCalled();
 });
 it("old failed response after switching zone cannot replace new complete preview",async()=>{
  let resolveOld!:(value:DesktopFiles)=>void;
  m.read.mockImplementationOnce(()=>new Promise<DesktopFiles>(r=>{resolveOld=r;})).mockResolvedValueOnce(full([item("new-dev","dev")]));
  await openDocs();await waitFor(()=>expect(m.read).toHaveBeenCalledTimes(1));
  await emit({open:true,zone:"dev"});
  await waitFor(()=>expect(grid()?.textContent).toContain("new-dev.txt"));
  await act(async()=>{resolveOld(failed());});
  expect(grid()?.textContent).toContain("new-dev.txt");
  expect(count()).toBe("1 项");expect(failure()).toBeNull();
 });
});
