/* @vitest-environment jsdom */
import React,{act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {NovelNotesList} from "../NovelNotesList";
import type {NovelAnnotationListEntry} from "../../lib/novelAnnotations";

const io=vi.hoisted(()=>({press:new Map<string,()=>void>(),copy:vi.fn(async(_text:string):Promise<void>=>undefined),toast:vi.fn()}));
vi.mock("../../features/tools/shared/nativeTools",()=>({writeClipboard:io.copy}));
vi.mock("../../feedback/ToastProvider",()=>({useToast:()=>({showToast:io.toast})}));
vi.mock("../../theme/ThemeProvider",()=>({useTheme:()=>({scheme:"light",tokens:new Proxy({}, {get:(_target,key)=>String(key)})})}));
vi.mock("../icons/AppIcon",()=>({AppIcon:()=>null}));
vi.mock("react-native",async()=>{
  const React=await import("react");
  const flatten=(style:any):Record<string,any>=>Array.isArray(style)?Object.assign({},...style.map(flatten)):style??{};
  return {
    View:(p:Record<string,any>)=>React.createElement("div",{"aria-label":p.accessibilityLabel,"data-fill":flatten(p.style).backgroundColor},p.children),
    Text:(p:Record<string,any>)=>React.createElement("span",{"data-lines":p.numberOfLines,"data-ink":flatten(p.style).color},p.children),
    TextInput:(p:Record<string,any>)=>React.createElement("textarea",{"aria-label":p.accessibilityLabel,value:p.value,readOnly:p.editable===false,onChange:(event:React.ChangeEvent<HTMLTextAreaElement>)=>p.onChangeText?.(event.target.value)}),
    Pressable:(p:Record<string,any>)=>{
      if(p.accessibilityLabel)io.press.set(p.accessibilityLabel,p.onPress);
      return React.createElement("button",{"aria-label":p.accessibilityLabel,onClick:p.onPress,disabled:p.disabled,
        "aria-expanded":p.accessibilityState?.expanded,"data-opacity":flatten(p.style).opacity},p.children);
    },
    StyleSheet:{create:(v:unknown)=>v,hairlineWidth:1},
  };
});
(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
const roots:{root:ReturnType<typeof createRoot>;host:HTMLDivElement}[]=[];
beforeEach(()=>{io.copy.mockReset().mockResolvedValue(undefined);io.toast.mockClear();io.press.clear();});
afterEach(()=>{for(const {root,host} of roots.splice(0)){act(()=>root.unmount());host.remove();}});
const excerpt="旧摘录可核对快照。".repeat(8);
const note="这里是不应丢失的长批注，保留作者原话。".repeat(8);
function entry(overrides:Partial<NovelAnnotationListEntry>={}):NovelAnnotationListEntry{
  return {id:"n1",sourceBinding:"fixture-mirror",scopedRecordVersion:"a".repeat(64),chapterId:"c1",
    chapterNo:1,chapterTitle:"测试章",paraIndex:1,excerpt,note,kind:"annotation",savedAt:11,stale:false,syncState:"synced",...overrides};
}
function mount(initial:NovelAnnotationListEntry[], sourceSignal?:AbortSignal){
  const host=document.createElement("div");document.body.appendChild(host);const root=createRoot(host);
  roots.push({root,host});
  const jump=vi.fn(),remove=vi.fn(),onExport=vi.fn(),edit=vi.fn(async()=>true),resolve=vi.fn(async()=>true),send=vi.fn();
  const render=(entries=initial,signal=sourceSignal,ready=true)=>act(()=>root.render(React.createElement(NovelNotesList,{
    entries,sourceSignal:signal,ready,now:11,onJump:jump,onAskDelete:remove,onEditNote:edit,onResolveConflict:resolve,onExport,onSendToComputer:send,
  })));
  render();
  return {root,host,render,jump,remove,onExport,edit,resolve,send};
}
const btn=(host:HTMLElement,label:string,index=0)=>host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)[index];
const span=(host:HTMLElement,value:string)=>Array.from(host.querySelectorAll("span")).find(el=>el.textContent===value);
async function click(el:HTMLButtonElement){expect(el).toBeTruthy();await act(async()=>el.click());}
it("long unavailable snapshots can expand/collapse and copy full original evidence without opening another window",async()=>{
  const record=entry({id:undefined,sourceBinding:undefined,scopedRecordVersion:undefined,localRecordVersion:"legacy-1",kind:undefined,syncState:undefined,stale:true});
  const {host,jump}=mount([record],new AbortController().signal);
  const quote=()=>span(host,`“${excerpt}”`)!;
  const thought=()=>span(host,note)!;
  expect(quote().getAttribute("data-lines")).toBe("2");
  expect(thought().getAttribute("data-lines")).toBe("2");
  expect(host.textContent).toContain("原段落已变化");
  expect(span(host,"旧记录（推测批注）")?.getAttribute("data-ink")).toBe("#b45309");
  await click(btn(host,"展开原文快照全文"));
  expect(quote().hasAttribute("data-lines")).toBe(false);expect(thought().hasAttribute("data-lines")).toBe(false);
  await click(btn(host,"复制这条原文快照"));
  expect(io.copy).toHaveBeenCalledWith(`${excerpt}\n\n历史附记：${note}`);expect(jump).not.toHaveBeenCalled();
  await click(btn(host,"收起原文快照"));expect(quote().getAttribute("data-lines")).toBe("2");
});
it("same ID refreshed with a different exact record: stale native actions cannot jump, copy, delete, or edit",async()=>{
  const original=entry(),source=new AbortController().signal;
  const {host,render,jump,remove,onExport}=mount([original],source);
  const labels=["定位到第 2 段批注","删除这条摘录与想法","复制这条原文快照","编辑这条批注","导出摘录与想法"];
  const queued=labels.map(label=>io.press.get(label)!);expect(queued.every(Boolean)).toBe(true);
  const updated=entry({scopedRecordVersion:"b".repeat(64),note:"同步后真正的新意见"});
  render([updated]);
  await act(async()=>queued.forEach(action=>action()));
  expect(jump).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();expect(io.copy).not.toHaveBeenCalled();expect(onExport).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")).toBeNull();
  await click(btn(host,labels[0]));expect(jump).toHaveBeenCalledWith(updated);
  await click(btn(host,labels[1]));expect(remove).toHaveBeenCalledWith(updated);
  await click(btn(host,labels[2]));expect(io.copy).toHaveBeenCalledWith(`${excerpt}\n\n批注内容：同步后真正的新意见`);
});
it("aborted source blocks late row actions before React has had any chance to unmount the list",async()=>{
  const source=new AbortController(), record=entry();
  const {host,jump,remove,onExport}=mount([record],source.signal);
  const queued=["定位到第 2 段批注","删除这条摘录与想法","复制这条原文快照","编辑这条批注","导出摘录与想法"].map(label=>io.press.get(label)!);
  source.abort();
  expect(host.isConnected).toBe(true);expect(host.textContent).toContain(note);
  await act(async()=>queued.forEach(action=>action()));
  expect(jump).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();expect(io.copy).not.toHaveBeenCalled();expect(onExport).not.toHaveBeenCalled();
  expect(host.querySelector("textarea")).toBeNull();
});
it("unverified sync persistence is not shown as synced or writable, but real excerpt snapshot remains readable and copyable",async()=>{
  const unverifiable=entry({syncState:"unverified",scopedRecordVersion:undefined,note:"",kind:"excerpt"});
  const {host,jump,remove,edit}=mount([unverifiable],new AbortController().signal);
  expect(host.textContent).toContain("同步状态待核对");
  expect(host.textContent).not.toContain("已同步");
  expect(span(host,"摘录")?.getAttribute("data-ink")).toBe("#047857");
  const del=btn(host,"删除这条摘录与想法"),editButton=btn(host,"编辑这条摘录");
  expect(del.disabled&&editButton.disabled).toBe(true);
  // Exercise even a stale native event that bypassed disabled presentation.
  await act(async()=>{io.press.get("删除这条摘录与想法")?.();io.press.get("编辑这条摘录")?.();});
  expect(remove).not.toHaveBeenCalled();expect(edit).not.toHaveBeenCalled();expect(host.querySelector("textarea")).toBeNull();
  await click(btn(host,"定位到第 2 段摘录"));expect(jump).toHaveBeenCalledWith(unverifiable);
  await click(btn(host,"复制这条原文快照"));expect(io.copy).toHaveBeenCalledWith(excerpt);
});
it("a paused clipboard action can only start once and a later closed list cannot report false success",async()=>{
  const source=new AbortController();
  const {root,host}=mount([entry()],source.signal);
  let release!:()=>void;
  io.copy.mockImplementationOnce(()=>new Promise<void>(resolve=>{release=resolve;}));
  const captured=io.press.get("复制这条原文快照")!;
  await click(btn(host,"复制这条原文快照"));
  try {
    expect(btn(host,"复制这条原文快照").disabled).toBe(true);
    await act(async()=>captured());expect(io.copy).toHaveBeenCalledOnce();
    source.abort();
    await act(async()=>root.unmount());
    const index=roots.findIndex(item=>item.root===root);if(index>=0)roots.splice(index,1);
    host.remove();
    await act(async()=>release());
    expect(io.toast).not.toHaveBeenCalled();
    await act(async()=>captured());expect(io.copy).toHaveBeenCalledOnce();
  } finally {release();}
});

it("explicit excerpt with a nonempty thought stays green and remains writable when the computer lacks kind support",async()=>{
  const record=entry({kind:"excerpt",note:"作者想法",syncState:"pending",kindDelivery:"waiting-capability"});
  const {host,edit}=mount([record],new AbortController().signal);
  expect(span(host,"摘录")?.getAttribute("data-ink")).toBe("#047857");
  expect(span(host,"批注")).toBeUndefined();
  expect(host.textContent).toContain("等待电脑支持类型同步");expect(host.textContent).not.toContain("已同步");
  expect(btn(host,"删除这条摘录与想法").disabled).toBe(false);
  await click(btn(host,"编辑这条摘录"));
  expect(host.querySelector('[aria-label="确认历史记录类型"]')).toBeNull();
  const input=host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条摘录的想法"]');
  expect(input?.value).toBe("作者想法");
  await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存想法")!);
  expect(edit).toHaveBeenCalledWith(record,"作者想法",undefined);
});
it("unknown kind is neutral, cannot edit/delete even via a stale callback, but the actual evidence can copy and locate",async()=>{
  const record=entry({kind:undefined,kindUnverified:true,scopedRecordVersion:undefined,syncState:"unverified"});
  const {host,jump,remove,edit}=mount([record],new AbortController().signal);
  expect(span(host,"类型待核对")?.getAttribute("data-ink")).not.toBe("#b45309");
  expect(span(host,"类型待核对")?.getAttribute("data-ink")).not.toBe("#047857");
  expect(btn(host,"删除这条摘录与想法").disabled).toBe(true);expect(btn(host,"编辑这条记录").disabled).toBe(true);
  await act(async()=>{io.press.get("删除这条摘录与想法")?.();io.press.get("编辑这条记录")?.();});
  expect(edit).not.toHaveBeenCalled();expect(remove).not.toHaveBeenCalled();
  await click(btn(host,"定位到第 2 段类型待核对"));expect(jump).toHaveBeenCalledWith(record);
  await click(btn(host,"复制这条原文快照"));expect(io.copy).toHaveBeenCalledWith(`${excerpt}\n\n原附带文字：${note}`);
});
it("legacy list editing sends no kind unless author chooses, and keeps exact version/selection",async()=>{
  const record=entry({kind:undefined,note:"原始历史附记"});
  const {host,edit}=mount([record],new AbortController().signal);
  expect(span(host,"旧记录（推测批注）")).toBeDefined();
  await click(btn(host,"编辑这条历史记录"));
  await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存修改")!);
  expect(edit).toHaveBeenLastCalledWith(record,"原始历史附记",undefined);
  await click(btn(host,"编辑这条历史记录"));await click(btn(host,"确认摘录"));
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条摘录的想法"]')?.value).toBe("原始历史附记");
  await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存想法")!);
  expect(edit).toHaveBeenLastCalledWith(record,"原始历史附记","excerpt");
  expect(record.kind).toBeUndefined();
});
it("saved excerpt exposes an explicit send-to-computer action that hands the exact row to the owner",async()=>{
  const record=entry();
  const {host,send}=mount([record],new AbortController().signal);
  await click(btn(host,"发送这条摘录到电脑手机批注收件箱"));
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(record);
});
