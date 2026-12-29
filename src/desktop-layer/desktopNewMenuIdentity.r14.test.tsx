// @vitest-environment jsdom
//! Genuine desktop icon file-actions hook with real bridge request serialization.
//! Synthetic command sink: no native calls, actual files or rename dialogs.
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";

type Call={ command:string; args:Record<string,unknown> };
const m=vi.hoisted(()=>({
 calls:[] as Call[],blocked:[] as string[],after:null as DesktopFiles|null,
 failure:null as Error|null,
 t:(key:string)=>key,
}));
vi.mock("@tauri-apps/api/event",()=>({
 listen:vi.fn(async(name:string)=>{
  if(name!=="desktop-layer://prompt-result"){m.blocked.push(name);throw Error("Unexpected event "+name);}
  return ()=>{};
 }),
}));
vi.mock("../lib/errors",async(importOriginal)=>{
 const actual=await importOriginal<typeof import("../lib/errors")>();
 return {...actual,invokeCommand:vi.fn(async(command:string,args:Record<string,unknown>={})=>{
  m.calls.push({command,args});
  switch(command){
   case "fs_windows_new_menu_create":if(m.failure)throw m.failure;return undefined;
   case "desktop_layer_desktop_files":return m.after;
   case "desktop_layer_prompt_open":return {request_id:"fixture-prompt",name:"fixture",is_dir:false};
   case "fs_create_dir":return "C:\\Fixture\\Desktop\\authoritative-new-folder";
   default:m.blocked.push(command);throw Error("Prohibited test command "+command);
  }
 })};
});
vi.mock("../lib/errorReport",async(importOriginal)=>({
 ...await importOriginal<typeof import("../lib/errorReport")>(),reportError:vi.fn(),recordBackgroundError:vi.fn(),
}));
vi.mock("../hooks/useLocale",()=>({useLocale:()=>({t:m.t,locale:"zh-CN"})}));
import { useIconFileActions } from "./useIconFileActions";
const item=(id:string):DesktopFileItem=>({
 id,name:id+".txt",path:"C:\\Fixture\\Desktop\\"+id+".txt",is_dir:false,ext:"txt",size:10,
 modified_ms:1,zone:"docs",auto_zone:"docs",
});
const full=(items:DesktopFileItem[]):DesktopFiles=>({
 user_desktop:"C:\\Fixture\\Desktop",public_desktop:"C:\\Fixture\\Public",items,
 listing_complete:true,listing_truncated:false,listing_read_errors:0,
 layout_revisions:{zone_overrides:"z1",item_order:"o1",view_prefs:"v1"},
});
const commands=()=>m.calls.map(c=>c.command);
function fixture(files:DesktopFiles){
 const onRefresh=vi.fn();
 const hook=renderHook(()=>useIconFileActions({files,onRefresh}));
 return {...hook,onRefresh};
}
beforeEach(()=>{m.calls.length=0;m.blocked.length=0;m.after=null;m.failure=null;});
afterEach(()=>{cleanup();expect(m.blocked).toEqual([]);});
describe("identity-safe Windows New menu caller",()=>{
 it("one unique diff in complete before/after listing does not prove the item was created by the void shell command",async()=>{
  const before=full([item("known")]),f=fixture(before);
  m.after=full([item("known"),item("concurrent-unrelated")]);
  await act(async()=>{await f.result.current.createFromNewMenu("fixture-session",12);});
  expect(m.calls[0]).toEqual({command:"fs_windows_new_menu_create",args:{session:"fixture-session",id:12}});
  expect(f.onRefresh).toHaveBeenCalledTimes(1);
  expect(commands()).toEqual(["fs_windows_new_menu_create"]);
 });
 it("incomplete origin and concurrent enumeration additions must not become guessed rename targets",async()=>{
  const before={...full([item("known")]),listing_complete:false,listing_truncated:true};
  const f=fixture(before);
  // The formerly unlisted existing item appears first; actual user-created item could be second or not yet visible.
  m.after=full([item("known"),item("previously-hidden"),item("possibly-new")]);
  await act(async()=>{await f.result.current.createFromNewMenu("fixture-session",13);});
  expect(f.onRefresh).toHaveBeenCalledTimes(1);
  expect(commands()).toEqual(["fs_windows_new_menu_create"]);
 });
 it("failed native activation may have side effects: refresh once, preserve error, never replay or guess identity",async()=>{
  const f=fixture(full([item("known")]));
  m.failure=Error("native activation outcome unknown");
  m.after=full([item("known"),item("unattributed")]);
  await act(async()=>{await expect(f.result.current.createFromNewMenu("fixture-session",14)).rejects.toThrow("outcome unknown");});
  expect(f.onRefresh).toHaveBeenCalledTimes(1);
  expect(commands()).toEqual(["fs_windows_new_menu_create"]);
 });
 it("positive control: direct create directory returns an exact path and still opens that rename prompt",async()=>{
  const f=fixture(full([item("known")]));
  await act(async()=>{await f.result.current.createNewFolder();});
  await waitFor(()=>expect(commands()).toEqual(["fs_create_dir","desktop_layer_prompt_open"]));
  expect(m.calls[1].args).toEqual({path:"C:\\Fixture\\Desktop\\authoritative-new-folder"});
  expect(f.onRefresh).toHaveBeenCalledTimes(1);
 });
});
