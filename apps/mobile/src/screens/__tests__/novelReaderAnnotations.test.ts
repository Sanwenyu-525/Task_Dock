/* @vitest-environment jsdom */
// 阅读页「摘录与想法」集成契约（v1.7）：
// 点段落开面板 → 输入原地计数 → 写盘失败保面板保输入并提示 → 保存成功关面板；
// 已有摘录面板删除二次确认（取消回面板保留输入 / 确认删除）；
// 目录抽屉「目录 / 摘录与想法」页签、数量徽标、stale 不误跳只提示、列表删除二次确认。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReaderScreen, resolveReaderSelectionAnnotation, buildReaderReviewParagraphMap } from "../NovelReaderScreen";
import type { CompanionReviewIssue } from "../../lib/novelCompanion";
import { localAnnotationRecordVersion, normalizeNovelAnnotations, type AnnotationScope, type NovelAnnotationMap, type NovelAnnotationKind } from "../../lib/novelAnnotations";
import { upsertNovelBookmark, removeNovelBookmark, localBookmarkRecordVersion, normalizeNovelBookmarks, type NovelBookmarkScope,type NovelBookmarkMap } from "../../lib/novelBookmarks";

const CHAPTERS = [
  { id: "c1", volumeId: null, title: "起雾", wordCount: 20, sortOrder: 1, updatedAt: 1 },
  { id: "c2", volumeId: null, title: "靠岸", wordCount: 20, sortOrder: 2, updatedAt: 1 },
];

const CHAPTER_DATA: Record<string, { id: string; volumeId: string | null; title: string; wordCount: number; sortOrder: number; updatedAt: number; projectId: string; content: string }> = {
  c1: {
    ...CHAPTERS[0],
    projectId: "p1",
    content: "潮水退到很远的地方。\n\n第二段正文。",
  },
  c2: {
    ...CHAPTERS[1],
    projectId: "p1",
    content: "第二章的第一段。\n\n第二章第二段。",
  },
};

const state = vi.hoisted(() => ({
  showToast: vi.fn(),
  readingSequence: 0,
  annotationPermitSignals: [] as (AbortSignal | undefined)[],
  annotationReadProjects: [] as (string | undefined)[],
  legacyReadProjects: [] as (string[] | undefined)[],
  scopedMap: null as NovelAnnotationMap | null,
  scopedSave:vi.fn(async (..._args:unknown[]):Promise<string>=>{throw new Error("Annotation changed")}),
  scopedDelete:vi.fn(async (..._args:unknown[])=>{throw new Error("Annotation changed")}),
  scopedNote:vi.fn(async (..._args:unknown[]):Promise<void>=>{throw new Error("Annotation changed")}),
  annotations: {} as Record<string, Record<string, Record<string, { excerpt: string; note: string; savedAt: number; hidden?:string; kind?:unknown }>>>,
  drafts: {} as Record<string, Record<string, unknown>>,
  saveFails: false,
  deleteFails: false,
  readFails: false,
  readGate:null as Promise<void>|null,
  draftReadFails: false,
  chapterOverride: null as string | null,
  saveGate: null as Promise<void> | null,
  readVersion: true,
  deleteCalls:0,
  lastExpected:undefined as string|null|undefined,
  saveCalls: 0,
  bookmarks: {} as NovelBookmarkMap,
  bookmarkReadFails: false,
  bookmarkSaveFails: false,
  bookmarkDeleteFails: false,
  bookmarkGate: null as Promise<void> | null,
  bookmarkSaveCalls: 0,
  bookmarkReadVersion:true,
  bookmarkReadCalls:0,
  bookmarkRawCasError:null as string|null,
  bookmarkExpected:undefined as string|null|undefined,
  bookmarkDeleteCalls: 0,
  bookmarkRowPress: new Map<string, () => void>(),
  exportPress: new Map<string, () => void>(),
  paragraphCallbacks: new Map<number, {onSelectionChange:(range:{start:number;end:number},exact?:boolean)=>void;onAnnotateSelection?:(start:number,end:number)=>void;onExtractSelection:(start:number,end:number)=>void}>(),
  clipboard: vi.fn(async (_text: string): Promise<void> => undefined),
  share: vi.fn(async (_text: string, _title: string): Promise<void> => undefined),
}));

// These old-native Reader fixtures deliberately do not provide native page animation.
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => false }));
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
  const Pressable = (props: Record<string, unknown>) => {
    const label = props.accessibilityLabel;
    if (typeof label === "string" && label.startsWith("跳回第") && typeof props.onPress === "function") {
      state.bookmarkRowPress.set(label, props.onPress as () => void);
    }
    if ((label === "复制 Markdown" || label === "系统分享") && typeof props.onPress === "function") {
      state.exportPress.set(label, props.onPress as () => void);
    }
    return React.createElement(
      "button",
      { ...clean(props), onClick: props.onPress as (() => void) | undefined },
      props.children as React.ReactNode,
    );
  };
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
    React.useImperativeHandle(ref, () => ({ scrollTo: () => undefined, scrollToEnd: () => undefined }));
    return React.createElement("div", { ...clean(props), "data-keyboard-taps": props.keyboardShouldPersistTaps, "data-keyboard-dismiss": props.keyboardDismissMode }, props.children as React.ReactNode);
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
  };
});

// Keep the real paragraph component; capture its Reader-side event contract
// for deterministic source/typing tests without native Android hit-testing.
vi.mock("../../components/NovelSelectableParagraph",async(importOriginal)=>{
  const actual=await importOriginal<typeof import("../../components/NovelSelectableParagraph")>();
  const React=await import("react");
  return {...actual,NovelSelectableParagraph:(props:React.ComponentProps<typeof actual.NovelSelectableParagraph>)=>{
    state.paragraphCallbacks.set(props.paragraphIndex,props);
    return React.createElement(actual.NovelSelectableParagraph,props);
  }};
});
vi.mock("../../db/sync", () => ({ loadNovelMirrorDestination: async () => null,
  queueNovelProgressSync: vi.fn(async () => undefined) }));
vi.mock("../../db/novelProgress", () => ({
  captureNovelProgressPermit: async (signal?: AbortSignal) => {
    state.annotationPermitSignals.push(signal);
    return state.scopedMap ? {signal:signal??readerConnection.controller.signal,connection:{
      baseUrl:"https://192.0.2.5:47822",host:"192.0.2.5",port:47822,serverName:"fixture",deviceId:"fixture-device",
      platform:"android",instanceId:"fixture-instance",fingerprint:"12345678",tlsFingerprint:"a".repeat(64),
      pairedAt:"2026-12-28T00:00:00.000Z",lastSeenAt:null,
    }} : null;
  },
  reportNovelProgress: vi.fn(async () => ({ local: "saved", delivery: "local-only" } as const)),
}));
const readerConnection = vi.hoisted(() => ({ controller: new AbortController() }));
// Storage CAS itself has independent SQLite tests. This fixture records the
// exact snapshot token that the actual Reader sent after its confirmation UI.
vi.mock("../../db/novelAnnotationSync",async(importOriginal)=>{
  const actual=await importOriginal<typeof import("../../db/novelAnnotationSync")>();
  return {...actual,
    annotationPermitBinding:(permit:unknown)=>permit?"fixture-binding":null,
    readReaderAnnotations:async(legacy:NovelAnnotationMap,permit:unknown, scopedProject?:string)=>{
      state.annotationReadProjects.push(scopedProject);
      const rows = permit && state.scopedMap ? JSON.parse(JSON.stringify(state.scopedMap)) as NovelAnnotationMap : legacy;
      return scopedProject ? rows[scopedProject] ? { [scopedProject]: rows[scopedProject] } : {} : rows;
    },
    saveScopedAnnotation:state.scopedSave,deleteScopedAnnotation:state.scopedDelete,updateScopedAnnotationNote:state.scopedNote,
  };
});
vi.mock("../../db/syncConnection", () => ({ connectionSignal: () => readerConnection.controller.signal,
  loadConnection: async () => null }));

vi.mock("../../db/novels", () => ({
  createNovelCompanionScope: () => null,
  captureNovelReadingEvent: (projectId: string, signal: AbortSignal) => ({ projectId, signal, epoch: "annotations-fixture", sequence: ++state.readingSequence, observedAt: Date.now() }),
  captureNovelReadingSession: async (projectId: string, signal: AbortSignal) => signal.aborted ? null
    : { projectId, signal, source: "local" as const, destination: null },
  getNovel: async (id: string) => ({
    id,
    name: "雾港纪事",
    status: "draft",
    note: "",
    volumeCount: 0,
    chapterCount: CHAPTERS.length,
    wordCount: 40,
    updatedAt: 1,
    lastChapterId: "c1",
    lastChapterNo: 1,
    lastChapterTitle: "起雾",
  }),
  listNovelVolumes: async () => [],
  listNovelChapters: async () => CHAPTERS,
  getNovelReadingPosition: async () => null,
  getNovelReaderSettings: async () => ({ fontSize: 17, lineHeight: 1.95, fontFamily: "serif" }),
  getNovelAnnotations: async (scope?:AnnotationScope,includeLocalRecordVersion=false) => {
    state.legacyReadProjects.push(scope?.projectIds ? [...scope.projectIds] : undefined);
    if (state.readGate) await state.readGate;
    if (state.readFails) throw new Error("cannot read annotations");
    return normalizeNovelAnnotations(state.annotations,scope,false,includeLocalRecordVersion && state.readVersion);
  },
  getNovelBookmarks: async (scope?:NovelBookmarkScope,includeLocalRecordVersion=false) => {
    state.bookmarkReadCalls++;
    if (state.bookmarkReadFails) throw new Error("cannot read bookmarks");
    return normalizeNovelBookmarks(state.bookmarks,scope,includeLocalRecordVersion&&state.bookmarkReadVersion);
  },
  saveNovelBookmark: vi.fn(async (projectId: string, chapterId: string, percent: number,savedAt:number,expected?:string|null,signal?:AbortSignal) => {
    state.bookmarkSaveCalls += 1;state.bookmarkExpected=expected;
    if (state.bookmarkGate) await state.bookmarkGate;
    if (state.bookmarkSaveFails) throw new Error("disk full");
    if(state.bookmarkRawCasError)throw new Error(state.bookmarkRawCasError);
    if(signal?.aborted||signal!==readerConnection.controller.signal)throw new Error("书签来源已变化；原有本机数据已保留");
    const prior=state.bookmarks[projectId]?.[chapterId];
    if(expected===undefined||(prior?localBookmarkRecordVersion(prior)!==expected:expected!==null))
      throw new Error("本机此章书签已被其他操作更新，请重新核对；原有数据已保留");
    state.bookmarks = upsertNovelBookmark(state.bookmarks, projectId, chapterId, { percent, savedAt })!;
    return normalizeNovelBookmarks(state.bookmarks,undefined,true);
  }),
  deleteNovelBookmark: vi.fn(async (projectId: string, chapterId: string,expected?:string|null,signal?:AbortSignal) => {
    state.bookmarkDeleteCalls += 1;state.bookmarkExpected=expected;
    if (state.bookmarkGate) await state.bookmarkGate;
    if (state.bookmarkDeleteFails) throw new Error("disk full");
    if(state.bookmarkRawCasError)throw new Error(state.bookmarkRawCasError);
    if(signal?.aborted||signal!==readerConnection.controller.signal)throw new Error("书签来源已变化；原有本机数据已保留");
    const prior=state.bookmarks[projectId]?.[chapterId];
    if(expected===undefined||(prior?localBookmarkRecordVersion(prior)!==expected:expected!==null))
      throw new Error("本机此章书签已被其他操作更新，请重新核对；原有数据已保留");
    state.bookmarks = removeNovelBookmark(state.bookmarks, projectId, chapterId);
    return normalizeNovelBookmarks(state.bookmarks,undefined,true);
  }),
  getNovelChapter: async (id: string) => {
    const chapter = CHAPTER_DATA[id];
    return chapter && id === "c1" && state.chapterOverride !== null
      ? { ...chapter, content: state.chapterOverride, updatedAt: 2 }
      : chapter ?? null;
  },
  getNovelEditDrafts: async () => {
    if (state.draftReadFails) throw new Error("draft read failed");
    return state.drafts;
  },
  deleteNovelEditDraft: vi.fn(async () => undefined),
  saveNovelAnnotation: vi.fn(
    async (
      projectId: string,
      chapterId: string,
      paraIndex: number,
      input: { excerpt: string; note: string; savedAt: number; kind?:NovelAnnotationKind },
      expected?:string|null, sourceSignal?:AbortSignal,
    ) => {
      state.saveCalls += 1;
      state.lastExpected=expected;
      if (state.saveGate) await state.saveGate;
      if (state.saveFails) throw new Error("disk full");
      if (sourceSignal?.aborted) throw new Error("批注来源已变化，原有本机数据已保留");
      const actual=state.annotations[projectId]?.[chapterId]?.[String(paraIndex)];
      if(expected===undefined || (actual ? localAnnotationRecordVersion(actual)!==expected : expected!==null))
        throw new Error("本机此段摘录已被其他操作更新，请重新核对；原有数据已保留");
      const next = {
        ...state.annotations,
        [projectId]: {
          ...(state.annotations[projectId] ?? {}),
          [chapterId]: {
            ...((state.annotations[projectId] ?? {})[chapterId] ?? {}),
            [String(paraIndex)]: { excerpt: input.excerpt, note: input.note, savedAt: input.savedAt, ...(input.kind?{kind:input.kind}:actual?.kind!==undefined?{kind:actual.kind}:{}) },
          },
        },
      };
      state.annotations = next;
      return next;
    },
  ),
  deleteNovelAnnotation: vi.fn(async (projectId: string, chapterId: string, paraIndex: number,expected?:string|null,sourceSignal?:AbortSignal) => {
    state.deleteCalls+=1;state.lastExpected=expected;
    if (state.deleteFails) throw new Error("disk full");
    if (sourceSignal?.aborted) throw new Error("批注来源已变化，原有本机数据已保留");
    const actual=state.annotations[projectId]?.[chapterId]?.[String(paraIndex)];
    if(expected===undefined || (actual ? localAnnotationRecordVersion(actual)!==expected : expected!==null))
      throw new Error("本机此段摘录已被其他操作更新，请重新核对；原有数据已保留");
    const book = { ...(state.annotations[projectId] ?? {}) };
    if (book[chapterId]) {
      const chapterMap = { ...book[chapterId] };
      delete chapterMap[String(paraIndex)];
      if (Object.keys(chapterMap).length === 0) delete book[chapterId];
      else book[chapterId] = chapterMap;
      const next = { ...state.annotations };
      if (Object.keys(book).length === 0) delete next[projectId];
      else next[projectId] = book;
      state.annotations = next;
    }
    return state.annotations;
  }),
  setNovelReaderSettings: vi.fn(async () => undefined),
  setNovelReadingPosition: vi.fn(async () => "saved" as const),
  // 第二批 E/G：默认无快照、无 ack/seen/outbox 关联，避免干扰摘录测试。
  getNovelCompanionSnapshot: vi.fn(async () => null),
  getNovelSettingAck: vi.fn(async () => null),
  getNovelReviewSeen: vi.fn(async () => null),
  setNovelSettingAck: vi.fn(async () => undefined),
  saveNovelReviewSeen: vi.fn(async () => undefined),
  getNovelDraftOutbox: vi.fn(async () => ({})),
}));

vi.mock("../../features/tools/shared/nativeTools", () => ({ writeClipboard: state.clipboard, shareOutText: state.share }));

vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string, "data-keyboard-aware": String(!!props.keyboardAware) },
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
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: state.showToast }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0, top: 0 }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];

afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
  state.showToast.mockReset();
  readerConnection.controller = new AbortController();
  state.annotations = {};
  state.annotationPermitSignals = [];
  state.annotationReadProjects = [];
  state.legacyReadProjects = [];
  state.scopedMap=null;
  state.scopedSave.mockClear();
  state.scopedDelete.mockClear();
  state.scopedNote.mockClear();
  state.drafts = {};
  state.saveFails = false;
  state.deleteFails = false;
  state.readFails = false;
  state.readGate=null;
  state.draftReadFails = false;
  state.chapterOverride = null;
  state.saveGate = null;
  state.saveCalls = 0;
  state.deleteCalls=0;
  state.lastExpected=undefined;
  state.readVersion=true;
  state.bookmarks = {};
  state.bookmarkReadFails = false;
  state.bookmarkSaveFails = false;
  state.bookmarkDeleteFails = false;
  state.bookmarkGate = null;
  state.bookmarkSaveCalls = 0;
  state.bookmarkReadVersion=true;
  state.bookmarkReadCalls=0;
  state.bookmarkRawCasError=null;
  state.bookmarkExpected=undefined;
  state.bookmarkDeleteCalls = 0;
  state.bookmarkRowPress.clear();
  state.exportPress.clear();state.paragraphCallbacks.clear();
  state.clipboard.mockReset(); state.clipboard.mockResolvedValue(undefined);
  state.share.mockReset(); state.share.mockResolvedValue(undefined);
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function mountReader() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      React.createElement(NovelReaderScreen, {
        projectId: "p1",
        initialChapterId: "c1",
        nav: { back: vi.fn() } as never,
      }),
    );
  });
  await flush();
  await flush();
  mounted.push({ root, host });
  return host;
}

async function refreshReader(host:HTMLElement,version:number){
  const root=mounted.find(item=>item.host===host)!.root;
  await act(async()=>root.render(React.createElement(NovelReaderScreen,{
    projectId:"p1",initialChapterId:"c1",version,nav:{back:vi.fn()} as never,
  })));
  await flush();await flush();
}

function button(host: HTMLElement, label: string, index = 0): HTMLButtonElement | null {
  return host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`)[index] ?? null;
}

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLButtonElement).click();
  });
  await flush();
}

function typeNote(host: HTMLElement, text: string, label="想法") {
  const input = host.querySelector(`textarea[aria-label="${label}"]`) as HTMLTextAreaElement | null;
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("同段审校计数保留全部，但已有解决记录不掩盖后来未解决的问题", () => {
  const issue = (id: string, status: string): CompanionReviewIssue => ({
    id, status, paragraphIndex: 0, projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
    issueType: "review", type: "review", severity: "minor", title: id, description: "",
    evidence: "潮水", suggestedAction: "", updatedAt: 1, source: "test",
  });
  const fixed = issue("fixed", "fixed");
  const open = issue("open", "open");
  const anotherFixed = issue("another-fixed", "fixed");
  const mixed = buildReaderReviewParagraphMap([fixed, open, anotherFixed], ["潮水来了。"], new Set<string>());
  expect(mixed.get(0)).toEqual({issue: open, count: 3});
  const resolved = buildReaderReviewParagraphMap([fixed, anotherFixed], ["潮水来了。"], new Set<string>());
  expect(resolved.get(0)).toEqual({issue: fixed, count: 2});
});

describe("Reader observer refresh is idempotent and preserves actual in-progress editing",()=>{
  const entry={id:"11111111-1111-4111-8111-111111111111",sourceBinding:"fixture-binding",scopedRecordVersion:"a".repeat(64),
    excerpt:"潮水退到很远的地方。",note:"已读旧批注",kind:"annotation" as const,savedAt:12,syncState:"synced" as const};
  it("unrelated sync versions do not report the same paragraph again, actual content change does",async()=>{
    const {reportNovelProgress}=await import("../../db/novelProgress");
    const report=vi.mocked(reportNovelProgress);report.mockClear();
    state.scopedMap={p1:{c1:{"0|11111111-1111-4111-8111-111111111111":entry}}};
    const host=await mountReader();
    const settle=()=>act(async()=>await new Promise(resolve=>setTimeout(resolve,520)));
    await settle();
    expect(report).toHaveBeenCalledTimes(1);
    await refreshReader(host,1);await settle();
    await refreshReader(host,2);await settle();
    expect(report).toHaveBeenCalledTimes(1);
    state.chapterOverride="已同步的新段落。\n\n第二段正文。";
    await refreshReader(host,3);await settle();
    expect(host.textContent).toContain("已同步的新段落。");
    expect(report).toHaveBeenCalledTimes(2);
  });
  it("remote live refresh preserves typed note, blocks writes during reload, and retains draft if row disappears",async()=>{
    state.scopedMap={p1:{c1:{"0|11111111-1111-4111-8111-111111111111":entry}}};
    const host=await mountReader();
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"摘录与想法，共 1 条"));
    await click(button(host,"编辑这条批注"));
    typeNote(host,"尚未保存的输入","编辑这条批注的内容");
    let release!:()=>void;
    state.readGate=new Promise(resolve=>{release=resolve});
    try{
      await refreshReader(host,1);
      const input=()=>host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]');
      expect(input()?.value).toBe("尚未保存的输入");
      const save = Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存批注")??null;
      expect(save?.disabled).toBe(true);
      expect(button(host,"导出摘录与想法")?.disabled).toBe(true);
      expect(button(host,"删除这条摘录与想法")?.disabled).toBe(true);
      expect(button(host,"复制未保存的批注输入")).not.toBeNull();
      expect(host.textContent).toContain("上次状态：已同步");
      await click(save);
      expect(state.scopedNote).not.toHaveBeenCalled();
      expect(input()?.value).toBe("尚未保存的输入");
      state.scopedMap={p1:{c1:{}}}; // verified removal from the current book
      state.readGate=null;await act(async()=>release());await flush();await flush();
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="保留未保存的批注输入"]')?.value).toBe("尚未保存的输入");
      expect(button(host,"复制未保存的批注输入")).not.toBeNull();
    }finally{state.readGate=null;release();}
  });
  it("refreshing an empty previous snapshot does not claim a confirmed empty annotation list", async () => {
    const host = await mountReader();
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host, "摘录与想法"));
    expect(host.textContent).toContain("还没有摘录或想法");
    let release!: () => void;
    state.readGate=new Promise(resolve=>{release=resolve});
    try {
      await refreshReader(host,1);
      expect(host.textContent).not.toContain("还没有摘录或想法");
      expect(host.textContent).toContain("正在核对摘录记录");
      state.readGate=null; await act(async()=>release()); await flush(); await flush();
      expect(host.textContent).toContain("还没有摘录或想法");
    } finally {state.readGate=null;release();}
  });
});

describe("scoped annotation confirmation uses the visible version, not only the timestamp",()=>{
  const token="a".repeat(64),changedToken="b".repeat(64);
  function seedScoped(version?:string){
    state.scopedMap={p1:{c1:{"0|22222222-2222-4222-8222-222222222222":{
      id:"22222222-2222-4222-8222-222222222222",excerpt:"潮水退到很远的地方。",note:"旧批注",kind:"annotation",savedAt:12,
      syncState:"synced",sourceBinding:"fixture-binding",scopedRecordVersion:version,
    }}}};
  }
  function remoteRewrite(){
    state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"]={...state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"],note:"电脑新批注",scopedRecordVersion:changedToken};
  }
  async function openList(host:HTMLElement){
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"摘录与想法，共 1 条"));
  }
  it("save sends the initial exact scoped token after a same-millisecond remote edit",async()=>{
    seedScoped(token);
    const host=await mountReader();
    await click(button(host,"第 1 段，已有1 条批注，点击摘录或写想法"));
    typeNote(host,"本机未保存","批注内容");
    remoteRewrite();
    await click(button(host,"保存修改"));
    expect(state.scopedSave).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({note:"本机未保存",kind:"annotation"}),
      {id:"22222222-2222-4222-8222-222222222222",timestamp:12,versionToken:token});
    expect((host.querySelector('textarea[aria-label="批注内容"]') as HTMLTextAreaElement).value).toBe("本机未保存");
    expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note).toBe("电脑新批注");
  });
  it("list edit and the deletion confirmation each keep their original scoped token",async()=>{
    seedScoped(token);
    const host=await mountReader();
    await openList(host);
    await click(button(host,"编辑这条批注"));
    typeNote(host,"本机列表输入","编辑这条批注的内容");
    remoteRewrite();
    await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存批注")??null);
    expect(state.scopedNote).toHaveBeenCalledWith(expect.anything(),"p1","22222222-2222-4222-8222-222222222222",12,"本机列表输入",token);
    expect((host.querySelector('textarea[aria-label="编辑这条批注的内容"]') as HTMLTextAreaElement).value).toBe("本机列表输入");
    await click(button(host,"删除这条摘录与想法"));
    await click(button(host,"删除摘录"));
    expect(state.scopedDelete).toHaveBeenCalledWith(expect.anything(),"p1","22222222-2222-4222-8222-222222222222",12,token);
    expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].scopedRecordVersion).toBe(changedToken);
  });
  it("switching directory/bookmark tabs preserves the editing draft; explicit cancel clears it", async () => {
    seedScoped(token);
    const host=await mountReader();
    await openList(host);
    await click(button(host,"编辑这条批注"));
    typeNote(host,"跨页签仍要保留的想法","编辑这条批注的内容");
    await click(button(host,"目录"));
    expect(host.querySelector('textarea[aria-label="编辑这条批注的内容"]')).toBeNull();
    await click(button(host,"摘录与想法，共 1 条"));
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("跨页签仍要保留的想法");
    await click(button(host,"书签")); await click(button(host,"摘录与想法，共 1 条"));
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("跨页签仍要保留的想法");
    await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="取消")??null);
    await click(button(host,"目录")); await click(button(host,"摘录与想法，共 1 条"));
    expect(host.querySelector('textarea[aria-label="编辑这条批注的内容"]')).toBeNull();
    expect(state.scopedNote).not.toHaveBeenCalled();
    expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note).toBe("旧批注");
  });
  it("a genuine completed list save after switching tabs clears only its identical draft, never newer typed input", async () => {
    seedScoped(token);
    const host=await mountReader();
    await openList(host); await click(button(host,"编辑这条批注"));
    typeNote(host,"提交前的内容","编辑这条批注的内容");
    let finish!: () => void;
    state.scopedNote.mockImplementationOnce(async () => {
      await new Promise<void>(resolve=>{finish=resolve;});
      state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"]={...state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"],note:"提交前的内容",scopedRecordVersion:changedToken};
    });
    const save=Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存批注")??null;
    await click(save);
    try {
      await click(button(host,"目录"));await click(button(host,"摘录与想法，共 1 条"));
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("提交前的内容");
      typeNote(host,"随后补充的新内容","编辑这条批注的内容");
      await act(async()=>finish());await flush();await flush();
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("随后补充的新内容");
      expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note).toBe("提交前的内容");
      await click(button(host,"目录"));await click(button(host,"摘录与想法，共 1 条"));
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("随后补充的新内容");
    } finally { finish(); }
  });
  it("a successful delayed save clears the exact retained draft after switching tabs and reopens the saved note", async () => {
    seedScoped(token); const host=await mountReader(); await openList(host); await click(button(host,"编辑这条批注"));
    typeNote(host,"实际成功保存的内容","编辑这条批注的内容");
    let finish!: () => void;
    state.scopedNote.mockImplementationOnce(async () => {
      await new Promise<void>(resolve=>{finish=resolve;});
      state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"]={...state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"],note:"实际成功保存的内容",scopedRecordVersion:changedToken};
    });
    await click(Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存批注")??null);
    try {
      await click(button(host,"目录")); await click(button(host,"摘录与想法，共 1 条"));
      await act(async()=>finish()); await flush(); await flush();
      expect(host.querySelector('textarea[aria-label="编辑这条批注的内容"]')).toBeNull();
      await click(button(host,"目录")); await click(button(host,"摘录与想法，共 1 条"));
      expect(host.querySelector('textarea[aria-label="编辑这条批注的内容"]')).toBeNull();
      await click(button(host,"编辑这条批注"));
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("实际成功保存的内容");
    } finally { finish(); }
  });
  it("the same chapter and annotation IDs from a new pairing never inherit the old tab's draft", async () => {
    seedScoped(token); const host=await mountReader(); await openList(host); await click(button(host,"编辑这条批注"));
    typeNote(host,"旧配对未保存输入","编辑这条批注的内容");
    await click(button(host,"目录"));
    const old=readerConnection.controller;
    readerConnection.controller=new AbortController();
    await act(async()=>old.abort());
    seedScoped(changedToken);
    state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note="新来源的实际记录";
    await refreshReader(host,1);
    const tab=button(host,"摘录与想法，共 1 条");
    if(!tab)await openList(host);else await click(tab);
    expect(host.querySelector('textarea[aria-label="编辑这条批注的内容"]')).toBeNull();
    await click(button(host,"编辑这条批注"));
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("新来源的实际记录");
    expect(state.scopedNote).not.toHaveBeenCalled();
    await click(button(host,"关闭摘录与想法"));
    const recovery = button(host,"复制旧来源未保存的批注输入");
    expect(recovery).not.toBeNull();
    await click(recovery); await flush();
    expect(state.clipboard).toHaveBeenCalledWith("旧配对未保存输入");
    expect(state.scopedNote).not.toHaveBeenCalled();
    await click(button(host,"放弃旧来源未保存的批注输入"));
    expect(button(host,"复制旧来源未保存的批注输入")).toBeNull();
    await openList(host);
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("新来源的实际记录");
  });
  it("a refreshed list record with a different exact token is read-only while the author's input remains", async () => {
    seedScoped(token);
    const host = await mountReader();
    await openList(host);
    await click(button(host,"编辑这条批注"));
    typeNote(host,"不能覆盖远端更新的本机想法","编辑这条批注的内容");
    remoteRewrite();
    await refreshReader(host,1);
    expect(host.textContent).toContain("原记录已更新，当前输入仍保留");
    const save = Array.from(host.querySelectorAll("button")).find(el=>el.textContent==="保存批注")??null;
    expect(save?.disabled).toBe(true);
    await click(save);
    expect(button(host,"复制未保存的批注输入")).not.toBeNull();
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="编辑这条批注的内容"]')?.value).toBe("不能覆盖远端更新的本机想法");
    expect(state.scopedNote).not.toHaveBeenCalled();
    expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note).toBe("电脑新批注");
  });
  it("paired paragraph session freezes its original destination while refreshing; removed record leaves recovery, never local fallback", async () => {
    seedScoped(token);
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条批注，点击摘录或写想法"));
    typeNote(host,"刷新时未保存的内容","批注内容");
    let release!: () => void;
    state.readGate = new Promise(resolve => { release = resolve; });
    try {
      await refreshReader(host, 1);
      expect(host.textContent).toContain("正在更新正文和摘录，当前输入仍保留");
      expect(host.textContent).not.toContain("只保存在这台手机，不自动绑定或同步");
      expect(button(host, "保存修改")?.disabled).toBe(true);
      expect(button(host, "删除这条摘录与想法")?.disabled).toBe(true);
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="批注内容"]')?.value).toBe("刷新时未保存的内容");
      state.scopedMap={p1:{c1:{}}};
      state.readGate=null; await act(async()=>release()); await flush(); await flush();
      expect(host.textContent).toContain("原记录已变化，当前输入仍保留");
      expect(button(host, "复制未保存内容")).not.toBeNull();
      expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="批注内容"]')?.value).toBe("刷新时未保存的内容");
      await click(button(host, "保存修改"));
      expect(state.scopedSave).not.toHaveBeenCalled();
      expect(state.saveCalls).toBe(0);
    } finally { state.readGate=null; release(); }
  });
    it("scoped row without an exact version refuses to write or delete",async()=>{
    seedScoped();
    const host=await mountReader();
    await click(button(host,"第 1 段，已有1 条批注，点击摘录或写想法"));
    typeNote(host,"不能覆盖旧值","批注内容");
    expect(button(host, "保存修改")?.disabled).toBe(true);
    expect(button(host, "删除这条摘录与想法")?.disabled).toBe(true);
    expect(host.textContent).toContain("记录版本无法核对，当前输入仍保留");
    await click(button(host,"保存修改"));
    await click(button(host,"删除这条摘录与想法"));
    expect(state.scopedSave).not.toHaveBeenCalled();
    expect(state.scopedDelete).not.toHaveBeenCalled();
    expect(host.querySelector('[role="dialog"][aria-label="删除摘录确认"]')).toBeNull();
    expect(state.scopedMap!.p1.c1["0|22222222-2222-4222-8222-222222222222"].note).toBe("旧批注");
  });
});

describe("划词摘录目标身份", () => {
  const first = { id: "first", sourceBinding: "paired-a", excerpt: "潮水", note: "旧批注", kind:"annotation" as const, savedAt: 1 };
  const second = { id: "second", sourceBinding: "paired-a", excerpt: "很远", note: "另一条", kind:"annotation" as const, savedAt: 2 };
  const chapter = { "0|first": first, "0|second": second };
  const paragraph = "潮水退到很远的地方。";

  it("不同选区只创建新的 scoped ID，不采用段落中任意既有记录", () => {
    expect(resolveReaderSelectionAnnotation(chapter, 0, paragraph, "地方", "paired-a", "annotation")).toEqual({ kind: "create", scoped: true });
    expect(resolveReaderSelectionAnnotation(chapter, 0, paragraph, "很远", "paired-a", "annotation")).toEqual({ kind: "edit", annotation: second });
    expect(first.note).toBe("旧批注");
    expect(second.note).toBe("另一条");
  });

  it("未核验来源不得改绑或创建第二条本机记录，旧单槽不同摘录转名单", () => {
    expect(resolveReaderSelectionAnnotation(chapter, 0, paragraph, "地方", null, "annotation")).toEqual({ kind: "choose" });
    expect(resolveReaderSelectionAnnotation(chapter, 0, paragraph, "很远", "paired-b", "annotation")).toEqual({ kind: "choose" });
    const legacy = { excerpt: "潮水", note: "本机旧记录", savedAt: 1 };
    expect(resolveReaderSelectionAnnotation({ "0": legacy }, 0, paragraph, "地方", "paired-a", "annotation")).toEqual({ kind: "choose" });
    expect(resolveReaderSelectionAnnotation({ "0": legacy }, 0, paragraph, "潮水", null, "annotation")).toEqual({ kind: "choose" });
  });

  it("单独 CR 使两种分段指向不同同文片段时，禁止选择写入任何一个记录", () => {
    const raw = "甲\r杜衡\n杜衡";
    const records = { "1|first": { ...first, excerpt: "杜衡" } };
    expect(resolveReaderSelectionAnnotation(records, 1, "杜衡", "杜衡", "paired-a", "annotation",
      {content:raw,paragraphIndex:1,mode:"reader"})).toEqual({kind:"repeat"});
    expect(resolveReaderSelectionAnnotation(records, 1, "杜衡", "杜衡", "paired-a", "annotation",
      {content:raw,paragraphIndex:1,mode:"editor"})).toEqual({kind:"repeat"});
  });

  it("重复文本或相同摘录的多个身份不能自动选第一条", () => {
    expect(resolveReaderSelectionAnnotation({}, 0, "潮水来了，潮水退了。", "潮水", "paired-a", "annotation")).toEqual({ kind: "repeat" });
    expect(resolveReaderSelectionAnnotation({ ...chapter, "0|third": { ...first, id: "third" } }, 0, paragraph, "潮水", "paired-a", "annotation")).toEqual({ kind: "choose" });
  });
it("same evidence typed excerpt and annotation coexist only as distinct verified records; no legacy or local-slot overwrite",()=>{
  const excerpt={...first,id:"e1",kind:"excerpt" as const,note:"摘录想法"};
  expect(resolveReaderSelectionAnnotation({"0|e1":excerpt},0,paragraph,"潮水","paired-a","annotation")).toEqual({kind:"create",scoped:true});
  expect(resolveReaderSelectionAnnotation({"0|e1":excerpt,"0|first":first},0,paragraph,"潮水","paired-a","excerpt")).toEqual({kind:"edit",annotation:excerpt});
  expect(resolveReaderSelectionAnnotation({"0|e1":excerpt,"0|first":first},0,paragraph,"潮水","paired-a","annotation")).toEqual({kind:"edit",annotation:first});
  expect(resolveReaderSelectionAnnotation({"0":{excerpt:"潮水",note:"历史原话",savedAt:1}},0,paragraph,"潮水","paired-a","excerpt")).toEqual({kind:"choose"});
  expect(resolveReaderSelectionAnnotation({"0":{excerpt:"潮水",note:"",kind:"excerpt",savedAt:1}},0,paragraph,"潮水",null,"annotation")).toEqual({kind:"choose"});
});

});

describe("阅读页摘录与想法（v1.7）", () => {
  it("单独 CR 跨端同文歧义保留批注、实际标为定位待核对并打开列表而非编辑", async () => {
    state.chapterOverride = "甲\r杜衡\n杜衡";
    state.annotations = { p1: { c1: { "1": { excerpt:"杜衡", note:"旧批注", savedAt:12 } } } };
    const host = await mountReader();
    expect(button(host, "编辑这段的批注：旧批注")).toBeNull();
    const paragraph = button(host,"第 2 段，已有1 条历史记录（类型推测） · 1 条原文定位待核对，点击摘录或写想法");
    await click(paragraph);
    const drawer = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(drawer.textContent).toContain("旧批注");
    expect(drawer.textContent).toContain("原段落暂无法核对");
    expect(button(drawer, "保存修改")).toBeNull();
    expect(state.saveCalls).toBe(0);
    expect(state.annotations.p1.c1["1"].note).toBe("旧批注");
  });

  it("点段落开新建面板：标题/副标题/原文快照；输入原地计数；写盘失败保面板保输入并提示；成功才关闭", async () => {
    const host = await mountReader();
    await click(button(host, "第 1 段，点击摘录或写想法"));
    const sheet = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain("摘录这一段");
    expect(sheet!.textContent).toContain("雾港纪事 · 第 1 章 · 第 1 段");
    expect(sheet!.textContent).toContain("潮水退到很远的地方。");
    expect(sheet!.textContent).toContain("0 / 500");

    typeNote(host, "潮声像在提醒她");
    expect(sheet!.textContent).toContain("7 / 500");
    // 按钮行顺序：保存摘录在左、取消在右
    const sheetButtons = Array.from(sheet!.querySelectorAll<HTMLButtonElement>("button")).map((item) =>
      item.getAttribute("aria-label"),
    );
    expect(sheetButtons.indexOf("保存摘录")).toBeLessThan(sheetButtons.indexOf("取消"));

    state.saveFails = true;
    await click(button(sheet!, "保存摘录"));
    expect(state.showToast).toHaveBeenLastCalledWith("本机存储不可用，摘录未保存", "danger", "top");
    const stillOpen = host.querySelector<HTMLTextAreaElement>(
      '[role="dialog"][aria-label="摘录与想法"] textarea[aria-label="想法"]',
    );
    expect(stillOpen).not.toBeNull();
    expect(stillOpen!.value).toBe("潮声像在提醒她");
    expect(state.annotations).toEqual({});

    state.saveFails = false;
    const beforeReadPermit = state.annotationPermitSignals.length;
    await click(button(sheet!, "保存摘录"));
    expect(state.annotationPermitSignals.slice(beforeReadPermit)).toEqual([readerConnection.controller.signal]);
    expect(state.showToast).toHaveBeenLastCalledWith("摘录已保存在本机");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();
    expect(state.annotations.p1.c1["0"].excerpt).toBe("潮水退到很远的地方。");
    expect(state.annotations.p1.c1["0"].note).toBe("潮声像在提醒她");
    // 保存后段落出现想法条，点它可重新编辑
    expect(state.annotations.p1.c1["0"].kind).toBe("excerpt");
    expect(button(host, "查看这段的摘录与批注：潮声像在提醒她")).not.toBeNull();
  });

  it("写入已提交但读回失败时关闭保存面板，保留真实记录并阻止重复写入", async () => {
    const host = await mountReader();
    await click(button(host, "第 1 段，点击摘录或写想法"));
    typeNote(host, "已提交但暂无法读回");
    state.readFails = true;
    await click(button(host, "保存摘录"));
    expect(state.saveCalls).toBe(1);
    expect(state.annotations.p1.c1["0"].note).toBe("已提交但暂无法读回");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"] textarea')).toBeNull();
    expect(state.showToast).toHaveBeenLastCalledWith("已保存在本机，暂无法读取记录，请重新读取", "warn", "top");
    await click(button(host, "第 1 段，点击摘录或写想法"));
    expect(state.saveCalls).toBe(1);
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"] textarea')).toBeNull();
  });

  it("删除已提交但读回失败时不恢复旧编辑面板或冒充未删除", async () => {
    state.annotations = { p1: { c1: { "0": { excerpt: "潮水退到很远的地方。", note: "旧想法", savedAt: 12 } } } };
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    await click(button(host, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    state.readFails = true;
    await click(button(confirm, "删除摘录"));
    expect(state.deleteCalls).toBe(1);
    expect(state.annotations).toEqual({});
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"] textarea')).toBeNull();
    expect(host.querySelector('[role="dialog"][aria-label="删除摘录确认"]')).toBeNull();
    expect(state.showToast).toHaveBeenLastCalledWith("已在本机删除，暂无法读取记录，请重新读取", "warn", "top");
  });

  it("已有摘录：标题摘录与想法 / 保存修改；删除二次确认取消回面板保留未保存输入，确认后删除并提示", async () => {
    state.annotations = {
      p1: {
        c1: {
          "0": { excerpt: "潮水退到很远的地方。", note: "旧想法", savedAt: Date.now() },
        },
      },
    };
    vi.clearAllMocks();
    state.showToast.mockReset();
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    const sheet = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(sheet.textContent).toContain("编辑历史记录");
    expect(sheet.textContent).toContain("3 / 500");
    expect(button(sheet, "保存修改")).not.toBeNull();
    typeNote(host,"改了但还没保存","历史附记");

    await click(button(sheet, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]');
    expect(confirm).not.toBeNull();
    expect(confirm!.textContent).toContain("删除这条摘录？");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();

    // 取消：回到面板，保留未保存的输入，原摘录仍在
    await click(button(confirm!, "保留"));
    const back = host.querySelector<HTMLTextAreaElement>(
      '[role="dialog"][aria-label="摘录与想法"] textarea[aria-label="历史附记"]',
    );
    expect(back).not.toBeNull();
    expect(back!.value).toBe("改了但还没保存");
    expect(state.annotations.p1.c1["0"].note).toBe("旧想法");

    // 再删除并确认
    await click(button(host, "删除这条摘录与想法"));
    const confirm2 = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    const beforeReadPermit = state.annotationPermitSignals.length;
    await click(button(confirm2, "删除摘录"));
    expect(state.annotationPermitSignals.slice(beforeReadPermit)).toEqual([readerConnection.controller.signal]);
    expect(state.showToast).toHaveBeenLastCalledWith("已删除摘录");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(state.annotations).toEqual({});
    expect(button(host, "编辑这段的批注：旧想法")).toBeNull();
  });

  it("写盘失败时删除提示失败且保留原摘录，不假装删除成功", async () => {
    state.annotations = {
      p1: {
        c1: {
          "0": { excerpt: "潮水退到很远的地方。", note: "旧想法", savedAt: Date.now() },
        },
      },
    };
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    await click(button(host, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    state.deleteFails = true;
    await click(button(confirm, "删除摘录"));
    expect(state.showToast).toHaveBeenLastCalledWith("本机存储不可用，未能删除摘录", "danger", "top");
    expect(state.annotations.p1.c1["0"].note).toBe("旧想法");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).not.toBeNull();
  });

  it("原文变化后点同一段不能把仍保留的旧摘录与想法作为空白新建覆盖", async () => {
    state.annotations = { p1: { c1: { "0": { excerpt: "不同版本的旧原文", note: "必须保留的旧想法", savedAt: 12 } } } };
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测） · 1 条原文定位待核对，点击摘录或写想法"));
    const list = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]');
    expect(list).not.toBeNull();
    expect(list!.textContent).toContain("必须保留的旧想法");
    expect(list!.textContent).toContain("原段落已变化");
    expect(button(list!, "保存摘录")).toBeNull();
    expect(state.saveCalls).toBe(0);
    expect(state.annotations.p1.c1["0"].note).toBe("必须保留的旧想法");
  });

  it("摘录首次读取失败不能误当空列表新建覆盖，重新点击可读取原笔记", async () => {
    state.annotations = { p1: { c1: { "0": { excerpt: "潮水退到很远的地方。", note: "磁盘上的原笔记", savedAt: 12 } } } };
    state.readFails = true;
    const host = await mountReader();
    await click(button(host, "第 1 段，点击摘录或写想法"));
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();
    expect(state.showToast).toHaveBeenLastCalledWith("本机摘录读取失败，请重新点击重试", "danger", "top");
    expect(state.saveCalls).toBe(0);
    state.readFails = false;
    await click(button(host, "第 1 段，点击摘录或写想法"));
    // 重新读回时若需用户再次打开，不能使用上次失败的空数据。
    if (!host.querySelector('[role="dialog"][aria-label="摘录与想法"] textarea')) {
      await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    }
    expect(button(host, "保存修改")).not.toBeNull();
    expect((host.querySelector('textarea[aria-label="历史附记"]') as HTMLTextAreaElement).value).toBe("磁盘上的原笔记");
  });

  it("本机保存未完成时持有当前输入并阻止重复提交或关闭，失败后仍能重试", async () => {
    const host = await mountReader();
    await click(button(host, "第 1 段，点击摘录或写想法"));
    typeNote(host, "等待保存的想法");
    let release!: () => void;
    state.saveGate = new Promise<void>((resolve) => { release = resolve; });
    state.saveFails = true;
    await click(button(host, "保存摘录"));
    const sheet = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(sheet).not.toBeNull();
    expect(sheet.textContent).toContain("保存中");
    expect((sheet.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement).readOnly).toBe(true);
    expect(button(sheet, "保存中")!.disabled).toBe(true);
    expect(button(sheet, "取消")!.disabled).toBe(true);
    expect(button(sheet, "关闭摘录与想法")!.disabled).toBe(true);
    expect(state.saveCalls).toBe(1);
    await act(async () => { release(); });
    await flush();
    expect((sheet.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement).value).toBe("等待保存的想法");
    expect(button(sheet, "保存摘录")!.disabled).toBe(false);
    expect(state.showToast).toHaveBeenLastCalledWith("本机存储不可用，摘录未保存", "danger", "top");
    state.saveGate = null;
    state.saveFails = false;
    await click(button(sheet, "保存摘录"));
    expect(state.saveCalls).toBe(2);
    expect(state.annotations.p1.c1["0"].note).toBe("等待保存的想法");
  });

  it("二次删除取消时保留未保存的按句裁剪和想法，不恢复为旧摘录", async () => {
    state.annotations = { p1: { c1: { "0": { excerpt: "潮水退到很远的地方。", note: "旧想法", savedAt: 12 } } } };
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    typeNote(host,"正在编辑","历史附记");
    await click(button(host, "第 1 句，已选，点击取消摘录"));
    expect(button(host, "第 1 句，未选，点击恢复摘录")).not.toBeNull();
    await click(button(host, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    await click(button(confirm, "保留"));
    expect(button(host, "第 1 句，未选，点击恢复摘录")).not.toBeNull();
    expect((host.querySelector('textarea[aria-label="历史附记"]') as HTMLTextAreaElement).value).toBe("正在编辑");
    expect(state.annotations.p1.c1["0"].note).toBe("旧想法");
  });

  it("同步正文版本更新时不能把旧面板中的摘录覆盖到改变后的同序号段落", async () => {
    state.annotations = { p1: { c1: { "0": { excerpt: "潮水退到很远的地方。", note: "原笔记", savedAt: 12 } } } };
    const host = await mountReader();
    await click(button(host, "第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
    typeNote(host,"用户尚未保存的新笔记","历史附记");
    state.chapterOverride = "同步后的完全不同正文。\n\n第二段正文。";
    await act(async () => {
      mounted.at(-1)!.root.render(React.createElement(NovelReaderScreen, {
        projectId: "p1", initialChapterId: "c1", version: 1, nav: { back: vi.fn() } as never,
      }));
    });
    await flush();
    expect(host.textContent).toContain("同步后的完全不同正文。");
    expect(button(host, "保存修改")?.disabled).toBe(true);
    expect(host.textContent).toContain("原文或来源已变化，当前输入仍保留");
    expect(button(host, "复制未保存内容")).not.toBeNull();
    await click(button(host, "保存修改"));
    expect(state.saveCalls).toBe(0);
    expect((host.querySelector('textarea[aria-label="历史附记"]') as HTMLTextAreaElement).value).toBe("用户尚未保存的新笔记");
    expect(state.annotations.p1.c1["0"].note).toBe("原笔记");
  });

  it("切换真实读取来源立即脱离旧段落，未保存批注仍能单独复制而不会填入新正文", async () => {
    const host = await mountReader();
    await click(button(host,"第 1 段，点击摘录或写想法"));
    typeNote(host,"旧来源刚输入的意见");
    const old = readerConnection.controller;
    readerConnection.controller = new AbortController();
    await act(async () => old.abort());
    expect(host.textContent).toContain("阅读来源已变化");
    expect(host.querySelector('textarea[aria-label="想法"]')).toBeNull();
    expect(button(host,"复制旧来源未保存的批注输入")).not.toBeNull();
    state.chapterOverride="新来源真正的正文。";
    await refreshReader(host,1);
    expect(host.textContent).toContain("新来源真正的正文。");
    await click(button(host,"复制旧来源未保存的批注输入"));
    expect(state.clipboard).toHaveBeenCalledWith("旧来源刚输入的意见");
    await click(button(host,"第 1 段，点击摘录或写想法"));
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="想法"]')?.value).toBe("");
    expect(state.saveCalls).toBe(0); expect(state.scopedSave).not.toHaveBeenCalled();
  });

  it("重新划词期间正文被同步修改，保留原未保存输入并禁止在新正文写入", async () => {
    const host = await mountReader();
    await click(button(host, "第 1 段，点击摘录或写想法"));
    typeNote(host, "划词调整时不应该丢失的内容");
    await click(button(host, "自由划词"));
    await click(button(host, "重新划词"));
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();
    state.chapterOverride = "桌面端此时已修改正文。\n\n第二段正文。";
    await refreshReader(host, 1);
    expect(host.textContent).toContain("原文或来源已变化，当前输入仍保留");
    expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="想法"]')?.value).toBe("划词调整时不应该丢失的内容");
    expect(button(host, "保存摘录")?.disabled).toBe(true);
    expect(state.saveCalls).toBe(0);
  });

    it("其他章节草稿查询失败时仍显示已读到的本机摘录，不用空态冒充丢失", async () => {
    state.annotations = { p1: {
      c1: { "0": { excerpt: "潮水退到很远的地方。", note: "当前章笔记", savedAt: 12 } },
      c2: { "0": { excerpt: "第二章的第一段。", note: "另一章笔记", savedAt: 13 } },
    } };
    const host = await mountReader();
    state.draftReadFails = true;
    await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
    await click(button(host, "摘录与想法，共 2 条"));
    const list = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(list.textContent).toContain("当前章笔记");
    expect(list.textContent).toContain("另一章笔记");
    expect(list.textContent).not.toContain("还没有摘录或想法");
    const unverified = button(list, "定位到第 1 段旧记录（推测批注），原段落暂无法核对");
    expect(unverified).not.toBeNull();
    await click(unverified);
    expect(state.showToast).toHaveBeenLastCalledWith("原段落暂无法核对，摘录仍保留在列表", "info", "top");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).not.toBeNull();
    await click(button(list, "导出摘录与想法"));
    const exported = host.querySelector('[role="dialog"][aria-label="导出摘录与想法"]')!;
    expect(exported.textContent).toContain("原段落暂无法核对");
    expect(exported.textContent).not.toContain("原段落已变化");
    expect(exported.textContent).toContain("另一章笔记");
    expect(state.annotations.p1.c2["0"].note).toBe("另一章笔记");
  });

  it("书签读取失败不能覆盖现有62%位置，主动重读恢复真实书签", async () => {
    const old = { bookId: "p1", chapterId: "c1", percent: 0.62, savedAt: 12 };
    state.bookmarks = { p1: { c1: old } };
    state.bookmarkReadFails = true;
    const host = await mountReader();
    // 走用户真实底部入口：旧实现显示加入，保护后显示重读。读取失败期间不允许写盘。
    await click(button(host, "重新读取本机书签") ?? button(host, "加入书签"));
    expect(state.bookmarks.p1.c1).toEqual(old);
    expect(state.bookmarkSaveCalls).toBe(0);
    expect(state.bookmarkDeleteCalls).toBe(0);
    expect(button(host, "加入书签")).toBeNull();
    expect(button(host, "移出书签")).toBeNull();
    await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
    await click(button(host, "书签"));
    const drawer = host.querySelector<HTMLElement>('[role="dialog"][aria-label="书签与章节标记"]')!;
    expect(drawer.textContent).toContain("本机书签读取失败");
    expect(drawer.textContent).not.toContain("还没有书签");
    state.bookmarkReadFails = false;
    await click(button(drawer, "重新读取本机书签"));
    expect(drawer.textContent).toContain("位置 62%");
    expect(button(host, "移出书签")).not.toBeNull();
    expect(state.bookmarks.p1.c1).toEqual(old);
    expect(state.bookmarkSaveCalls).toBe(0);
    expect(state.bookmarkDeleteCalls).toBe(0);
  });

  it("带内联编辑的摘录Tab使用已有键盘避让，保存动作无需先点一次收起键盘", async () => {
    const host = await mountReader();
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    const toc=host.querySelector<HTMLElement>('[role="dialog"][aria-label="章节目录"]')!;
    expect(toc.getAttribute("data-keyboard-aware")).toBe("false");
    await click(button(host,"摘录与想法"));
    const drawer=host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(drawer.getAttribute("data-keyboard-aware")).toBe("true");
    expect(drawer.querySelector('[data-keyboard-taps="handled"][data-keyboard-dismiss="on-drag"]')).not.toBeNull();
    await click(button(host,"书签"));
    expect(host.querySelector('[role="dialog"][aria-label="书签与章节标记"]')?.getAttribute("data-keyboard-aware")).toBe("false");
  });

  it("导出复制期间不允许重复复制或启动分享，真实完成后两动作使用同一份显示快照", async () => {
    state.annotations={p1:{c1:{"0":{excerpt:"潮水退到很远的地方。",note:"测试批注",savedAt:12}}}};
    const host=await mountReader();await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"摘录与想法，共 1 条"));await click(button(host,"导出摘录与想法"));
    const dialog=host.querySelector<HTMLElement>('[role="dialog"][aria-label="导出摘录与想法"]')!;
    expect(dialog).not.toBeNull();const preview=Array.from(dialog.querySelectorAll("span")).find(el=>el.textContent?.startsWith("# 《"))?.textContent;
    expect(preview).toContain("测试批注");
    let finish!:()=>void;state.clipboard.mockImplementationOnce(()=>new Promise<void>(resolve=>{finish=resolve;}));
    const oldCopy=state.exportPress.get("复制 Markdown"),oldShare=state.exportPress.get("系统分享");
    await click(button(dialog,"复制 Markdown"));
    try {
      expect(button(dialog,"复制 Markdown")?.disabled).toBe(true);
      expect(button(dialog,"系统分享")?.disabled).toBe(true);
      await act(async()=>{oldCopy?.();oldShare?.();});await flush();
      expect(state.clipboard).toHaveBeenCalledWith(preview);expect(state.clipboard).toHaveBeenCalledOnce();expect(state.share).not.toHaveBeenCalled();
      await act(async()=>finish());await flush();
      expect(button(dialog,"系统分享")?.disabled).toBe(false);
      await click(button(dialog,"系统分享"));
      expect(state.share).toHaveBeenCalledWith(preview,expect.stringContaining("摘录与想法"));
      expect(state.share).toHaveBeenCalledOnce();
    } finally {finish();}
  });

  it("换配对后旧导出预览关闭，晚到的复制/分享事件不能导出旧来源", async () => {
    state.annotations={p1:{c1:{"0":{excerpt:"潮水退到很远的地方。",note:"旧来源预览",savedAt:12}}}};
    const host=await mountReader();await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"摘录与想法，共 1 条"));await click(button(host,"导出摘录与想法"));
    const oldCopy=state.exportPress.get("复制 Markdown"),oldShare=state.exportPress.get("系统分享");
    expect(oldCopy).toBeDefined();expect(oldShare).toBeDefined();
    const old=readerConnection.controller;readerConnection.controller=new AbortController();
    await act(async()=>old.abort());await refreshReader(host,1);
    expect(host.querySelector('[role="dialog"][aria-label="导出摘录与想法"]')).toBeNull();
    await act(async()=>{oldCopy?.();oldShare?.();});await flush();
    expect(state.clipboard).not.toHaveBeenCalled();expect(state.share).not.toHaveBeenCalled();
  });

  it("旧书签点击回调不能跨实时刷新跳入旧位置；最新记录仍可正常定位", async () => {
    state.bookmarks={p1:{c2:{bookId:"p1",chapterId:"c2",percent:0.37,savedAt:12}}};
    const host=await mountReader();
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"书签，共 1 个"));
    const stale=state.bookmarkRowPress.get("跳回第 2 章 靠岸，位置 37%");
    expect(stale).toBeDefined();
    state.bookmarks.p1.c2={...state.bookmarks.p1.c2,percent:0.62,savedAt:13};
    await refreshReader(host,1);
    const current=button(host,"跳回第 2 章 靠岸，位置 62%");
    expect(current).not.toBeNull();
    await act(async()=>stale?.());await flush();
    expect(host.querySelector('[role="dialog"][aria-label="书签与章节标记"]')).not.toBeNull();
    expect(host.textContent).toContain("潮水退到很远的地方。");
    expect(host.textContent).not.toContain("第二章的第一段。");
    await click(current);await flush();
    expect(host.textContent).toContain("第二章的第一段。");
    expect(host.querySelector('[role="dialog"][aria-label="书签与章节标记"]')).toBeNull();
  });

  it("换配对前的书签事件即使章节ID和百分比相同也不可复用于新来源", async () => {
    state.bookmarks={p1:{c2:{bookId:"p1",chapterId:"c2",percent:0.37,savedAt:12}}};
    const host=await mountReader();
    await click(host.querySelector('button[aria-label^="打开目录"]'));
    await click(button(host,"书签，共 1 个"));
    const oldPress=state.bookmarkRowPress.get("跳回第 2 章 靠岸，位置 37%");
    expect(oldPress).toBeDefined();
    const old=readerConnection.controller;readerConnection.controller=new AbortController();
    await act(async()=>old.abort());await refreshReader(host,1);
    await act(async()=>oldPress?.());await flush();
    expect(host.textContent).not.toContain("第二章的第一段。");
    expect(state.bookmarkSaveCalls).toBe(0);expect(state.bookmarkDeleteCalls).toBe(0);
  });

  it("慢存储加入书签时禁止第二次写入，失败后明确可重试", async () => {
    const host = await mountReader();
    let release!: () => void;
    state.bookmarkGate = new Promise<void>((resolve) => { release = resolve; });
    state.bookmarkSaveFails = true;
    try {
      await click(button(host, "加入书签"));
      expect(state.bookmarkSaveCalls).toBe(1);
      const busy = button(host, "正在保存书签") ?? button(host, "加入书签");
      expect(busy).not.toBeNull();
      await click(busy);
      expect(state.bookmarkSaveCalls).toBe(1);
      expect(busy!.disabled).toBe(true);
      expect(button(host, "正在保存书签")).not.toBeNull();
      expect(state.bookmarks).toEqual({});
    } finally {
      await act(async () => { release(); });
      await flush();
    }
    expect(button(host, "加入书签")).not.toBeNull();
    expect(state.showToast.mock.calls.at(-1)?.[0]).toContain("未能保存书签");
    state.bookmarkGate = null;
    state.bookmarkSaveFails = false;
    await click(button(host, "加入书签"));
    expect(state.bookmarkSaveCalls).toBe(2);
    expect(button(host, "移出书签")).not.toBeNull();
  });

  it("慢存储移出书签时禁止第二次删除，失败后保留旧位置可重试", async () => {
    const old = { bookId: "p1", chapterId: "c1", percent: 0.62, savedAt: 12 };
    state.bookmarks = { p1: { c1: old } };
    const host = await mountReader();
    let release!: () => void;
    state.bookmarkGate = new Promise<void>((resolve) => { release = resolve; });
    state.bookmarkDeleteFails = true;
    try {
      await click(button(host, "移出书签"));
      expect(state.bookmarkDeleteCalls).toBe(1);
      const busy = button(host, "正在移除书签") ?? button(host, "移出书签");
      expect(busy).not.toBeNull();
      await click(busy);
      expect(state.bookmarkDeleteCalls).toBe(1);
      expect(busy!.disabled).toBe(true);
      expect(button(host, "正在移除书签")).not.toBeNull();
      expect(state.bookmarks.p1.c1).toEqual(old);
    } finally {
      await act(async () => { release(); });
      await flush();
    }
    expect(state.bookmarks.p1.c1).toEqual(old);
    expect(button(host, "移出书签")).not.toBeNull();
    expect(state.showToast.mock.calls.at(-1)?.[0]).toContain("未能移除书签");
    state.bookmarkGate = null;
    state.bookmarkDeleteFails = false;
    await click(button(host, "移出书签"));
    expect(state.bookmarkDeleteCalls).toBe(2);
    expect(state.bookmarks.p1?.c1).toBeUndefined();
    expect(button(host, "加入书签")).not.toBeNull();
  });

  it("目录抽屉：目录 / 摘录与想法页签、数量徽标、stale 不误跳只提示、其余条目定位并关抽屉", async () => {
    state.annotations = {
      p1: {
        c1: { "0": { excerpt: "潮水退到很远的地方。", note: "本机想法", savedAt: Date.now() } },
        // 草稿/正文变化后原段落不匹配：stale
        c2: { "1": { excerpt: "被改掉的旧段落", note: "对岸的灯", savedAt: Date.now() } },
      },
    };
    const host = await mountReader();
    await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
    const drawer = host.querySelector<HTMLElement>('[role="dialog"][aria-label="章节目录"]');
    expect(drawer).not.toBeNull();
    // 默认目录页签
    expect(button(drawer!, "目录")!.getAttribute("aria-selected")).toBe("true");
    const notesTab = button(drawer!, "摘录与想法，共 2 条");
    expect(notesTab).not.toBeNull();
    expect(notesTab!.textContent).toContain("2");

    await click(notesTab);
    const notesDrawer = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(notesDrawer).not.toBeNull();
    expect(notesDrawer.textContent).toContain("第 1 章 · 起雾");
    expect(notesDrawer.textContent).toContain("潮水退到很远的地方。");
    expect(notesDrawer.textContent).toContain("本机想法");
    expect(notesDrawer.textContent).toContain("第 2 章 · 靠岸");
    expect(notesDrawer.textContent).toContain("被改掉的旧段落");
    expect(notesDrawer.textContent).toContain("原段落已变化");

    // stale 条目：toast 提示且不关闭抽屉、不切章
    await click(button(notesDrawer, "定位到第 2 段旧记录（推测批注），原段落已变化"));
    expect(state.showToast).toHaveBeenLastCalledWith("原段落已变化，摘录仍保留在列表", "info", "top");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).not.toBeNull();
    expect(host.textContent).not.toContain("第二章的第一段。");

    // 列表删除：二次确认，取消保留条目
    await click(button(notesDrawer, "删除这条摘录与想法", 0));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    expect(confirm.textContent).toContain("删除这条摘录？");
    await click(button(confirm, "保留"));
    expect(state.annotations.p1.c1["0"]).toBeDefined();
    const listAgain = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(listAgain.textContent).toContain("潮水退到很远的地方。");

    // 非 stale 条目（同章）：定位后关闭抽屉
    await click(button(listAgain, "定位到第 1 段旧记录（推测批注）"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});
it("本机空槽在面板打开后被并发创建，保存携带null且保留用户输入、新记录",async()=>{
  const host=await mountReader();
  await click(button(host,"第 1 段，点击摘录或写想法"));
  typeNote(host,"我的未保存想法");
  const concurrent={excerpt:"潮水退到很远的地方。",note:"并发记录",savedAt:17,hidden:"other-data"};
  state.annotations={p1:{c1:{"0":concurrent}}};
  const sheet=host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
  await click(button(sheet,"保存摘录"));
  expect(state.lastExpected).toBeNull();
  expect(state.annotations.p1.c1["0"]).toEqual(concurrent);
  expect(sheet.querySelector<HTMLTextAreaElement>('textarea[aria-label="想法"]')!.value).toBe("我的未保存想法");
  expect(state.showToast).toHaveBeenLastCalledWith("本机此段摘录已变化，当前输入仍保留，请重新核对旧摘录","warn","top");
});

it("相同可见字段但隐藏原始字段改变，旧版编辑和旧确认删除不能覆盖并发记录",async()=>{
  const original={excerpt:"潮水退到很远的地方。",note:"已有想法",savedAt:12,hidden:"v1"};
  state.annotations={p1:{c1:{"0":original}}};
  const host=await mountReader();
  await click(button(host,"第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
  typeNote(host,"尚未保存","历史附记");
  const concurrent={...original,hidden:"v2"};
  state.annotations={p1:{c1:{"0":concurrent}}};
  await click(button(host,"保存修改"));
  expect(state.lastExpected).toBe(localAnnotationRecordVersion(original));
  expect(state.annotations.p1.c1["0"]).toEqual(concurrent);
  await click(button(host,"删除这条摘录与想法"));
  const confirmation=host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
  await click(button(confirmation,"删除摘录"));
  expect(state.lastExpected).toBe(localAnnotationRecordVersion(original));
  expect(state.annotations.p1.c1["0"]).toEqual(concurrent);
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="历史附记"]')!.value).toBe("尚未保存");
  expect(state.showToast).toHaveBeenLastCalledWith("本机此段摘录已变化，未删除，请重新核对","warn","top");
});

it("Reader reads legacy and paired annotation snapshots under the exact book, including save readback", async () => {
  const other = { excerpt: "另一本的记录", note: "必须保留", savedAt: 12 };
  state.annotations = { p2: { c1: { "0": other } } };
  const host = await mountReader();
  expect(state.annotationReadProjects).toContain("p1");
  expect(state.legacyReadProjects).toContainEqual(["p1"]);
  await click(button(host, "第 1 段，点击摘录或写想法"));
  typeNote(host, "本作品新批注");
  await click(button(host, "保存摘录"));
  expect(state.saveCalls).toBe(1);
  expect(state.annotations.p2.c1["0"]).toEqual(other);
  expect(state.annotationReadProjects.length).toBeGreaterThanOrEqual(2);
  expect(state.annotationReadProjects.every(project => project === "p1")).toBe(true);
  expect(state.legacyReadProjects.every(projects => projects?.length === 1 && projects[0] === "p1")).toBe(true);
});

it("已有本机条目读取时没有版本证据，保存和删除拒绝blind写入",async()=>{
  const original={excerpt:"潮水退到很远的地方。",note:"原记录",savedAt:12};
  state.annotations={p1:{c1:{"0":original}}};state.readVersion=false;
  const host=await mountReader();
  await click(button(host,"第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
  typeNote(host,"尚未保存","历史附记");
  await click(button(host,"保存修改"));
  expect(state.saveCalls).toBe(0);
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="历史附记"]')!.value).toBe("尚未保存");
  expect(button(host,"删除这条摘录与想法")?.disabled).toBe(true);
  await click(button(host,"删除这条摘录与想法"));
  expect(host.querySelector('[role="dialog"][aria-label="删除摘录确认"]')).toBeNull();
  expect(host.textContent).toContain("记录版本无法核对，当前输入仍保留");
  expect(state.deleteCalls).toBe(0);
  expect(state.annotations.p1.c1["0"]).toEqual(original);
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="历史附记"]')!.value).toBe("尚未保存");
});

it("旧底部加入书签携带null，不覆盖随后创建的同章书签",async()=>{
  const host=await mountReader();
  const other={bookId:"p1",chapterId:"c1",percent:0.8,savedAt:8};
  state.bookmarks={p1:{c1:other}};
  await click(button(host,"加入书签"));
  expect(state.bookmarkExpected).toBeNull();
  expect(state.bookmarks.p1.c1).toEqual(other);
  expect(state.showToast).toHaveBeenLastCalledWith("本机书签已变化，未修改，请重新核对","warn","top");
  expect(button(host,"移出书签")).not.toBeNull();
});

it("旧底部移除和旧列表确认均防止误删已改动或隐藏字段变化的原始书签",async()=>{
  const old={bookId:"p1",chapterId:"c1",percent:0.25,savedAt:12,future:"old"};
  state.bookmarks={p1:{c1:old}};
  const host=await mountReader();
  const hidden={...old,future:"new"};
  state.bookmarks={p1:{c1:hidden}};
  await click(button(host,"移出书签"));
  expect(state.bookmarkExpected).toBe(localBookmarkRecordVersion(old));
  expect(state.bookmarks.p1.c1).toEqual(hidden);
  await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
  await click(button(host,"书签，共 1 个"));
  const drawer=host.querySelector<HTMLElement>('[role="dialog"][aria-label="书签与章节标记"]')!;
  await click(button(drawer,"删除这条书签"));
  const other={...hidden,percent:0.82,savedAt:13};
  state.bookmarks={p1:{c1:other}};
  const confirm=host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除书签确认"]')!;
  await click(button(confirm,"删除书签"));
  expect(state.bookmarkExpected).toBe(localBookmarkRecordVersion(hidden));
  expect(state.bookmarks.p1.c1).toEqual(other);
  expect(state.showToast).toHaveBeenLastCalledWith("本机书签已变化，未删除，请重新核对","warn","top");
  expect(host.querySelector('[role="dialog"][aria-label="书签与章节标记"]')).not.toBeNull();
});

it("已有书签缺失版本证据时，底部和列表拒绝写入",async()=>{
  const old={bookId:"p1",chapterId:"c1",percent:0.62,savedAt:12};
  state.bookmarks={p1:{c1:old}};state.bookmarkReadVersion=false;
  const host=await mountReader();
  await click(button(host,"移出书签"));
  expect(state.bookmarkDeleteCalls).toBe(0);
  expect(state.bookmarks.p1.c1).toEqual(old);
  await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
  await click(button(host,"书签，共 1 个"));
  const drawer=host.querySelector<HTMLElement>('[role="dialog"][aria-label="书签与章节标记"]')!;
  await click(button(drawer,"删除这条书签"));
  expect(host.querySelector('[role="dialog"][aria-label="删除书签确认"]')).toBeNull();
  expect(state.bookmarkDeleteCalls).toBe(0);
});
it("旧章本机书签合法提交完成后，新章仅重新读取真实数据，不发布旧章成功提示或误选中新章",async()=>{
  const host=await mountReader();
  let release!:()=>void;
  state.bookmarkGate=new Promise<void>(resolve=>{release=resolve});
  await click(button(host,"加入书签"));
  expect(state.bookmarkSaveCalls).toBe(1);
  await click(button(host,"下一章"));
  await flush();
  expect(host.textContent).toContain("靠岸");
  expect(state.bookmarks).toEqual({});
  const beforeReads=state.bookmarkReadCalls;
  state.showToast.mockClear();
  await act(async()=>release());await flush();await flush();
  expect(state.bookmarks.p1.c1).toMatchObject({chapterId:"c1"});
  expect(state.bookmarks.p1.c2).toBeUndefined();
  expect(button(host,"加入书签")).not.toBeNull();
  expect(state.showToast).not.toHaveBeenCalledWith("已添加书签");
  expect(state.bookmarkReadCalls).toBeGreaterThan(beforeReads);
});

it("已知真实全KV CAS冲突文案按并发变更处理，非通用存储不可用且保留书签",async()=>{
  const old={bookId:"p1",chapterId:"c1",percent:0.62,savedAt:12};
  state.bookmarks={p1:{c1:old}};
  const host=await mountReader();
  state.bookmarkRawCasError="该位置的本机书签已被其他操作更新，请重新核对后保存";
  await click(button(host,"移出书签"));
  expect(state.bookmarks.p1.c1).toEqual(old);
  expect(state.showToast).toHaveBeenLastCalledWith("本机书签已变化，未修改，请重新核对","warn","top");
  expect(button(host,"移出书签")).not.toBeNull();
  // Retry budget exhaustion has the other explicit CAS-specific message.
  state.bookmarkRawCasError="本机书签正在被其他操作更新，请重试；未覆盖已有数据";
  await click(host.querySelector<HTMLElement>('button[aria-label^="打开目录"]'));
  await click(button(host,"书签，共 1 个"));
  const drawer=host.querySelector<HTMLElement>('[role="dialog"][aria-label="书签与章节标记"]')!;
  await click(button(drawer,"删除这条书签"));
  const confirm=host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除书签确认"]')!;
  await click(button(confirm,"删除书签"));
  expect(state.bookmarks.p1.c1).toEqual(old);
  expect(state.showToast).toHaveBeenLastCalledWith("本机书签已变化，未删除，请重新核对","warn","top");
  expect(host.querySelector('[role="dialog"][aria-label="书签与章节标记"]')).not.toBeNull();
});
// Real Reader callback chain; native text layout itself is intentionally not simulated.
async function chooseRange(kind:NovelAnnotationKind,start=0,end=2){
  const initial=state.paragraphCallbacks.get(0)!;
  expect(initial).toBeDefined();
  await act(async()=>initial.onSelectionChange({start,end},true));await flush();
  const selected=state.paragraphCallbacks.get(0)!;
  await act(async()=>kind==="annotation"?selected.onAnnotateSelection?.(start,end):selected.onExtractSelection(start,end));await flush();
}
it("real Reader local creation and re-selection persist explicit kind, not note contents or the second menu verb",async()=>{
  const host=await mountReader();await chooseRange("excerpt");
  expect(button(host,"保存摘录")).not.toBeNull();typeNote(host,"摘录也能写想法");
  await click(button(host,"重新划词"));
  const selected=state.paragraphCallbacks.get(0)!;
  await act(async()=>selected.onAnnotateSelection?.(0,2));await flush();
  expect(button(host,"保存摘录")).not.toBeNull();expect(button(host,"保存批注")).toBeNull();
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="想法"]')?.value).toBe("摘录也能写想法");
  await click(button(host,"保存摘录"));
  expect(state.annotations.p1.c1["0"]).toMatchObject({kind:"excerpt",note:"摘录也能写想法",excerpt:"潮水"});
  expect(button(host,"第 1 段，已有1 条摘录，点击摘录或写想法")).not.toBeNull();
  expect(state.saveCalls).toBe(1);
});
it("real Reader paired annotation and excerpt on same evidence keep separate exact IDs and await kind-capable host without losing local data",async()=>{
  state.scopedMap={p1:{c1:{}}};const host=await mountReader();
  const save=async(_permit:unknown,input:unknown,expected:unknown)=>{
    expect(expected).toBeNull();
    const value=input as {kind:NovelAnnotationKind;excerpt:string;note:string;timestamp:number};
    const id=value.kind==="excerpt"?"eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    state.scopedMap!.p1.c1[`0|${id}`]={id,sourceBinding:"fixture-binding",scopedRecordVersion:(id==="eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"?"e":"a").repeat(64),kind:value.kind,excerpt:value.excerpt,note:value.note,savedAt:value.timestamp,syncState:"pending",kindDelivery:"waiting-capability"};
    return id;
  };
  state.scopedSave.mockImplementationOnce(save).mockImplementationOnce(save);
  await chooseRange("annotation");
  await click(button(host,"保存批注"));expect(state.scopedSave).not.toHaveBeenCalled();
  typeNote(host,"明确批注意见","批注内容");await click(button(host,"保存批注"));
  expect(state.scopedSave).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({kind:"annotation",excerpt:"潮水",note:"明确批注意见"}),null);
  await chooseRange("excerpt");typeNote(host,"摘录附记");await click(button(host,"保存摘录"));
  expect(state.scopedSave).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({kind:"excerpt",excerpt:"潮水",note:"摘录附记"}),null);
  expect(Object.keys(state.scopedMap!.p1.c1).sort()).toEqual(["0|aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","0|eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"]);
  expect(state.scopedMap!.p1.c1["0|aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"].note).toBe("明确批注意见");expect(state.scopedMap!.p1.c1["0|eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"].note).toBe("摘录附记");
  expect(button(host,"第 1 段，已有1 条摘录 · 1 条批注，点击摘录或写想法")).not.toBeNull();
  await click(host.querySelector('button[aria-label^="打开目录"]'));await click(button(host,"摘录与想法，共 2 条"));
  expect(host.textContent).toContain("等待电脑支持类型同步");expect(host.textContent).not.toContain("已同步");
});
it("legacy record ordinary editing preserves field absence; actual inline confirmation sets kind explicitly",async()=>{
  state.annotations={p1:{c1:{"0":{excerpt:"潮水退到很远的地方。",note:"旧作者原话",savedAt:12}}}};
  const host=await mountReader();await click(button(host,"第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
  expect(host.textContent).toContain("旧记录（推测批注）");
  typeNote(host,"补充历史原话","历史附记");await click(button(host,"保存修改"));
  expect(state.annotations.p1.c1["0"]).not.toHaveProperty("kind");
  expect(state.annotations.p1.c1["0"].note).toBe("补充历史原话");
  await click(button(host,"第 1 段，已有1 条历史记录（类型推测），点击摘录或写想法"));
  await click(button(host,"确认摘录"));expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="想法"]')?.value).toBe("补充历史原话");
  await click(button(host,"保存修改"));expect(state.annotations.p1.c1["0"]).toMatchObject({kind:"excerpt",note:"补充历史原话"});
});
