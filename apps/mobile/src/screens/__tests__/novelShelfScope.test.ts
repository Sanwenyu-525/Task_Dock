/* @vitest-environment jsdom */
// Shelf integration: real ContinueCard runs with controlled mirror/query results.
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NovelsScreen, type NovelsScreenSnapshot } from "../NovelsScreen";
import { useDataVersion } from "../../app/useDataVersion";
import { notifySyncDataChanged } from "../../lib/sync/refreshSignal";
import type { NovelEditDraftMap } from "../../lib/novelEditDrafts";
import type { LocalNovelProgress } from "../../db/novelProgress";
import type { NovelCompanionSnapshotRow, NovelChapterMeta } from "../../db/novels";
import type { NovelShelfCompanionRead } from "../../db/novelDailyGoal";
import { getLocalDayKey } from "../../lib/novelDailyGoal";
import { consumePendingHandoffTarget, clearPendingHandoffTargets } from "../../lib/novelHandoffLaunch";

const fixtures = vi.hoisted(() => {
  const defaultSnapshot = () => ({projectId:"p1",generatedAt:10,payload:JSON.stringify({
    handoff:{computer:{chapterId:"c1",chapterTitle:"第一章",paragraphIndex:1,mode:"read",percent:50,updatedAt:10},chapters:[{id:"c1",title:"第一章"}]},
  })});
  return {
    controller: new AbortController(),
    chapters: [{ id: "c1", volumeId: null, title: "第一章", wordCount: 8, sortOrder: 1, updatedAt: 10 }],
    drafts: {} as NovelEditDraftMap,
    progress: vi.fn(async (_id: string): Promise<LocalNovelProgress | null> => null),
    dailyWords: vi.fn(async (_id: string, _now?: number): Promise<number> => 0),
    snapshot: vi.fn(async (_id: string): Promise<NovelCompanionSnapshotRow | null> => defaultSnapshot()),
    chaptersRead: vi.fn(async (_id: string): Promise<NovelChapterMeta[]> => fixtures.chapters),
    verified: true,
    wholeReadError: false,
    destination: "mirror-a",
    defaultSnapshot,
    badLegacyRead: vi.fn(),
  };
});
vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (p: Record<string, unknown>) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("on") && !["children", "style", "contentContainerStyle", "accessibilityRole", "accessibilityLabel"].includes(k)));
  const node = (tag: string) => (p: Record<string, unknown>) => React.createElement(tag, clean(p), p.children as React.ReactNode);
  const ScrollView=React.forwardRef((p:Record<string,unknown>,ref)=>{
    const element=React.useRef<HTMLDivElement>(null);
    React.useImperativeHandle(ref,()=>({scrollTo:({y}:{y:number})=>{if(element.current)element.current.scrollTop=y;}}));
    React.useEffect(()=>{
      const view=element.current;
      if(!view)return;
      const layout=()=> (p.onContentSizeChange as ((w:number,h:number)=>void)|undefined)?.(390,1600);
      view.addEventListener("native-catalog-size",layout);
      return()=>view.removeEventListener("native-catalog-size",layout);
    },[p.onContentSizeChange]);
    return React.createElement("div",{...clean(p),ref:element,"aria-label":p.accessibilityLabel,
      onScroll:(event:React.UIEvent<HTMLDivElement>)=>(p.onScroll as ((e:unknown)=>void)|undefined)?.({
        nativeEvent:{contentOffset:{y:event.currentTarget.scrollTop}}
      })},p.children as React.ReactNode);
  });
  return { View: node("div"), Text: node("span"), ScrollView,
    Pressable: (p: Record<string, unknown>) => React.createElement("button", { "aria-label": p.accessibilityLabel, onClick: p.onPress, disabled: p.disabled }, p.children as React.ReactNode),
    ActivityIndicator: () => null, StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1 },
  };
});
vi.mock("../../db/syncConnection", () => ({ connectionSignal: () => fixtures.controller.signal }));
vi.mock("../../db/autoSyncState", () => ({ readAutoSyncState: async () => ({ lastSuccessAt: 10, failures: 0 }) }));
vi.mock("../../db/novelProgress", () => ({ getNovelProgressForCurrentMirror: fixtures.progress, getLocalNovelProgress: fixtures.badLegacyRead,
  getNovelDailyWordsForCurrentMirror: fixtures.dailyWords }));
// The six original red cases used the actual legacy getNovelDailyGoalView with
// base reads controlled. Production now consumes the independent strict bundle;
// its native SQLite contract is exercised by the DB regression, while these UI
// fixtures provide explicit field outcomes and run the real card/sheet views.
vi.mock("../../db/novelDailyGoal", async () => {
  const { parseCompanionDailyGoal, mergeLocalPhoneWords } = await import("../../lib/novelDailyGoal");
  const { parseCompanionHandoff } = await import("../../lib/novelHandoff");
  return {readNovelShelfCompanionForCurrentMirror: async (id: string, now = Date.now()): Promise<NovelShelfCompanionRead> => {
    if (fixtures.wholeReadError) throw new Error("严格快照读取失败");
    if (!fixtures.verified) return {status:"unverified"};
    const [local, snapshot, words] = await Promise.allSettled([
      fixtures.progress(id), fixtures.snapshot(id), fixtures.dailyWords(id, now),
    ]);
    const failed = {status:"failed" as const,message:"读取失败"};
    const localProgress = local.status === "fulfilled" ? {status:"ready" as const,value:local.value} : failed;
    if (snapshot.status === "rejected") return {status:"ready",source:"mirror",destination:fixtures.destination,localProgress,handoff:failed,goal:failed};
    const data = snapshot.value;
    let payload: unknown = null;
    try { payload = data ? JSON.parse(data.payload) : null; }
    catch { return {status:"ready",source:"mirror",destination:fixtures.destination,localProgress,handoff:failed,goal:failed}; }
    const handoff = {status:"ready" as const,value:{handoff:parseCompanionHandoff(payload),generatedAt:data?.generatedAt ?? null}};
    const parsed = parseCompanionDailyGoal(payload, now);
    const goal = words.status === "fulfilled" ? {status:"ready" as const,value:parsed || words.value > 0 ? {
      ...mergeLocalPhoneWords(parsed,words.value,now),localPhoneWords:words.value,snapshotGeneratedAt:data?.generatedAt ?? null,
    } : null} : failed;
    return {status:"ready",source:"mirror",destination:fixtures.destination,localProgress,handoff,goal};
  }};
});
vi.mock("../../db/novels", () => ({
  listNovelProjects: async () => [{ id: "p1", name: "测试小说", status: "active", note: "", chapterCount: 1, volumeCount: 0, wordCount: 8, updatedAt: 10 }],
  getNovelReadingPosition: async () => null,
  listNovelChapters: fixtures.chaptersRead,
  getNovelCompanionSnapshot: fixtures.snapshot,
  getNovel: async (id: string) => ({ id, name: "测试小说", status: "active", note: "", chapterCount: fixtures.chapters.length, volumeCount: 0, wordCount: 8, updatedAt: 10 }),
  listNovelVolumes: async () => [], getNovelEditDrafts: async () => fixtures.drafts,
}));
vi.mock("../../lib/novelOffline", () => ({ readNovelNetworkState: () => ({ type: "wifi" }), isNovelShelfOffline: () => false }));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ top: 0, bottom: 0 }) }));
vi.mock("../../theme/ThemeProvider", () => ({ useTheme: () => ({ scheme: "light", tokens: new Proxy({}, { get: () => "#000" }) }) }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../components/BackButton", () => ({ BackButton: () => null }));
// Run actual shared NovelChapterList; only RN host primitives are mocked.
vi.mock("../../notifications/actions", () => ({ subscribeReminderActions: () => () => undefined }));
vi.mock("../../components/Chip", () => ({ Chip: () => null }));
// The recovery sheet now uses the shared RN Animated segmented control.
// This shelf-only host fixture does not exercise animation, but retains labels and clicks.
vi.mock("../../components/SegmentedControl",async()=>{
  const React=await import("react");
  return {SegmentedControl:(p:{options:{value:string;label:string}[];value:string;onChange:(value:string)=>void})=>
    React.createElement("div",{role:"radiogroup"},p.options.map(item=>React.createElement("button",{key:item.value,"aria-pressed":p.value===item.value,onClick:()=>p.onChange(item.value)},item.label)))};
});
vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return { BottomSheet: (p: Record<string, unknown>) => p.visible ? React.createElement("div", { role: "dialog" }, p.children as React.ReactNode) : null };
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounts: { host: HTMLDivElement; root: ReturnType<typeof createRoot> }[] = [];
afterEach(() => {
  for (const { host, root } of mounts.splice(0)) { act(() => root.unmount()); host.remove(); }
  fixtures.controller.abort(); fixtures.controller = new AbortController();
  fixtures.chapters = [{ id: "c1", volumeId: null, title: "第一章", wordCount: 8, sortOrder: 1, updatedAt: 10 }];
  fixtures.drafts = {};
  fixtures.progress.mockReset(); fixtures.progress.mockResolvedValue(null); fixtures.badLegacyRead.mockClear();
  fixtures.dailyWords.mockReset(); fixtures.dailyWords.mockResolvedValue(0);
  fixtures.snapshot.mockReset(); fixtures.snapshot.mockImplementation(async () => fixtures.defaultSnapshot());
  fixtures.chaptersRead.mockReset(); fixtures.chaptersRead.mockImplementation(async () => fixtures.chapters);
  fixtures.verified = true; fixtures.wholeReadError = false; fixtures.destination = "mirror-a";
  clearPendingHandoffTargets();
});
async function flush() { await act(async () => { await Promise.resolve(); await new Promise(r => setTimeout(r, 0)); }); }
async function mountShelf() {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host); mounts.push({ host, root });
  const nav = { back: vi.fn(), push: vi.fn() };
  const render = (version = 0) => act(() => root.render(React.createElement(NovelsScreen, { nav: nav as never, version })));
  render(); await flush(); await flush();
  return { host, render, nav };
}

describe("目录真实滚动恢复",()=>{
  async function mountCatalog(props:Partial<React.ComponentProps<typeof NovelsScreen>>={}){
    const host=document.createElement("div");document.body.appendChild(host);
    const root=createRoot(host);mounts.push({host,root});
    const nav={back:vi.fn(),push:vi.fn()};
    act(()=>root.render(React.createElement(NovelsScreen,{nav:nav as never,...props})));
    await flush();await flush();
    return {host,root,nav};
  }
  async function leave(view:Awaited<ReturnType<typeof mountCatalog>>){
    await act(async()=>view.root.unmount());
    const entry=mounts.findIndex(item=>item.root===view.root);if(entry>=0)mounts.splice(entry,1);
    view.host.remove();
  }
  it("长目录滚到第20章后打开正文并返回，恢复同一目录真实像素位置",async()=>{
    fixtures.chapters=Array.from({length:40},(_,i)=>({id:"c"+(i+1),volumeId:null,title:"章节 "+(i+1),wordCount:8,sortOrder:i,updatedAt:10}));
    let saved:NovelsScreenSnapshot|null=null;
    const first=await mountCatalog({initialProjectId:"p1",onPersistState:value=>{saved=value;}});
    const list=first.host.querySelector<HTMLDivElement>('div[aria-label="章节目录"]')!;
    expect(list).toBeTruthy();
    await act(async()=>{list.scrollTop=720;list.dispatchEvent(new Event("scroll"));});
    const chapter=first.host.querySelector<HTMLButtonElement>('button[aria-label^="第20章"],button[aria-label^="第 20 章"]')!;
    expect(chapter).toBeTruthy();
    await act(async()=>chapter.click());
    expect(first.nav.push).toHaveBeenCalledWith("novel_reader",undefined,undefined,undefined,{projectId:"p1",chapterId:"c20"});
    await leave(first);
    expect(saved).toMatchObject({selectedId:"p1",tocScrollY:720,sourceSignal:fixtures.controller.signal});
    const reopened=await mountCatalog({initialProjectId:"p1",restoredState:saved});
    const restored=reopened.host.querySelector<HTMLDivElement>('div[aria-label="章节目录"]')!;
    expect(restored).toBeTruthy();
    await act(async()=>restored.dispatchEvent(new Event("native-catalog-size")));
    expect(restored.scrollTop).toBe(720);
  });
  it("另一配对的同ID作品不会使用旧目录视图或旧滚动",async()=>{
    const old=fixtures.controller.signal;
    fixtures.controller.abort();fixtures.controller=new AbortController();
    const view=await mountCatalog({initialProjectId:"p1",restoredState:{selectedId:"p1",filter:"archived",tocScrollY:720,sourceSignal:old}});
    expect(view.host.querySelector('div[aria-label="章节目录"]')).toBeNull();
    expect(view.host.querySelector('div[aria-label="小说书架"]')).not.toBeNull();
    expect(view.host.querySelector<HTMLButtonElement>('button[aria-label^="打开《测试小说》目录"]')).not.toBeNull();
  });
  it("章节读取失败不能冒充作品已删除，显式重试成功可重新打开真实目录",async()=>{
    fixtures.chaptersRead.mockRejectedValueOnce(new Error("fixture directory unavailable"));
    const view=await mountCatalog({initialProjectId:"p1"});
    expect(view.host.textContent).toContain("暂时无法读取章节目录");
    expect(view.host.textContent).not.toContain("这本小说已不在书架上");
    const retry=view.host.querySelector<HTMLButtonElement>('button[aria-label="重新读取章节目录"]')!;
    expect(retry).toBeTruthy();
    await act(async()=>retry.click());await flush();await flush();
    expect(view.host.querySelector('div[aria-label="章节目录"]')).not.toBeNull();
    expect(view.host.querySelector('button[aria-label*="第一章"]')).not.toBeNull();
    expect(view.host.textContent).not.toContain("fixture directory unavailable");
  });
});

it("mounted real chapter rows refresh from the engine data signal without entering Reader; local draft remains authoritative", async () => {
  fixtures.chapters=[{id:"c1",volumeId:null,title:"第一章",wordCount:0,sortOrder:1,updatedAt:10},
    {id:"c2",volumeId:null,title:"第二章",wordCount:0,sortOrder:2,updatedAt:10}];
  fixtures.drafts={p1:{c2:{title:"本机草稿",content:"留住本地稿",savedAt:20,baseUpdatedAt:10}}};
  const host=document.createElement("div");document.body.appendChild(host);
  const root=createRoot(host);mounts.push({host,root});
  const nav={back:vi.fn(),push:vi.fn()};
  function MountedCatalog(){const [version]=useDataVersion();return React.createElement(NovelsScreen,{nav:nav as never,version,initialProjectId:"p1"});}
  act(()=>root.render(React.createElement(MountedCatalog)));await flush();await flush();
  const first=()=>host.querySelector<HTMLButtonElement>('button[aria-label^="第 1 章 第一章"]');
  const draft=()=>host.querySelector<HTMLButtonElement>('button[aria-label^="第 2 章 本机草稿"]');
  expect(first()?.textContent).toContain("0 字");expect(draft()?.textContent).toContain("5 字");
  const oldRow=first();
  fixtures.chapters=[{...fixtures.chapters[0],wordCount:7,updatedAt:30},{...fixtures.chapters[1],wordCount:99,updatedAt:30}];
  const result={at:30,pulled:2,applied:2,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:true};
  act(()=>notifySyncDataChanged(result));await flush();await flush();
  expect(first()).toBe(oldRow);expect(first()?.textContent).toContain("7 字");
  expect(draft()?.textContent).toContain("5 字");expect(draft()?.textContent).not.toContain("99 字");expect(nav.push).not.toHaveBeenCalled();
  const reads=fixtures.chaptersRead.mock.calls.length;
  act(()=>notifySyncDataChanged({...result,pulled:0,applied:0}));await flush();
  expect(fixtures.chaptersRead.mock.calls.length).toBe(reads);
});

describe("小说书架镜像范围", () => {
  it("只读取当前镜像接力进度，授权切换后迟到旧响应不能显示在新书架", async () => {
    let finish!: (v: LocalNovelProgress) => void;
    fixtures.progress.mockImplementationOnce(async () => new Promise(resolve => { finish = resolve; }));
    const { host, render } = await mountShelf();
    expect(fixtures.progress).toHaveBeenCalledWith("p1");
    expect(fixtures.badLegacyRead).not.toHaveBeenCalled();
    await act(async () => {
      fixtures.controller.abort(); fixtures.controller = new AbortController();
      finish({ chapterId: "c1", chapterTitle: "旧电脑私有稿", paragraphIndex: 2, mode: "edit", percent: 0, updatedAt: 20 });
      await flush();
    });
    expect(host.querySelector('[aria-label="从电脑继续"]')).toBeNull();
    render(1); await flush(); await flush();
    const entry = host.querySelector<HTMLButtonElement>('[aria-label="从电脑继续"]');
    expect(entry).not.toBeNull();
    act(() => entry!.click());
    expect(host.textContent).not.toContain("本机也有更新的位置");
    expect(host.textContent).not.toContain("旧电脑私有稿");
  });

  it("真实章节查询为空时，不让旧快照中的已删章节继续跳转", async () => {
    fixtures.chapters = [];
    const { host } = await mountShelf();
    expect(host.textContent).toContain("电脑上次所在章节已不存在");
    expect(host.querySelector('[aria-label="从电脑继续"]')).toBeNull();
    const open = host.querySelector<HTMLButtonElement>('button[aria-label^="打开《测试小说》目录"]');
    expect(open).not.toBeNull();
    act(() => open!.click()); await flush(); await flush();
    expect(host.textContent).toContain("这本小说还没有章节");
    expect(host.querySelector('button[aria-label^="继续阅读"]')).toBeNull();
  });
});

const local = {chapterId:"c1",chapterTitle:"第一章",paragraphIndex:4,mode:"edit" as const,percent:0,updatedAt:20};
function btn(host:HTMLElement,label:string){return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);}
async function clickButton(el:HTMLButtonElement|null){expect(el).not.toBeNull();act(()=>el!.click());await flush();await flush();}
function goalRow(host:HTMLElement){return host.querySelector<HTMLButtonElement>('button[aria-label^="今日写作进度"]');}
function dailySnapshot(computer=680, phone=230){return {projectId:"p1",generatedAt:10,payload:JSON.stringify({
  handoff:{computer:{chapterId:"c1",chapterTitle:"第一章",paragraphIndex:1,mode:"read",percent:50,updatedAt:10},chapters:[{id:"c1",title:"第一章"}]},
  dailyGoal:{date:getLocalDayKey(),target:1000,todayWords:{computer,phone}},
})};}

describe("R12 书架读失败不丢确认与不伪造0",()=>{
  it("已确认手机位置读取失败后从电脑继续不得绕过原二选一，重新读取成功才恢复",async()=>{
    fixtures.progress.mockResolvedValue(local);
    const {host,render,nav}=await mountShelf();
    await clickButton(btn(host,"从电脑继续"));
    expect(host.textContent).toContain("本机也有更新的位置");
    expect(nav.push).not.toHaveBeenCalled();
    await clickButton(btn(host,"取消选择"));
    fixtures.progress.mockRejectedValueOnce(new Error("本机位置读取失败"));
    render(1);await flush();await flush();
    // Prior confirmed handoff card still visible but cannot direct navigation.
    const computer=btn(host,"从电脑继续");expect(computer).not.toBeNull();
    await clickButton(computer); // old real implementation directly pushes computer position
    expect(nav.push).not.toHaveBeenCalled();
    expect(computer!.disabled).toBe(true);
    expect(host.textContent).toMatch(/本机接力位置读取失败/);
    await clickButton(btn(host,"重新读取写作进度与接力"));
    expect(btn(host,"从电脑继续")?.disabled).toBe(false);
    await clickButton(btn(host,"从电脑继续"));
    expect(host.textContent).toContain("本机也有更新的位置");
    await clickButton(btn(host,"留在手机位置继续"));
    expect(nav.push).toHaveBeenLastCalledWith("novel_editor",undefined,undefined,undefined,{projectId:"p1",chapterId:"c1"});
    expect(consumePendingHandoffTarget("p1","c1",fixtures.controller.signal,"edit")).toMatchObject({source:"local",paragraphIndex:4,mode:"edit"});
  });
  it("首次位置读取失败不是没有手机位置，真成功null恢复普通电脑跳转",async()=>{
    fixtures.progress.mockRejectedValueOnce(new Error("busy"));
    const {host,nav}=await mountShelf();
    await clickButton(btn(host,"从电脑继续"));
    expect(nav.push).not.toHaveBeenCalled();
    expect(host.textContent).toMatch(/本机接力位置读取失败/);
    fixtures.progress.mockResolvedValue(null);
    await clickButton(btn(host,"重新读取写作进度与接力"));
    expect(host.textContent).not.toMatch(/本机接力位置读取失败/);
    await clickButton(btn(host,"从电脑继续"));
    expect(nav.push).toHaveBeenLastCalledWith("novel_reader",undefined,undefined,undefined,{projectId:"p1",chapterId:"c1"});
    expect(consumePendingHandoffTarget("p1","c1",fixtures.controller.signal,"read")).toMatchObject({source:"computer",paragraphIndex:1});
  });
  it("真实日字数helper：320查询失败不能倒退为快照230的未达标，真实0成功可以显示更新值",async()=>{
    fixtures.snapshot.mockResolvedValue(dailySnapshot());
    fixtures.dailyWords.mockResolvedValue(320);
    const {host,render}=await mountShelf();
    expect(goalRow(host)?.textContent).toContain("今日已达标");
    fixtures.dailyWords.mockRejectedValueOnce(new Error("字数读取失败"));
    render(1);await flush();await flush();
    expect(goalRow(host)?.textContent).toContain("今日已达标"); // old actual returns false910
    expect(host.textContent).toMatch(/今日.*统计读取失败.*上次确认/);
    expect(btn(host,"从电脑继续")?.disabled).toBe(false); // unrelated failed daily field cannot block verified handoff
    await clickButton(goalRow(host));
    const dialog=host.querySelector('[role="dialog"]');expect(dialog?.textContent).toContain("320");
    expect(dialog?.textContent).toContain("680");
    // Existing screen refresh closes goalSheet. If actual new UI keeps it, close through existingonClose button or re-open after retry.
    fixtures.dailyWords.mockResolvedValue(0);
    // user can use top/sheet retry (retain actual existing BottomSheet close fixture if needed).
    render(2);await flush();await flush();
    expect(goalRow(host)?.textContent).toContain("未达标");
    expect(host.textContent).not.toMatch(/今日.*统计读取失败/);
    fixtures.snapshot.mockResolvedValue(null);
    render(3);await flush();await flush();
    expect(goalRow(host)).toBeNull();expect(host.textContent).not.toMatch(/今日.*统计读取失败/);
  });
  it("跨镜像后失败不能展示旧确认位置或达标统计",async()=>{
    fixtures.progress.mockResolvedValue(local);fixtures.snapshot.mockResolvedValue(dailySnapshot());fixtures.dailyWords.mockResolvedValue(320);
    const {host,render,nav}=await mountShelf();
    expect(goalRow(host)?.textContent).toContain("今日已达标");
    await act(async()=>{fixtures.controller.abort();fixtures.controller=new AbortController();fixtures.destination="mirror-b";await flush();});
    fixtures.progress.mockRejectedValueOnce(new Error("新scope读取失败"));fixtures.dailyWords.mockRejectedValueOnce(new Error("新scope字数读取失败"));
    render(1);await flush();await flush();
    expect(goalRow(host)).toBeNull(); // no old known daily on new mirror
    expect(host.textContent).not.toContain("今日已达标");
    expect(host.textContent).toMatch(/统计读取失败/);
    await clickButton(btn(host,"从电脑继续"));expect(nav.push).not.toHaveBeenCalled();
  });
  it("换日后读取失败不能把昨日达标和手机字数当今日",async()=>{
    const clock=vi.spyOn(Date,"now").mockReturnValue(new Date(2026,11,25,23,58).getTime());
    try {
      fixtures.snapshot.mockResolvedValue(dailySnapshot());fixtures.dailyWords.mockResolvedValue(320);
      const {host,render}=await mountShelf();expect(goalRow(host)?.textContent).toContain("今日已达标");
      clock.mockReturnValue(new Date(2026,11,26,0,3).getTime());fixtures.dailyWords.mockRejectedValueOnce(new Error("今日读取失败"));
      render(1);await flush();await flush();
      expect(goalRow(host)).toBeNull();expect(host.textContent).toMatch(/统计读取失败/);
      fixtures.dailyWords.mockResolvedValue(0);render(2);await flush();await flush();
      expect(goalRow(host)?.textContent).toContain("未达标");expect(host.textContent).not.toMatch(/统计读取失败/);
    }finally{clock.mockRestore();}
  });
  it("严格读取的未核验状态保留同信号旧确认但不能直跳；实际恢复核验才重新选择", async () => {
    fixtures.progress.mockResolvedValue(local);
    fixtures.snapshot.mockResolvedValue(dailySnapshot()); fixtures.dailyWords.mockResolvedValue(320);
    const {host,render,nav}=await mountShelf();
    fixtures.verified=false; render(1); await flush(); await flush();
    expect(goalRow(host)?.textContent).toContain("今日已达标");
    expect(host.textContent).toMatch(/今日.*统计尚未核验.*上次确认/);
    expect(btn(host,"从电脑继续")?.disabled).toBe(true);
    await clickButton(btn(host,"从电脑继续")); expect(nav.push).not.toHaveBeenCalled();
    fixtures.verified=true; await clickButton(btn(host,"重新读取写作进度与接力"));
    expect(host.textContent).not.toContain("尚未核验");
    await clickButton(btn(host,"从电脑继续")); expect(host.textContent).toContain("本机也有更新的位置");
  });
  it("整次严格快照IO失败亦保同scope已确认日目标和位置，恢复前禁接力", async () => {
    fixtures.progress.mockResolvedValue(local);
    fixtures.snapshot.mockResolvedValue(dailySnapshot()); fixtures.dailyWords.mockResolvedValue(320);
    const {host,render,nav}=await mountShelf();
    fixtures.wholeReadError=true; render(1); await flush(); await flush();
    expect(goalRow(host)?.textContent).toContain("今日已达标");
    expect(host.textContent).toMatch(/电脑接力快照读取失败/);
    expect(btn(host,"从电脑继续")?.disabled).toBe(true);
    await clickButton(btn(host,"从电脑继续")); expect(nav.push).not.toHaveBeenCalled();
    fixtures.wholeReadError=false; await clickButton(btn(host,"重新读取写作进度与接力"));
    expect(btn(host,"从电脑继续")?.disabled).toBe(false);
  });
  it("章节目录读取失败仅未核验，不把已确认章判为删除；真实成功空列表才报章不存在", async () => {
    const {host,render,nav}=await mountShelf();
    fixtures.chaptersRead.mockRejectedValueOnce(new Error("章节目录读取失败"));
    render(1); await flush(); await flush();
    expect(host.textContent).toContain("章节目录读取失败");
    expect(host.textContent).not.toContain("电脑上次所在章节已不存在");
    expect(btn(host,"从电脑继续")?.disabled).toBe(true);
    await clickButton(btn(host,"从电脑继续")); expect(nav.push).not.toHaveBeenCalled();
    fixtures.chapters=[]; await clickButton(btn(host,"重新读取写作进度与接力"));
    expect(host.textContent).toContain("电脑上次所在章节已不存在");
    expect(btn(host,"从电脑继续")).toBeNull();
  });
  it("在重新核验的真实等待窗口禁用旧选择，同位置成功后恢复", async () => {
    fixtures.progress.mockResolvedValue(local);
    const {host,render,nav}=await mountShelf();
    await clickButton(btn(host,"从电脑继续")); expect(btn(host,"从电脑位置继续")).not.toBeNull();
    let finish!: (value:LocalNovelProgress)=>void;
    fixtures.progress.mockImplementationOnce(async()=>new Promise(resolve=>{finish=resolve;}));
    render(1); await flush(); await flush();
    try {
      expect(btn(host,"从电脑继续")?.disabled).toBe(true);
      expect(btn(host,"从电脑位置继续")?.disabled).toBe(true);
      await clickButton(btn(host,"从电脑位置继续")); expect(nav.push).not.toHaveBeenCalled();
    } finally { await act(async()=>{finish(local);await flush();}); }
    expect(btn(host,"从电脑位置继续")?.disabled).toBe(false);
    await clickButton(btn(host,"留在手机位置继续"));
    expect(nav.push).toHaveBeenLastCalledWith("novel_editor",undefined,undefined,undefined,{projectId:"p1",chapterId:"c1"});
  });
  it("打开二选一后本机读取失败，旧选择入口不再触发实际电脑跳转",async()=>{
    fixtures.progress.mockResolvedValue(local);const {host,render,nav}=await mountShelf();
    await clickButton(btn(host,"从电脑继续"));expect(btn(host,"从电脑位置继续")).not.toBeNull();
    fixtures.progress.mockRejectedValueOnce(new Error("busy"));render(1);await flush();await flush();
    const stale=btn(host,"从电脑位置继续");if(stale)await clickButton(stale);
    expect(nav.push).not.toHaveBeenCalled();expect(btn(host,"从电脑继续")?.disabled).toBe(true);
  });
});
