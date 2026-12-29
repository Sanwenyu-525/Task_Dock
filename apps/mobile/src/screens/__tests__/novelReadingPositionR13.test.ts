/* @vitest-environment jsdom */
// R13 ordinary chapter/percentage read position, separate from paragraph handoff.
// R13 real UI and SQLite regression; scoped B seed matches current production API.
// SQL, connection reset, mirror data, book loading and ordinary position API all real;
// just RN's native view events and unrelated handoff reporting are adapted.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { NovelReaderScreen } from "../NovelReaderScreen";
import { useDataVersion } from "../../app/useDataVersion";
import { notifySyncDataChanged } from "../../lib/sync/refreshSignal";
import { closeDatabase, openDatabase } from "../../db/database";
import { setSetting } from "../../db/kv";
import { applyPullChanges } from "../../db/sync";
import { connectionSignal, loadConnection, saveConnection } from "../../db/syncConnection";
import { getNovelReadingPosition } from "../../db/novels";
import type { Change } from "../../lib/sync/protocol";

const fixture = vi.hoisted(() => ({
  showToast: vi.fn(),
  metaGate: null as Promise<void> | null,
  metaCaptured: false,
  failNextMeta: false,
  failNextBody: false,
  writeGate: null as Promise<void> | null,
  oldWritesWaiting: 0,
  inflight: new Set<Promise<unknown>>(),
}));

// Only delay the actual caller, preserving the real SQL/state/source checks.
vi.mock("../../db/novels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../db/novels")>();
  return {
    ...actual,
    listNovelChapters: async (...args: Parameters<typeof actual.listNovelChapters>) => {
      if (fixture.failNextMeta) {
        fixture.failNextMeta = false;
        throw new Error("fixture directory read failed");
      }
      const result = await actual.listNovelChapters(...args);
      if (fixture.metaGate) {
        fixture.metaCaptured = true;
        await fixture.metaGate;
      }
      return result;
    },
    getNovelChapter: async (...args: Parameters<typeof actual.getNovelChapter>) => {
      if (fixture.failNextBody) {
        fixture.failNextBody = false;
        throw new Error("fixture body read failed");
      }
      return actual.getNovelChapter(...args);
    },
    setNovelReadingPosition: (...args: Parameters<typeof actual.setNovelReadingPosition>) => {
      const pending = (async () => {
        if (fixture.writeGate && args[1] === "c1" && args[2] > 0) {
          fixture.oldWritesWaiting += 1;
          await fixture.writeGate;
        }
        return actual.setNovelReadingPosition(...args);
      })();
      fixture.inflight.add(pending);
      void pending.then(() => fixture.inflight.delete(pending), () => fixture.inflight.delete(pending));
      return pending;
    },
  };
});
vi.mock("../../db/novelProgress", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../db/novelProgress")>(),
  // R11 paragraph delivery is independently tested, not part of chapter-only persistence.
  reportNovelProgress: vi.fn(async () => ({ local: "saved", delivery: "local-only" } as const)),
}));

// These old-native Reader fixtures deliberately do not provide native page animation.
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => false }));
vi.mock("../../notifications/actions", () => ({ subscribeReminderActions: () => () => undefined }));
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
  const LayoutView = (props: Record<string, unknown>) => {
    const ref = React.useRef<HTMLDivElement>(null);
    const callback = props.onLayout as ((event: {nativeEvent: {layout: {y:number; height:number}}}) => void) | undefined;
    React.useEffect(() => {
      const element = ref.current;
      if (!element || !callback) return;
      const layout = (event: Event) => callback({nativeEvent:{layout:(event as CustomEvent<{y:number;height:number}>).detail}});
      element.addEventListener("test-row-layout",layout);
      return () => element.removeEventListener("test-row-layout",layout);
    }, [callback]);
    return React.createElement("div", { ...clean(props), ref }, props.children as React.ReactNode);
  };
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
    View: LayoutView,
    Text: host("span"),
    Pressable,
    TextInput,
    ScrollView,
    ActivityIndicator: () => null,
    StyleSheet: { create: (value: unknown) => value, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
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
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: fixture.showToast }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0, top: 0 }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;


const roots: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement; navBack: ReturnType<typeof vi.fn> }> = [];
const actualNovels = () => vi.importActual<typeof import("../../db/novels")>("../../db/novels");
const NOW = 1_798_000_000_000;
function deferred() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}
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
async function flush() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}
async function waitWrites() {
  await Promise.all([...fixture.inflight]);
  await flush();
}
async function mountReader(chapter: string | null = "c1", initialFindQuery?: string) {
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  const navBack = vi.fn(); const view = {root, host, navBack}; roots.push(view);
  await act(async () => {
    root.render(React.createElement(NovelReaderScreen, { projectId: "p1", initialChapterId: chapter ?? undefined, initialFindQuery,
      nav: { back: navBack, push: vi.fn() } as never }));
  });
  await flush(); await flush();
  return view;
}
async function closeReader(view: typeof roots[number]) {
  await act(async () => { view.root.unmount(); });
  roots.splice(roots.indexOf(view), 1); view.host.remove();
  await flush();
}
async function scrollToPercent(host: HTMLElement, percent: number) {
  const element = host.querySelector<HTMLDivElement>('div[aria-label="正文"]'); expect(element).not.toBeNull();
  // Native content/layout measurements with a 1000 px scrollable range.
  Object.defineProperty(element!, "scrollHeight", { configurable: true, value: 1400 });
  Object.defineProperty(element!, "clientHeight", { configurable: true, value: 400 });
  element!.scrollTop = percent * 1000;
  await act(async () => { element!.dispatchEvent(new Event("scroll", { bubbles: false })); });
  expect(host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label")).toContain(`已读 ${Math.round(percent * 100)}%`);
}
async function press(host: HTMLElement, label: string) {
  const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`); expect(button).not.toBeNull();
  expect(button!.disabled).toBe(false);
  await act(async () => { button!.click(); }); await flush();
}
async function pairBWithConfirmedPosition() {
  // Simulate actual settings action + a real mirror pull from B; no actual network.
  const old = connectionSignal();
  await act(async () => { await seed("b"); });
  expect(old.aborted).toBe(true);
  expect((await loadConnection())?.instanceId).toBe("test-instance-b");
  // Independent already-confirmed B read (actual DB, no delayed wrapper).
  const actual = await actualNovels();
  const session = await actual.captureNovelReadingSession("p1", connectionSignal());
  expect(session?.source).toBe("mirror");
  expect(await actual.setNovelReadingPosition("p1", "c2", 0.42, session, actual.captureNovelReadingEvent("p1", session!.signal))).toBe("saved");
  expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
}

beforeEach(async () => { await closeDatabase(); await openDatabase(); });
afterEach(async () => {
  // Tests release both gates in finally before cleanup. Unmount flush is real, too.
  fixture.writeGate = null; fixture.metaGate = null;
  fixture.failNextMeta = false; fixture.failNextBody = false;
  while (roots.length) await closeReader(roots[roots.length - 1]);
  await waitWrites();
  vi.useRealTimers(); fixture.metaCaptured = false; fixture.oldWritesWaiting = 0; fixture.showToast.mockClear();
  await closeDatabase();
});

describe("R13 ordinary reading position actual Reader entry", () => {
  it("配对A的滚动节流尚未到期，实际重配B后不覆盖B已确认的42%", async () => {
    await seed("a"); const view = await mountReader(); await waitWrites();
    expect(view.host.textContent).toContain("a 端第1章正文");
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await scrollToPercent(view.host, 0.62); // real scheduling in Reader, timer not yet run
    await pairBWithConfirmedPosition();
    await act(async () => { await vi.advanceTimersByTimeAsync(220); }); await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
  });
  it("旧阅读页真实返回及随后卸载后不复活旧route的同ID章节位置", async () => {
    await seed("a"); const view = await mountReader(); await waitWrites();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await scrollToPercent(view.host, 0.62);
    await pairBWithConfirmedPosition();
    // Real accessible back control; nav.back is simulated by actual unmount.
    await press(view.host, "返回目录"); expect(view.navBack).toHaveBeenCalledTimes(1);
    await closeReader(view); await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
  });
  it("元数据A已读、应答迟到时重配B，旧首次跳章不能把B清成0%", async () => {
    await seed("a");
    const gate = deferred(); fixture.metaGate = gate.promise;
    try {
      await mountReader(); expect(fixture.metaCaptured).toBe(true);
      await pairBWithConfirmedPosition();
      fixture.metaGate = null;
      await act(async () => { gate.release(); }); await flush(); await waitWrites();
      expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
    } finally { fixture.metaGate = null; gate.release(); }
  });
  it("Reader still mounted across re-pair: old c1 search/scroll intent doesn't replace B's confirmed c2 42%", async () => {
    await seed("a");
    const view = await mountReader("c1", "第二段");
    await waitWrites();
    await scrollToPercent(view.host, 0.62);
    const oldBody = view.host.querySelector<HTMLDivElement>('div[aria-label="正文"]')!;
    const gate = deferred();
    // A real catalogue query was started before the pairing changed.
    fixture.metaGate = gate.promise;
    try {
      await act(async () => view.root.render(React.createElement(NovelReaderScreen, {
        projectId: "p1", initialChapterId: "c1", initialFindQuery: "第二段", version: 1,
        nav: { back: view.navBack, push: vi.fn() } as never,
      })));
      await flush();
      expect(fixture.metaCaptured).toBe(true);
      await pairBWithConfirmedPosition();
      expect(view.host.textContent).toContain("阅读来源已变化");
      expect(oldBody.isConnected).toBe(false);
      expect(view.host.textContent).not.toContain("a 端第1章正文");
      fixture.metaGate = null;
      await act(async () => view.root.render(React.createElement(NovelReaderScreen, {
        projectId: "p1", initialChapterId: "c1", initialFindQuery: "第二段", version: 2,
        nav: { back: view.navBack, push: vi.fn() } as never,
      })));
      await flush(); await flush();
      expect(view.host.textContent).toContain("b 端第2章正文");
      expect(view.host.textContent).not.toContain("b 端第1章正文");
      expect(view.host.querySelector('[aria-label="搜索命中：第二段"]')).toBeNull();
      expect(view.host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label")).toContain("已读 42%");
      const body = view.host.querySelector<HTMLDivElement>('div[aria-label="正文"]')!;
      expect(body).not.toBe(oldBody);
      Object.defineProperty(body, "scrollHeight", { configurable: true, value: 1400 });
      Object.defineProperty(body, "clientHeight", { configurable: true, value: 400 });
      await act(async () => body.dispatchEvent(new Event("native-test-layout")));
      expect(body.scrollTop).toBe(420);
      // Release the actual delayed A catalogue completion after B is showing.
      await act(async () => { gate.release(); oldBody.dispatchEvent(new Event("scroll")); });
      await flush(); await waitWrites();
      expect(view.host.textContent).toContain("b 端第2章正文");
      expect(body.scrollTop).toBe(420);
      expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.42 });
    } finally { fixture.metaGate = null; gate.release(); }
  });
  it("real committed sync updates current body and other directory word count in place without opening a chapter", async () => {
    await seed("a", false);
    const host=document.createElement("div"); document.body.appendChild(host);
    const root=createRoot(host), navBack=vi.fn(), navPush=vi.fn();
    roots.push({root,host,navBack});
    const nav={back:navBack,push:navPush} as never;
    function MountedReader(){
      const [version]=useDataVersion();
      return React.createElement(NovelReaderScreen,{projectId:"p1",initialChapterId:"c1",nav,version});
    }
    await act(async()=>root.render(React.createElement(MountedReader)));
    await flush(); await flush(); await waitWrites();
    await scrollToPercent(host,0.62);
    const directory=()=>host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label");
    await press(host,directory()!);
    const second=()=>host.querySelector<HTMLButtonElement>('button[aria-label^="第 2 章 靠岸"]');
    expect(second()?.textContent).toContain("20 字");
    const row=second(), body=host.querySelector<HTMLDivElement>('div[aria-label="正文"]');
    const signal=connectionSignal();
    const changes:Change[]=[
      {entity:"novel_chapter",id:"c1",rev:20,deleted:false,updated_at:NOW+20,
       fields:{projectId:"p1",volumeId:null,title:"起雾",sortOrder:0,content:"电脑端新写正文。\n\n本章第二段。",wordCount:32,createdAt:NOW,updatedAt:NOW+20}},
      {entity:"novel_chapter",id:"c2",rev:21,deleted:false,updated_at:NOW+21,
       fields:{projectId:"p1",volumeId:null,title:"靠岸",sortOrder:1,content:"另一章新内容。",wordCount:53,createdAt:NOW,updatedAt:NOW+21}},
    ];
    await act(async()=>{
      const committed=await applyPullChanges(changes);
      expect(committed.applied).toBe(2);
      notifySyncDataChanged({at:NOW+21,pulled:2,applied:committed.applied,deleted:0,stale:0,deferred:0,rejected:0,skipped:0,pushed:0,conflicts:0,pullComplete:true});
    });
    await flush(); await flush(); await waitWrites();
    expect(connectionSignal()).toBe(signal);
    expect(host.textContent).toContain("电脑端新写正文。");
    expect(second()).toBe(row);
    expect(second()?.textContent).toContain("53 字");
    expect(host.querySelector('div[aria-label="正文"]')).toBe(body);
    expect(body?.scrollTop).toBe(620);
    expect(directory()).toContain("已读 62%");
    expect(navPush).not.toHaveBeenCalled();
    await press(host,"关闭目录");
    await press(host,"返回目录");
    await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({chapterId:"c1",percent:0.62});
  });
  it("真实下一章已打开，旧章62%写请求迟于新章0%到达SQLite仍不能回退", async () => {
    await seed("a"); const view = await mountReader(); await waitWrites();
    const gate = deferred(); fixture.writeGate = gate.promise;
    try {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      await scrollToPercent(view.host, 0.62);
      await act(async () => { await vi.advanceTimersByTimeAsync(220); });
      expect(fixture.oldWritesWaiting).toBeGreaterThan(0);
      await press(view.host, "下一章"); // may insert/queue the new chapter, must never erase old intent before this
      expect(view.host.textContent).toContain("a 端第2章正文");
      expect(view.host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label")).toContain("已读 0%");
      fixture.writeGate = null; gate.release(); await waitWrites();
      // Assert before unmount: cleanup must not accidentally repair a wrong value.
      expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0 });
    } finally { fixture.writeGate = null; gate.release(); }
  });
  it("真实本机无配对时保存正常，返回/卸载后准确读回百分比", async () => {
    await seed("a", false); expect(await loadConnection()).toBeNull();
    const view = await mountReader(); await waitWrites();
    await scrollToPercent(view.host, 0.62);
    await press(view.host, "返回目录"); expect(view.navBack).toHaveBeenCalledTimes(1);
    await closeReader(view); await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c1", percent: 0.62 });
  });
  it("two failed reads are independently retryable; recovering the directory never hides a body failure", async () => {
    await seed("a", false);
    fixture.failNextMeta = true;
    fixture.failNextBody = true;
    const view = await mountReader("c1");
    expect(view.host.textContent).toContain("暂时无法读取作品目录");
    expect(view.host.textContent).not.toContain("这本小说已不在书架上");
    await press(view.host, "重新读取作品目录");
    expect(view.host.textContent).not.toContain("fixture directory read failed");
    expect(view.host.textContent).toContain("fixture body read failed");
    expect(view.host.textContent).not.toContain("本章完");
    await press(view.host, "重新读取正文");
    expect(view.host.textContent).toContain("a 端第1章正文");
    expect(view.host.textContent).toContain("本章完");
    expect(view.host.textContent).not.toContain("fixture body read failed");
  });
  it("search hit uses the paragraph row offset, not the nested text offset", async () => {
    await seed("a", false);
    const view = await mountReader("c1", "第二段");
    const body = view.host.querySelector<HTMLElement>('div[aria-label="正文"]')!;
    const card = body.firstElementChild!;
    const row = Array.from(card.children).find(el => el.textContent?.includes("本章第二段"))!;
    expect(row).toBeTruthy();
    await act(async () => {
      row.dispatchEvent(new CustomEvent("test-row-layout", { detail:{y:594,height:60} }));
    });
    expect(body.scrollTop).toBe(530); // keep 64 DIP of context above the match
  });

  it("normal reading reports the measured visible row, never the last row by default", async () => {
    await seed("a", false);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const view = await mountReader();
    const {reportNovelProgress} = await import("../../db/novelProgress");
    const report = vi.mocked(reportNovelProgress);
    report.mockClear();
    await scrollToPercent(view.host, 0.2); // no paragraph has reported layout yet
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(report.mock.calls.some(([, progress]) => progress.paragraphIndex === 1)).toBe(false);

    const card = view.host.querySelector('div[aria-label="正文"]')!.firstElementChild!;
    const first = Array.from(card.children).find(el => el.textContent?.includes("端第1章正文"))!;
    const second = Array.from(card.children).find(el => el.textContent?.includes("本章第二段"))!;
    await act(async () => {
      first.dispatchEvent(new CustomEvent("test-row-layout", { detail:{y:120,height:380} }));
      second.dispatchEvent(new CustomEvent("test-row-layout", { detail:{y:515,height:650} }));
    });
    await scrollToPercent(view.host, 0.62);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(report.mock.calls.at(-1)?.[1].paragraphIndex).toBe(1);
    await scrollToPercent(view.host, 0.18);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(report.mock.calls.at(-1)?.[1].paragraphIndex).toBe(0);
  });
  it("普通书签：从c1跨章至c2的37%，同章跳回后正常退出仍保存该比例", async () => {
    await seed("a", false);
    await (await actualNovels()).saveNovelBookmark("p1", "c2", 0.37, NOW);
    const view = await mountReader(); await waitWrites();
    const openBookmark = async () => {
      const label = view.host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label");
      expect(label).toBeTruthy(); await press(view.host, label!);
      await press(view.host, "书签，共 1 个");
      await press(view.host, "跳回第 2 章 靠岸，位置 37%");
    };
    await openBookmark(); await waitWrites();
    expect(view.host.textContent).toContain("a 端第2章正文");
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.37 });
    // Native chapter layout must consume the saved 37% restore before the
    // subsequent genuine scroll. The DOM adapter has no natural RN layout.
    const body = view.host.querySelector<HTMLDivElement>('div[aria-label="正文"]'); expect(body).not.toBeNull();
    Object.defineProperty(body!, "scrollHeight", { configurable: true, value: 1400 });
    Object.defineProperty(body!, "clientHeight", { configurable: true, value: 400 });
    await act(async () => { body!.dispatchEvent(new Event("native-test-layout")); });
    expect(body!.scrollTop).toBe(370);
    // A later same-chapter bookmark jump supersedes ordinary scrolling.
    await scrollToPercent(view.host, 0.62);
    await openBookmark();
    await press(view.host, "返回目录"); await closeReader(view); await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.37 });
  });
  it("旧本机位置JSON正常续读：从书架无指定章进入恢复c2/62%，未滚动退出仍保留", async () => {
    await seed("a", false);
    // Exact pre-R13 disk format, no fabricated ticket/lease metadata.
    await setSetting("novel.lastRead.p1.position", JSON.stringify({ chapterId: "c2", percent: 0.62 }));
    const view = await mountReader(null); await waitWrites();
    expect(view.host.textContent).toContain("a 端第2章正文");
    expect(view.host.querySelector('button[aria-label^="打开目录"]')?.getAttribute("aria-label")).toContain("已读 62%");
    await press(view.host, "返回目录"); await closeReader(view); await waitWrites();
    expect(await getNovelReadingPosition("p1")).toEqual({ chapterId: "c2", percent: 0.62 });
  });
});
