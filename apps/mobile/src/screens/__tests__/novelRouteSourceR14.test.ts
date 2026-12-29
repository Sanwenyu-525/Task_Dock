/* @vitest-environment jsdom */
// R14 真实 App 路由快照来源保护：A 阅读页被系统配对深链覆盖 → 真实 B 同 ID 重配 →
// 真实 back 恢复旧 uid 时不得复活 A 的章/像素/查找态；同源搜索返回仍恢复原状态。
// Actual App Shell owns the stack/uid/restoration; actual Shelf/Reader/Search and
// production SQLite run. Only unrelated native startup modules, unrelated screens
// and the remote pairing handshake boundary are replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import App from "../../../App";
import { NovelSearchScreen, type NovelSearchSnapshot } from "../NovelSearchScreen";
import { closeDatabase, openDatabase } from "../../db/database";
import { applyPullChanges } from "../../db/sync";
import { connectionSignal, saveConnection, loadConnection } from "../../db/syncConnection";
import { captureNovelReadingSession, captureNovelReadingEvent, getNovelReadingPosition, setNovelReadingPosition } from "../../db/novels";
import * as realNovelSearchDb from "../../db/novels";
import { consumePendingPairing, clearPendingPairing } from "../../lib/sync/pendingPairing";
import type { Change } from "../../lib/sync/protocol";
import type { Nav } from "../../lib/nav";

const fixture = vi.hoisted(() => ({
  showToast: vi.fn(), noop: () => undefined,
  linkListener: null as ((event:{url:string})=>void)|null,
  backListener: null as (()=>boolean)|null,
  confirmPairing: null as (()=>Promise<void>)|null, pairingDone: false,
}));
vi.mock("../../db/novelProgress", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../db/novelProgress")>(),
  reportNovelProgress: vi.fn(async () => ({ local: "saved", delivery: "local-only" } as const)),
}));
vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "disabled") next.disabled = value;
      else if (key.startsWith("on") || key === "style" || key === "children") continue;
      else if (key === "accessibilityState") next["aria-selected"] = (value as { selected?: boolean }).selected;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement(
      "button",
      { ...clean(props), onClick: props.onPress as (() => void) | undefined },
      props.children as React.ReactNode,
    );
  const TextInput = (props: Record<string, unknown>) => {
    const onChangeText = props.onChangeText as ((value: string) => void) | undefined;
    return React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      readOnly: props.editable === false,
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChangeText?.(event.target.value),
    });
  };
  const ScrollView = React.forwardRef((props: Record<string, unknown>, ref) => {
    const view = React.useRef<HTMLDivElement>(null);
    React.useImperativeHandle(ref, () => ({
      scrollTo: ({ y }: { y: number }) => { if (view.current) view.current.scrollTop = y; },
      scrollToEnd: () => undefined,
    }));
    React.useEffect(() => {
      const element = view.current;
      if (!element) return;
      const reportLayout = () => {
        (props.onLayout as ((event: { nativeEvent: { layout: { height: number } } }) => void) | undefined)?.({
          nativeEvent: { layout: { height: element.clientHeight } },
        });
        (props.onContentSizeChange as ((width: number, height: number) => void) | undefined)?.(390, element.scrollHeight);
      };
      element.addEventListener("native-test-layout", reportLayout);
      return () => element.removeEventListener("native-test-layout", reportLayout);
    }, [props.onLayout, props.onContentSizeChange]);
    const scroll = props.onScroll as ((event: { nativeEvent: { contentOffset: { y: number }; contentSize: { height: number }; layoutMeasurement: { height: number } } }) => void) | undefined;
    return React.createElement("div", {
      ...clean(props), ref: view,
      onScroll: (event: React.UIEvent<HTMLDivElement>) => scroll?.({ nativeEvent: {
        contentOffset: { y: event.currentTarget.scrollTop },
        contentSize: { height: event.currentTarget.scrollHeight },
        layoutMeasurement: { height: event.currentTarget.clientHeight },
      } }),
    }, props.children as React.ReactNode);
  });
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    TextInput,
    ScrollView,
    ActivityIndicator: () => null,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
    useColorScheme: () => "light",
    Animated: { Value: class { setValue() {} interpolate() { return 0; } }, View: host("div"), Text: host("span"), createAnimatedComponent: (component: unknown) => component, timing: () => ({ start() {}, stop() {} }) },
    AppState: { currentState: "active", addEventListener: () => ({ remove() {} }) },
    BackHandler: { addEventListener: (_type: string, listener: () => boolean) => {
      fixture.backListener = listener; return { remove() { if (fixture.backListener === listener) fixture.backListener = null; } };
    } },
    Linking: { getInitialURL: async () => null, addEventListener: (_type: string, listener: (event: {url: string}) => void) => {
      fixture.linkListener = listener; return { remove() { if (fixture.linkListener === listener) fixture.linkListener = null; } };
    } },
  };
});

vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string },
            props.children as React.ReactNode,
          )
        : null,
  };
});
vi.mock("../../components/PressableScale", async () => {
  const React = await import("react");
  return {
    PressableScale: (props: Record<string, unknown>) =>
      React.createElement(
        "button",
        { "aria-label": props.accessibilityLabel as string, onClick: props.onPress as () => void },
        props.children as React.ReactNode,
      ),
  };
});
vi.mock("../../components/BackButton", async () => {
  const React = await import("react");
  return {
    BackButton: (props: { onPress: () => void; label: string }) =>
      React.createElement("button", { "aria-label": props.label, onClick: props.onPress }),
  };
});
vi.mock("../../components/NovelReaderSettingsSheet", () => ({ NovelReaderSettingsSheet: () => null }));
vi.mock("../../components/NovelSettingSheet", () => ({ NovelSettingSheet: () => null }));
vi.mock("../../components/NovelReviewSheet", () => ({ NovelReviewSheet: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({
  ToastProvider: ({children}: {children: React.ReactNode}) => children,
  ToastScope: ({children}: {children: React.ReactNode}) => children,
  useToast: () => ({showToast: fixture.showToast, setActiveScope: fixture.noop, syncActiveScope: fixture.noop}),
}));
vi.mock("../../theme/ThemeProvider", () => ({
  ThemeProvider: ({children}: {children: React.ReactNode}) => children,
  useTheme: () => ({ scheme: "light", tokens: new Proxy({}, { get: () => "#000" }) }),
}));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0, top: 0 }), refreshWindowInsets: async () => undefined }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;



vi.mock("expo-splash-screen", () => ({setOptions:()=>undefined,preventAutoHideAsync:async()=>undefined,hide:()=>undefined}));
vi.mock("expo-status-bar", () => ({StatusBar:()=>null}));
vi.mock("../../components/LaunchOverlay", () => ({LaunchOverlay:()=>null}));
vi.mock("../../components/ToastHost", () => ({ToastHost:()=>null}));
vi.mock("../../components/TabBar", () => ({TabBar:()=>null}));
vi.mock("../../components/AppBar", () => ({APP_BAR_HEIGHT:48}));
vi.mock("../../components/PlaceholderPage", () => ({PlaceholderPage:()=>null}));
// Keep render errors visible: do not suppress them by swallowing an exception.
vi.mock("../../components/ErrorBoundary", () => ({ErrorBoundary:({children}:{children:React.ReactNode})=>children}));
vi.mock("../../feedback/ToastLayoutProvider", () => ({ToastLayoutProvider:({children}:{children:React.ReactNode})=>children}));
vi.mock("../../theme/MotionProvider", () => ({MotionProvider:({children}:{children:React.ReactNode})=>children,
  useReduceMotion:()=>true, duration:{fast:0}, easeOut:fixture.noop}));
vi.mock("../../../modules/launch-intent", () => ({default:null}));
vi.mock("../../db/captures", () => ({listCaptures:async()=>[]}));
vi.mock("../../db/attachments", () => ({markAttachmentsMissingFiles:async()=>undefined,resetInterruptedUploads:async()=>undefined}));
vi.mock("../../db/fileTransfers", () => ({recoverInterruptedFileTransfers:async()=>undefined}));
vi.mock("../../features/capture/service", () => ({initializeCaptureStore:async()=>undefined}));
vi.mock("../../lib/entryLayoutStore", () => ({ensureEntryLayoutLoaded:async()=>undefined}));
vi.mock("../../lib/pendingShare", () => ({offerShare:()=>false,pullInitialShare:()=>null,subscribeNativeShareEvents:()=>fixture.noop}));
vi.mock("../../lib/sync/autoSync", () => ({requestAutoSync:fixture.noop,setAutoSyncForeground:fixture.noop,setNovelFreshnessActive:fixture.noop,subscribeSyncCompleted:()=>fixture.noop}));
vi.mock("../../lib/sync/attachmentTransfer", () => ({transferAfterSync:async()=>undefined}));
vi.mock("../../lib/sync/fileTransferTasks", () => ({fileTransferTasks:{setForeground:fixture.noop}}));
vi.mock("../../lib/widgetSnapshot", () => ({notifyWidgetDataChanged:fixture.noop}));
vi.mock("../../notifications/reminderEngine", () => ({rebuildAllReminders:async()=>undefined,rescheduleAllReminders:async()=>undefined}));
vi.mock("../../notifications/reminders", () => ({ensureReminderCategory:async()=>undefined,installNotificationHandler:fixture.noop}));
vi.mock("../../notifications/actions", () => ({subscribeReminderActions:()=>fixture.noop}));
vi.mock("../../lib/safeLog", () => ({safeLog:{info:fixture.noop,warn:fixture.noop,error:fixture.noop,flush:async()=>undefined}}));
vi.mock("../../features/capture/CaptureCameraScreen", () => ({ CaptureCameraScreen: () => null }));
vi.mock("../../features/capture/CaptureHomeScreen", () => ({ CaptureHomeScreen: () => null }));
vi.mock("../../features/capture/CaptureImportScreen", () => ({ CaptureImportScreen: () => null }));
vi.mock("../../features/capture/CaptureReviewScreen", () => ({ CaptureReviewScreen: () => null }));
vi.mock("../../features/capture/CaptureScanScreen", () => ({ CaptureScanScreen: () => null }));
vi.mock("../../features/capture/CaptureStashScreen", () => ({ CaptureStashScreen: () => null }));
vi.mock("../../features/tools/image/ColorPickerScreen", () => ({ ColorPickerScreen: () => null }));
vi.mock("../../features/tools/docs/DocsScreen", () => ({ DocsScreen: () => null }));
vi.mock("../../features/tools/github/GithubScreen", () => ({ GithubScreen: () => null }));
vi.mock("../../features/tools/image/ImageCompressScreen", () => ({ ImageCompressScreen: () => null }));
vi.mock("../../features/tools/json/JsonScreen", () => ({ JsonScreen: () => null }));
vi.mock("../../features/tools/resources/ResourcesScreen", () => ({ ResourcesScreen: () => null }));
vi.mock("../../features/tools/snippets/SnippetsScreen", () => ({ SnippetsScreen: () => null }));
vi.mock("../../features/tools/text/TextCodecScreen", () => ({ TextCodecScreen: () => null }));
vi.mock("../../features/tools/text/TextToolsScreen", () => ({ TextToolsScreen: () => null }));
vi.mock("../../features/tools/timestamp/TimestampScreen", () => ({ TimestampScreen: () => null }));
vi.mock("../../screens/CaptureScreen", () => ({ CaptureScreen: () => null }));
vi.mock("../../screens/CastScreen", () => ({ CastScreen: () => null }));
vi.mock("../../screens/ConflictScreen", () => ({ ConflictScreen: () => null }));
vi.mock("../../screens/DeviceScreen", () => ({ DeviceScreen: () => null }));
vi.mock("../../screens/DiagnosticScreen", () => ({ DiagnosticScreen: () => null }));
vi.mock("../../screens/DeferredSyncScreen", () => ({ DeferredSyncScreen: () => null }));
vi.mock("../../screens/EntryManagerScreen", () => ({ EntryManagerScreen: () => null }));
vi.mock("../../screens/FilesScreen", () => ({ FilesScreen: () => null }));
vi.mock("../../screens/HubPairingScreen", () => ({ HubPairingScreen: () => null }));
vi.mock("../../screens/InboxScreen", () => ({ InboxScreen: () => null }));
vi.mock("../../screens/LifeScreen", () => ({ LifeScreen: () => null }));
vi.mock("../../screens/NoteEditorScreen", () => ({ NoteEditorScreen: () => null }));
vi.mock("../../screens/NotesScreen", () => ({ NotesScreen: () => null }));
vi.mock("../../screens/NovelEditorScreen", () => ({ NovelEditorScreen: () => null }));
vi.mock("../../screens/NotificationsScreen", () => ({ NotificationsScreen: () => null }));
vi.mock("../../screens/ProfileScreen", () => ({ ProfileScreen: () => null }));
vi.mock("../../screens/RemoteActionsScreen", () => ({ RemoteActionsScreen: () => null }));
vi.mock("../../screens/IconGalleryScreen", () => ({ IconGalleryScreen: () => null }));
vi.mock("../../screens/SettingsScreen", () => ({ SettingsScreen: () => null }));
vi.mock("../../screens/SyncScreen", () => ({ SyncScreen: () => null }));
vi.mock("../../screens/TaskDetailScreen", () => ({ TaskDetailScreen: () => null }));
vi.mock("../../screens/TasksScreen", () => ({ TasksScreen: () => null }));
vi.mock("../../screens/ToolsScreen", () => ({ ToolsScreen: () => null }));
vi.mock("../../screens/WidgetScreen", () => ({ WidgetScreen: () => null }));
vi.mock("../../screens/WorkspaceScreen", () => ({ WorkspaceScreen: () => null }));

// This adapter only provides the initial App navigation entry; it uses App's
// real nav.push. Subsequent navigation comes from actual Shelf/Reader/Search UI.
vi.mock("../../screens/HomeScreen", () => ({HomeScreen:({nav}:{nav:Nav})=>React.createElement("button",{
  "aria-label":"进入小说空间测试入口",onClick:()=>nav.push("novels")},"进入小说空间测试入口")}));
// Pairing QR is parsed by real App/pendingPairing. The synthetic button replaces
// only the unavailable TLS peer; the test confirms real saveConnection + pull.
vi.mock("../../screens/PairingScreen", () => ({PairingScreen:({nav}:{nav:Nav})=>React.createElement("button",{
  "aria-label":"确认测试电脑B配对",onClick:async()=>{
    const offered=consumePendingPairing(); expect(offered?.instanceId).toBe("test-instance-b");
    await fixture.confirmPairing?.(); nav.back(); fixture.pairingDone=true;
  }},"确认测试电脑B配对")}));

const NOW=1_798_000_000_000;
async function seed(source: "a" | "b", paired = true) {
  if (paired) await saveConnection({ token: source.repeat(64), meta: {
    baseUrl: `https://192.0.2.${source === "a" ? 1 : 2}:47822`, host: `192.0.2.${source === "a" ? 1 : 2}`,
    port: 47822, serverName: `独立测试 ${source}`, deviceId: `test-device-${source}`,
    platform: "android", instanceId: `test-instance-${source}`, fingerprint: "01234567",
    tlsFingerprint: source.repeat(64), pairedAt: new Date(NOW).toISOString(),
  } });
  const changes: Change[] = [
    { entity: "novel_project", id: "p1", rev: 1, deleted: false, updated_at: NOW,
      fields: { name: `测试作品 ${source}`, status: "active", createdAt: NOW, updatedAt: NOW } },
    ...["c1", "c2"].map((id, index): Change => ({
      entity: "novel_chapter", id, rev: index + 2, deleted: false, updated_at: NOW,
      fields: { projectId: "p1", volumeId: null, title: index === 0 ? "起雾" : "靠岸", sortOrder: index,
        content: `${source} 端第${index + 1}章正文。\n\n本章第二段。`, wordCount: 20, createdAt: NOW, updatedAt: NOW },
    })),
  ];
  expect((await applyPullChanges(changes)).applied).toBe(3);
}

let root: ReturnType<typeof createRoot>|null=null;
let host: HTMLDivElement|null=null;
async function flush(){await act(async()=>{await Promise.resolve();await new Promise(resolve=>setTimeout(resolve,0));});}
async function waitForLabel(label: string){
  for(let i=0;i<20;i+=1){await flush();const result=host?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);if(result)return result;}
  throw new Error(`真实App页面入口没有出现: ${label}`);
}
async function press(label:string){const element=await waitForLabel(label);expect(element.disabled).toBe(false);await act(async()=>{element.click();});await flush();}
async function waitForBody(expected?:string){for(let i=0;i<20;i+=1){await flush();const el=host?.querySelector<HTMLDivElement>('div[aria-label="正文"]');if(el&&(!expected||el.textContent?.includes(expected)))return el;}throw new Error("真实阅读正文没有出现");}
async function layoutBody(element:HTMLDivElement){
  Object.defineProperty(element,"scrollHeight",{configurable:true,value:1400});
  Object.defineProperty(element,"clientHeight",{configurable:true,value:400});
  await act(async()=>{element.dispatchEvent(new Event("native-test-layout"));});
}
async function openA(){
  await seed("a");
  host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);
  await act(async()=>{root!.render(React.createElement(App));});
  await press("进入小说空间测试入口");
  await press("打开《测试作品 a》目录，0 卷 2 章");
  await press("第 1 章 起雾");
  const body=await waitForBody("a 端第1章正文");
  expect(body.textContent).toContain("a 端第1章正文");
  await layoutBody(body);
  body.scrollTop=620;await act(async()=>{body.dispatchEvent(new Event("scroll"));});
  expect(host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label")).toContain("已读 62%");
  return body;
}
const B_LINK=`taskdock://pair?v=2&host=192.0.2.2&port=47822&code=123456&name=testB&instance=test-instance-b&fp=01234567&tls=${"b".repeat(64)}`;
async function confirmB(){
  await seed("b");
  const signal=connectionSignal(),session=await captureNovelReadingSession("p1",signal);
  expect(session?.source).toBe("mirror");
  expect(await setNovelReadingPosition("p1","c2",0.42,session,captureNovelReadingEvent("p1",signal))).toBe("saved");
  expect(await getNovelReadingPosition("p1")).toEqual({chapterId:"c2",percent:0.42});
}
beforeEach(async()=>{await closeDatabase();await openDatabase();});
afterEach(async()=>{
  if(root)await act(async()=>{root!.unmount();});root=null;host?.remove();host=null;
  await flush();clearPendingPairing();fixture.linkListener=null;fixture.backListener=null;fixture.confirmPairing=null;fixture.pairingDone=false;
  await closeDatabase();
});

describe("R14 App Reader route snapshot owner",()=>{
  it("真实App A阅读页被系统配对深链覆盖；完成B同ID重配后真实back恢复旧uid不得复活A章/像素",async()=>{
    const oldBody=await openA();
    const signalA=connectionSignal();fixture.confirmPairing=confirmB;
    expect(fixture.linkListener).not.toBeNull();
    await act(async()=>{fixture.linkListener!({url:B_LINK});});
    await waitForLabel("确认测试电脑B配对");
    // The actual push stack has unmounted Reader A, not a prop rerender.
    expect(oldBody.isConnected).toBe(false);
    await press("确认测试电脑B配对");
    for(let i=0;i<20&&!fixture.pairingDone;i+=1)await flush();
    expect(fixture.pairingDone).toBe(true);
    expect(signalA.aborted).toBe(true);
    expect((await loadConnection())?.instanceId).toBe("test-instance-b");
    for(let i=0;i<8;i+=1)await flush();
    expect(host?.querySelector('button[aria-label="确认测试电脑B配对"]')).toBeNull();
    // If App returns to Reader, drive actual native-style layout so the stale
    // pixel restore would become a new, valid B event (the precise regression).
    const returnedBody=host?.querySelector<HTMLDivElement>('div[aria-label="正文"]');
    if(returnedBody){await layoutBody(returnedBody);await act(async()=>{await new Promise(resolve=>setTimeout(resolve,220));});}
    expect(host?.textContent).not.toContain("a 端第1章正文");
    expect(host?.textContent).not.toContain("b 端第1章正文");
    expect(await getNovelReadingPosition("p1")).toEqual({chapterId:"c2",percent:0.42});
  });
  it("同一真实来源搜索覆盖并返回App旧Reader uid，仍恢复本章像素和普通续读",async()=>{
    const old=await openA();const signal=connectionSignal();
    await press("更多阅读操作");await press("搜索本书");
    await waitForLabel("返回上一页");expect(old.isConnected).toBe(false);
    await press("返回上一页");
    const restored=await waitForBody("a 端第1章正文");expect(restored).not.toBe(old);expect(connectionSignal()).toBe(signal);
    await layoutBody(restored);expect(restored.scrollTop).toBe(620);
    await press("返回目录");await flush();
    expect(await getNovelReadingPosition("p1")).toEqual({chapterId:"c1",percent:0.62});
  });
});

// R15 search-route probe extends the R14's actual App/SQLite/pairing harness.
// No project screens or search data are mocked; the search spy still executes
// the production implementation. The connection is switched only in fixture DB.
const SHARED_SEARCH_TERM = "本章第二段";
async function searchOption(label: string) {
  return vi.waitFor(async () => {
    await flush();
    const option = Array.from(host!.querySelectorAll<HTMLButtonElement>("button[aria-label]"))
      .find((button) => button.getAttribute("aria-label") === label);
    if (!option) throw new Error(`搜索范围未出现：${label}`);
    return option;
  }, { timeout: 3000 });
}
async function searchField() {
  return vi.waitFor(async () => {
    await flush();
    const input = host!.querySelector<HTMLTextAreaElement>('textarea[aria-label="搜索书名、章节或正文"]');
    if (!input) throw new Error("实际小说搜索页未出现");
    return input;
  }, { timeout: 3000 });
}
async function typeNovelSearch(value: string) {
  const field = await searchField();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe(value);
  return field;
}
async function searchResult(title: string) {
  return vi.waitFor(async () => {
    await flush();
    const result = host!.querySelector<HTMLButtonElement>(`button[aria-label^="打开 ${title}，"]`);
    if (!result) throw new Error(`没有查到真实匹配章节：${title}`);
    expect(result.disabled).toBe(false);
    return result;
  }, { timeout: 3000 });
}
function searchResultsScroll() {
  // Production scope strip is a horizontal ScrollView directly inside the
  // vertical results ScrollView; the RN test adapter maps each to a div.
  const scroll = host!.querySelector<HTMLElement>('div[aria-label="搜索范围"]')?.parentElement;
  if (!scroll) throw new Error("小说搜索结果滚动容器未出现");
  return scroll as HTMLDivElement;
}
async function enterScopedSearchA() {
  await openA();
  await press("更多阅读操作");
  await press("搜索本书");
  const chosen = await searchOption("搜索《测试作品 a》");
  expect(chosen.getAttribute("aria-selected")).toBe("true");
  const field = await typeNovelSearch(SHARED_SEARCH_TERM);
  await searchResult("起雾");
  await searchResult("靠岸");
  expect(host!.textContent).toContain("找到");
  const scroll = searchResultsScroll();
  await layoutBody(scroll);
  scroll.scrollTop = 360;
  await act(async () => { scroll.dispatchEvent(new Event("scroll")); });
  expect(scroll.scrollTop).toBe(360);
  return { field, scroll };
}

it("Search scope boot does not deadlock the real catalogue queue; loading scroll events cannot erase a saved result offset",async()=>{
  await seed("a");
  host=document.createElement("div");document.body.appendChild(host);root=createRoot(host);
  const scope=connectionSignal();
  let saved:NovelSearchSnapshot|null=null;
  const initial:NovelSearchSnapshot={query:SHARED_SEARCH_TERM,scope:"p1",sourceSignal:scope,scrollY:720};
  const realSearch=realNovelSearchDb.searchNovels;
  let release!:()=>void,started=false;
  const gate=new Promise<void>(resolve=>{release=resolve});
  const spy=vi.spyOn(realNovelSearchDb,"searchNovels").mockImplementationOnce(async(...args)=>{
    started=true;await gate;return realSearch(...args);
  });
  const render=async(value:NovelSearchSnapshot)=>{
    await act(async()=>root!.render(React.createElement(NovelSearchScreen,{
      nav:{back:vi.fn(),push:vi.fn()} as never,restoredState:value,onPersistState:next=>{saved=next;},
    })));
  };
  try{
    await render(initial);
    await searchOption("搜索《测试作品 a》"); // actual queue + SQLite, not a catalogue mock
    await vi.waitFor(()=>expect(started).toBe(true));
    const loadingScroll=searchResultsScroll();
    await layoutBody(loadingScroll);
    loadingScroll.scrollTop=0;
    await act(async()=>loadingScroll.dispatchEvent(new Event("scroll")));
    await act(async()=>root!.unmount());root=null;
    expect(saved).toMatchObject({query:SHARED_SEARCH_TERM,scope:"p1",scrollY:720,sourceSignal:scope});
    // Overlay removed before the search completed; next return keeps the
    // offset until actual results, then clamps if content is now shorter.
    release();await flush();spy.mockRestore();
    root=createRoot(host!);
    await render(saved!);
    await searchResult("起雾");await searchResult("靠岸");
    const restored=searchResultsScroll();
    Object.defineProperty(restored,"scrollHeight",{configurable:true,value:650});
    Object.defineProperty(restored,"clientHeight",{configurable:true,value:400});
    await act(async()=>restored.dispatchEvent(new Event("native-test-layout")));
    expect(restored.scrollTop).toBe(250);
  }finally{release();spy.mockRestore();}
});

describe("R15 App Search route snapshot source owner", () => {
  it("真实 A 搜索被配对深链覆盖；同 ID B 重配返回时不继承 A 的词、范围、结果或滚动", async () => {
    const before = await enterScopedSearchA();
    const signalA = connectionSignal();
    fixture.confirmPairing = confirmB;
    expect(fixture.linkListener).not.toBeNull();
    await act(async () => { fixture.linkListener!({ url: B_LINK }); });
    await waitForLabel("确认测试电脑B配对");
    expect(before.field.isConnected).toBe(false);
    expect(before.scroll.isConnected).toBe(false);

    // A and B deliberately share p1, c1, c2 and the search term. Merely checking
    // that old A text disappeared could falsely pass by re-running A's query in B.
    const realSearch = vi.spyOn(realNovelSearchDb, "searchNovels");
    try {
      await press("确认测试电脑B配对");
      await vi.waitFor(async () => {
        await flush();
        expect(fixture.pairingDone).toBe(true);
      });
      expect(signalA.aborted).toBe(true);
      expect((await loadConnection())?.instanceId).toBe("test-instance-b");

      const returnedField = await searchField();
      const bScope = await searchOption("搜索《测试作品 b》");
      const allScope = await searchOption("搜索全部作品");
      const returnedScroll = searchResultsScroll();
      await layoutBody(returnedScroll);
      expect(returnedField).not.toBe(before.field);
      expect(returnedField.value).toBe("");
      expect(allScope.getAttribute("aria-selected")).toBe("true");
      expect(bScope.getAttribute("aria-selected")).toBe("false");
      expect(returnedScroll.scrollTop).toBe(0);
      expect(host!.textContent).toContain("搜一本书，或搜一段话");
      expect(host!.querySelector('button[aria-label="搜索《测试作品 a》"]')).toBeNull();
      expect(host!.querySelector('button[aria-label^="打开 起雾，"]')).toBeNull();
      expect(host!.querySelector('button[aria-label^="打开 靠岸，"]')).toBeNull();
      expect(host!.querySelector('button[aria-label="确认测试电脑B配对"]')).toBeNull();
      expect(realSearch.mock.calls.map(([query]) => query)).not.toContain(SHARED_SEARCH_TERM);

      // Positive B usability: a new explicit query runs against the current
      // complete source, not stale A's p1. Wait for actual SQLite results rather
      // than a time-only assertion around the 180ms debounce.
      const bQuery = "b 端第2章正文";
      await typeNovelSearch(bQuery);
      const bResult = await searchResult("靠岸");
      expect(bResult.textContent).toContain(bQuery);
      expect(host!.textContent).not.toContain("测试作品 a");
      expect(realSearch).toHaveBeenCalledWith(bQuery, { scopeProjectId: null, signal: connectionSignal() });
      expect(realSearch.mock.calls.map(([query]) => query)).not.toContain(SHARED_SEARCH_TERM);
      expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
    } finally {
      realSearch.mockRestore();
    }
  });

  it("同一来源从真实搜索结果进入阅读并返回，查询、作品范围和结果滚动仍正常恢复", async () => {
    const before = await enterScopedSearchA();
    const signalA = connectionSignal();
    const first = await searchResult("起雾");
    await act(async () => { first.click(); });
    const reader = await waitForBody("a 端第1章正文");
    expect(before.field.isConnected).toBe(false);
    expect(before.scroll.isConnected).toBe(false);
    await press("返回目录");
    expect(reader.isConnected).toBe(false);

    const returnedField = await searchField();
    expect(returnedField).not.toBe(before.field);
    expect(connectionSignal()).toBe(signalA);
    expect(returnedField.value).toBe(SHARED_SEARCH_TERM);
    const aScope = await searchOption("搜索《测试作品 a》");
    expect(aScope.getAttribute("aria-selected")).toBe("true");
    expect((await searchOption("搜索全部作品")).getAttribute("aria-selected")).toBe("false");
    await searchResult("起雾");
    await searchResult("靠岸");
    const returnedScroll = searchResultsScroll();
    await layoutBody(returnedScroll);
    expect(returnedScroll.scrollTop).toBe(360);
  });
});
