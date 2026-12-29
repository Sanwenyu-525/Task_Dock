/* @vitest-environment jsdom */
// 编辑器 G 集成：审校上下文条；保存/自动入队/手动发送携带 baseContent 与 reviewIssueIds；
// 设定速查「提及到正文」插入名称且不丢既有内容。
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, openDatabase, getDatabase } from "../../db/database";
import { getSetting, setSetting } from "../../db/kv";
import { loadNovelMirrorDestination } from "../../db/sync";
import { notifyLocalChange } from "../../lib/sync/localChange";
import { NOVEL_MIRROR_DESTINATION_KEY } from "../../lib/sync/novelDraftDestination";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelEditorScreen } from "../NovelEditorScreen";
import { legacyDraftPayloadHash, type LegacyDraftReceiptEvidence, type LegacyDraftReceiptHistoryPage } from "../../db/legacyDraftReceipts";
import { AppError } from "../../lib/errors";
import type { NovelProgressReportOutcome } from "../../db/novelProgress";
import * as historyDb from "../../db/novelDraftHistory";
import { DEFAULT_DRAFT_HISTORY_SETTINGS, type NovelDraftHistoryVersion } from "../../lib/novelDraftHistory";

const ORIGINAL = "老周守在灯塔下。\n\n潮水退去。";

const COMPANION_PAYLOAD = JSON.stringify({
  version: 1,
  projectId: "p1",
  generatedAt: 1_766_000_000_000,
  changes: [],
  chapters: [{ id: "c1", title: "起雾", sortOrder: 1 }],
  settings: {
    characters: [
      { id: "zhou", name: "老周", aliases: ["守塔人"], intro: "守塔老人", chapterIds: ["c1"] },
    ],
  },
  chapterCast: { c1: { characterIds: ["zhou"], locationIds: [], worldviewIds: [] } },
  reviewIssues: [],
});

const mocks = vi.hoisted(() => ({
  showToast: vi.fn(),
  saveDraft: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  getOutbox: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  deleteOutbox: vi.fn(async () => ({})),
  removeSync: vi.fn(async () => undefined),
  saveOutbox: vi.fn(async (_projectId: string, _chapterId: string, input: Record<string, unknown>) => {
    const record = {
      projectId: "p1",
      chapterId: "c1",
      title: input.title,
      content: input.content,
      draftSavedAt: input.draftSavedAt,
      baseUpdatedAt: input.baseUpdatedAt ?? null,
      sentAt: input.sentAt ?? input.draftSavedAt,
      status: "pending",
      baseContent: input.baseContent ?? "",
      reviewIssueIds: input.reviewIssueIds ?? [],
    };
    return { p1: { c1: record } };
  }),
  getDrafts: vi.fn(async (): Promise<Record<string, unknown>> => ({})),
  connection: { baseUrl: "https://sync.example", instanceId: "instance-a",
    deviceId: "dev-a", tlsFingerprint: "ab".repeat(32), serverName: "测试电脑", pairingId: undefined as string | undefined },
  readReceipt: vi.fn(async (..._args: unknown[]): Promise<LegacyDraftReceiptEvidence | null> => null),
  registerReceiptLease: vi.fn((_scope: { projectId: string; chapterId: string; signal: AbortSignal }): (() => void) => () => undefined),
  releaseReceiptLease: vi.fn(),
  appStateValue: "active",
  readReceiptHistory: vi.fn(async (..._args: unknown[]): Promise<LegacyDraftReceiptHistoryPage> => ({status:"available",entries:[],nextOffset:null,unreadableCount:0})),
  controller: new AbortController(),
  queueSync: vi.fn(async (record: Record<string, unknown>, _permit: unknown) => ({
    ...record, sentAt: Number(record.sentAt ?? record.draftSavedAt),
    status: "pending", destination: JSON.stringify(["instance-a", "dev-a", "ab".repeat(32)]),
    baseContent: record.baseContent ?? "", reviewIssueIds: record.reviewIssueIds ?? [],
  })),
  setAck: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  settingAck: 1_766_000_000_000 as number | null,
  recordWordsDelta: vi.fn(async (_projectId: string, delta: number, _now?: number, scope?: unknown): Promise<{
    localWords: number; local: "recorded" | "unchanged"; scope: "recorded" | "local-only" | "protected-scope" | "protected-day" | "failed";
  }> => ({ localWords: delta, local: "recorded", scope: scope ? "recorded" : "local-only" })),
  reportProgress: vi.fn(async (...args: unknown[]): Promise<NovelProgressReportOutcome> => {
    const permit = args[2] as { signal: AbortSignal } | undefined;
    return permit?.signal.aborted ? { local: "held", delivery: "protected-scope" } : { local: "saved", delivery: permit ? "queued" : "local-only" };
  }),
  consumeHandoff: vi.fn(() => null),
  useRealVoiceSheet: false,
  listenOnce: vi.fn(async (..._args: unknown[]) => ({ text: "", onDevice: false })),
  stopListening: vi.fn(),
  appStateListeners: new Set<(state: string) => void>(),
  bodySizeChange: null as null | ((event: { nativeEvent: { contentSize: { width: number; height: number } } }) => void),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const clean = (props: Record<string, unknown>) => {
    const next: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(props)) {
      if (key === "children" || key === "style" || key === "contentContainerStyle" || key === "hitSlop") continue;
      if (key === "accessibilityLabel") next["aria-label"] = value;
      else if (key === "accessibilityRole") next.role = value;
      else if (key === "disabled") next.disabled = value;
      else if (key === "accessibilityState") next["aria-selected"] = (value as { selected?: boolean }).selected;
      else if (key.startsWith("on")) continue;
      else next[key] = value;
    }
    return next;
  };
  const host = (tag: string) => (props: Record<string, unknown>) =>
    React.createElement(tag, clean(props), props.children as React.ReactNode);
  const Pressable = (props: Record<string, unknown>) =>
    React.createElement("button", { ...clean(props), onClick: props.onPress as (() => void) | undefined }, props.children as React.ReactNode);
  const TextInput = (props: Record<string, unknown>) => {
    const inputRef=React.useRef<HTMLTextAreaElement>(null);
    const selectionHandler=props.onSelectionChange as ((event:{nativeEvent:{selection:{start:number;end:number}}})=>void)|undefined;
    React.useEffect(()=>{
      const input=inputRef.current;
      if(!input || !selectionHandler)return;
      const callback=(event:Event)=>selectionHandler({nativeEvent:{selection:(event as CustomEvent<{start:number;end:number}>).detail}});
      input.addEventListener("native-test-selection",callback);
      return()=>input.removeEventListener("native-test-selection",callback);
    },[selectionHandler]);
    const flattened = Object.assign({}, ...(Array.isArray(props.style) ? props.style.flat(Infinity) : [props.style]).filter(Boolean));
    if (props.onContentSizeChange) mocks.bodySizeChange = props.onContentSizeChange as NonNullable<typeof mocks.bodySizeChange>;
    return React.createElement("textarea", {
      ...clean(props),ref:inputRef,
      "data-input-height": flattened.height,
      "data-input-scroll": String(props.scrollEnabled ?? true),
      "data-input-font-size": flattened.fontSize,
      value: props.value as string,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        (props.onChangeText as ((v: string) => void) | undefined)?.(e.target.value),
    });
  };
  const ScrollView = React.forwardRef((props: Record<string, unknown>, _ref) =>
    React.createElement("div", clean(props), props.children as React.ReactNode),
  );
  return {
    View: host("div"),
    Text: host("span"),
    Pressable,
    TextInput,
    ScrollView,
    ActivityIndicator: () => null,
    Animated: {
      View: host("div"),
      Value: class {
        constructor(public value: number) {}
        stopAnimation() {}
      },
      loop: () => ({ start: vi.fn(), stop: vi.fn() }),
      sequence: () => ({ start: vi.fn() }),
      timing: () => ({ start: vi.fn() }),
    },
    PermissionsAndroid: {
      REQUEST: vi.fn(),
      RESULTS: { GRANTED: "granted", DENIED: "denied" },
      request: vi.fn(async () => "denied"),
    },
    Linking: { openSettings: vi.fn(async () => undefined) },
    Keyboard: { dismiss: vi.fn() },
    AppState: { addEventListener: vi.fn((_type: string, listener: (state: string) => void) => {
      mocks.appStateListeners.add(listener);
      return { remove: () => mocks.appStateListeners.delete(listener) };
    }), get currentState() { return mocks.appStateValue; } },
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
  };
});

vi.mock("../../db/novels", async () => ({
  createNovelCompanionScope: (await vi.importActual<typeof import("../../db/novels")>("../../db/novels")).createNovelCompanionScope,
  getNovel: async () => ({
    id: "p1", name: "雾港纪事", status: "draft", note: "", volumeCount: 0,
    chapterCount: 1, wordCount: 40, updatedAt: 1, lastChapterId: "c1",
    lastChapterNo: 1, lastChapterTitle: "起雾",
  }),
  getNovelChapter: async (id: string) => id === "c2" ? ({
    id: "c2", volumeId: null, title: "第二章原稿", wordCount: 12, sortOrder: 2,
    updatedAt: 2, projectId: "p1", content: "另一章真实测试原稿",
  }) : ({
    id: "c1", volumeId: null, title: "起雾", wordCount: 20, sortOrder: 1,
    updatedAt: 1, projectId: "p1", content: ORIGINAL,
  }),
  getNovelEditDrafts: mocks.getDrafts,
  getNovelReaderSettings: async () => ({ fontSize: 19, lineHeight: 1.95, fontFamily: "sans", pageMode: "curl" }),
  listNovelChapters: async () => [{ id: "c1", title: "起雾", sortOrder: 1 }, { id: "c2", title: "第二章原稿", sortOrder: 2 }],
  getNovelDraftOutbox: mocks.getOutbox,
  getNovelCompanionSnapshot: async () => ({
    projectId: "p1", payload: COMPANION_PAYLOAD, generatedAt: 1_766_000_000_000,
  }),
  getNovelSettingAck: async () => mocks.settingAck,
  setNovelSettingAck: mocks.setAck,
  saveNovelEditDraft: mocks.saveDraft,
  saveNovelDraftOutboxRecord: mocks.saveOutbox,
  deleteNovelDraftOutboxRecord: mocks.deleteOutbox,
}));

vi.mock("../../db/sync", () => ({
  loadNovelMirrorDestination: vi.fn(async () => JSON.stringify(["instance-a", "dev-a", "ab".repeat(32)])),
  queueNovelDraftSync: mocks.queueSync,
  removeNovelDraftSync: mocks.removeSync,
}));
vi.mock("../../db/syncConnection", async importOriginal => ({
  ...await importOriginal<typeof import("../../db/syncConnection")>(),
  loadConnection: vi.fn(async () => mocks.connection),
  connectionSignal: vi.fn(() => mocks.controller.signal),
}));
vi.mock("../../db/novelProgress", async importOriginal => ({
  ...await importOriginal<typeof import("../../db/novelProgress")>(),
  recordNovelDailyWordsDelta: mocks.recordWordsDelta,
  recordNovelDailyWordsDeltaDetailed: mocks.recordWordsDelta,
  reportNovelProgress: mocks.reportProgress,
  captureNovelProgressPermit: async (signal: AbortSignal) => signal.aborted ? null : { connection: mocks.connection, signal },
}));
vi.mock("../../lib/novelHandoffLaunch", () => ({
  consumePendingHandoffTarget: mocks.consumeHandoff,
}));
vi.mock("../../lib/readAloudEngine", () => ({
  getReadAloudCapabilities: vi.fn(async () => ({ available: false, reason: "test" })),
  speakParagraph: vi.fn(async () => undefined),
  stopReadAloud: vi.fn(),
}));
vi.mock("../../../modules/speech-recognition", () => ({
  getSpeechCapabilities: vi.fn(async () => ({ available: true, permission: true })),
  listenOnce: mocks.listenOnce,
  stopSpeechListening: mocks.stopListening,
  cancelSpeechListening: vi.fn(),
  openSpeechServiceSettings: vi.fn(),
}));
vi.mock("../../db/notes", () => ({
  createNote: vi.fn(async () => ({ id: "note-1" })),
}));
vi.mock("../../lib/sync/connectionState", () => ({ isLegacyConnection: () => false }));
vi.mock("../../lib/sync/localChange", async importOriginal => {
  const actual = await importOriginal<typeof import("../../lib/sync/localChange")>();
  return { ...actual, notifyLocalChange: vi.fn(actual.notifyLocalChange) };
});
vi.mock("../../lib/sync/autoSync", () => ({
  registerEditorDraftReceiptLease: mocks.registerReceiptLease,
}));
vi.mock("../../db/legacyDraftReceipts", async importOriginal => {
  const actual = await importOriginal<typeof import("../../db/legacyDraftReceipts")>();
  return { ...actual, readCurrentLegacyDraftReceipt: mocks.readReceipt, listLegacyDraftReceiptHistory: mocks.readReceiptHistory };
});
vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement("div", { role: "dialog", "aria-label": props.accessibilityLabel as string }, props.children as React.ReactNode)
        : null,
  };
});
// Simulate a completed native voice transcript, not the speech engine. All
// selected ranges and manuscript mutations still go through the real editor.
vi.mock("../../components/VoiceDraftingSheet",async importOriginal=>{
  const React=await import("react");
  const actual=await importOriginal<typeof import("../../components/VoiceDraftingSheet")>();
  return {VoiceDraftingSheet:(props:React.ComponentProps<typeof actual.VoiceDraftingSheet>)=>
    mocks.useRealVoiceSheet ? React.createElement(actual.VoiceDraftingSheet,props) : props.visible ? React.createElement("div",{"aria-label":"口述测试面板"},
    React.createElement("button",{"aria-label":"确认替换口述",onClick:()=>props.onInsert("新人物","replace",props.selection!)}),
    React.createElement("button",{"aria-label":"确认追加口述",onClick:()=>props.onInsert("新人物","end",props.selection!)})) : null};
});
vi.mock("../../components/ConfirmSheet", async () => {
  const React = await import("react");
  return {
    ConfirmSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string },
            React.createElement("p", {}, props.message as string),
            React.createElement("button", { "aria-label": props.confirmLabel as string, onClick: props.onConfirm as () => void }, "确认"),
            React.createElement("button", { "aria-label": props.cancelLabel as string, onClick: props.onRequestClose as () => void }, "取消"),
          )
        : null,
  };
});
vi.mock("../../components/BackButton", async () => {
  const React = await import("react");
  return { BackButton: (p: { onPress: () => void; label: string }) => React.createElement("button", { "aria-label": p.label, onClick: p.onPress }, p.label) };
});
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock("../../theme/ThemeProvider", () => ({
  useTheme: () => ({ tokens: new Proxy({}, { get: () => "#000" }) }),
}));
vi.mock("../../lib/insets", () => ({ useWindowInsets: () => ({ bottom: 0, top: 0 }) }));
vi.mock("../../lib/keyboard", () => ({ useKeyboardHeight: () => 0 }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
afterEach(() => {
  while (mounted.length) {
    const item = mounted.pop()!;
    act(() => item.root.unmount());
    item.host.remove();
  }
  vi.restoreAllMocks();
  vi.clearAllMocks();
  mocks.bodySizeChange = null;
  mocks.useRealVoiceSheet = false;
  mocks.appStateValue = "active";
  mocks.registerReceiptLease.mockReset(); mocks.registerReceiptLease.mockReturnValue(mocks.releaseReceiptLease);
  mocks.releaseReceiptLease.mockClear();
  mocks.connection.pairingId = undefined;
  mocks.readReceipt.mockReset(); mocks.readReceipt.mockResolvedValue(null);
  mocks.readReceiptHistory.mockReset(); mocks.readReceiptHistory.mockResolvedValue({status:"available",entries:[],nextOffset:null,unreadableCount:0});
  mocks.settingAck = 1_766_000_000_000;
  mocks.setAck.mockReset(); mocks.setAck.mockResolvedValue(undefined);
  mocks.recordWordsDelta.mockReset();
  mocks.recordWordsDelta.mockImplementation(async (_p, delta, _now, scope) => ({localWords:delta,local:"recorded",scope:scope?"recorded":"local-only"}));
  mocks.reportProgress.mockReset();
  mocks.reportProgress.mockImplementation(async (...args) => {
    const permit=args[2] as {signal:AbortSignal}|undefined;
    return permit?.signal.aborted ? {local:"held",delivery:"protected-scope"} : {local:"saved",delivery:permit?"queued":"local-only"};
  });
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 0));
  });
}

function button(host: Element, label: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
}
function allButtons(host: Element, label: string): HTMLButtonElement[] {
  return Array.from(host.querySelectorAll<HTMLButtonElement>(`button[aria-label="${label}"]`));
}
async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLButtonElement).click();
    await flush();
  });
}

function mountEditor(props: Record<string, unknown> = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      React.createElement(NovelEditorScreen, {
        projectId: "p1",
        chapterId: "c1",
        nav: { back: vi.fn(), push: vi.fn() } as never,
        ...props,
      }),
    );
  });
  mounted.push({ root, host });
  return host;
}

/** Real SQLite file-backed private draft + history, then close/open database.
 * Existing jsdom native/desktop-mirror harness; local draft reads/writes here
 * deliberately invoke the real repository, not the usual mocks. */
async function withReopenedPrivateDraft(
  manuscript: string | null,
  run: (state: { host: HTMLDivElement; repository: typeof import("../../db/novels"); historyRaw: string | null }) => Promise<void>,
  options: { basis?: { baseUpdatedAt: number; baseContent?: string }; mirrorB?: boolean } = {},
) {
  if (process.env.TASK_DOCK_TEST_DB_FILE?.trim()) throw new Error("Unsafe preconfigured fixture path");
  const dir = mkdtempSync(join(tmpdir(), "taskdock-empty-editor-test-"));
  const repository = await vi.importActual<typeof import("../../db/novels")>("../../db/novels");
  let host: HTMLDivElement | undefined;
  const previousConnection = mocks.connection;
  const previousController = mocks.controller;
  const realConnection = await vi.importActual<typeof import("../../db/syncConnection")>("../../db/syncConnection");
  const mockedConnection = await import("../../db/syncConnection");
  try {
    await closeDatabase();
    process.env.TASK_DOCK_TEST_DB_FILE = join(dir, "fixture.sqlite");
    await openDatabase();
    const db = getDatabase();
    // The desktop is a synthetic read-only mirror; identical body/title to the existing UI harness.
    await db.runAsync("INSERT INTO novel_projects(id,name,status,created_at,updated_at) VALUES ('p1','雾港纪事','active',1,1)");
    await db.runAsync("INSERT INTO novel_chapters(id,project_id,title,content,created_at,updated_at) VALUES ('c1','p1','起雾',?,1,1)", [ORIGINAL]);
    if (manuscript !== null) await repository.saveNovelEditDraft("p1", "c1", {
      title: "私稿标题", content: manuscript, savedAt: 100,
      ...(options.basis ?? { baseUpdatedAt: 1, baseContent: ORIGINAL }),
    });
    // Synthetic independently committed replacement mirror: same opaque IDs
    // after a different desktop is paired. Real DB, not an actual network pair.
    if (options.mirrorB) {
      const connectionB = { ...previousConnection, instanceId: "instance-b", deviceId: "dev-b",
        tlsFingerprint: "cd".repeat(32), serverName: "电脑B" };
      mocks.connection = connectionB;
      const destination = JSON.stringify([connectionB.instanceId, connectionB.deviceId, connectionB.tlsFingerprint]);
      vi.mocked(loadNovelMirrorDestination).mockResolvedValueOnce(destination);
    }
    // Real confirmed-save scope verifier uses persisted metadata plus mirror
    // identity, not the UI's transport mock by itself. Keep the isolated
    // synthetic paired fixture coherent without contacting a desktop.
    const fixtureConnection = { ...mocks.connection, host: "192.168.2.17", port: 47822,
      baseUrl: "https://192.168.2.17:47822", pairedAt: "2026-12-28T00:00:00Z",
      platform: "android", fingerprint: "abababab", lastSeenAt: null };
    mocks.connection = fixtureConnection;
    await setSetting("sync.connection.v1", JSON.stringify(fixtureConnection));
    expect(await realConnection.loadConnection()).toMatchObject(fixtureConnection);
    await setSetting(NOVEL_MIRROR_DESTINATION_KEY, JSON.stringify([
      mocks.connection.instanceId, mocks.connection.deviceId, mocks.connection.tlsFingerprint,
    ]));
    await historyDb.saveNovelDraftHistorySettings({ autoIntervalMin: 0, maxVersions: 10 });
    const history = await historyDb.recordNovelDraftHistoryVersion({
      projectId: "p1", chapterId: "c1", title: "早期版本", content: "早期留痕正文", trigger: "manual",
      now: 50, savedAt: 50,
    });
    expect(history.added).toBe(true);
    const historyRaw = await getSetting(historyDb.NOVEL_DRAFT_HISTORY_KEY);
    // Force storage re-open from disk, not an in-memory/react fixture reset.
    await closeDatabase();
    await openDatabase();
    expect((await repository.getNovelEditDrafts()).p1?.c1?.content).toBe(manuscript ?? undefined);
    expect(await getSetting(historyDb.NOVEL_DRAFT_HISTORY_KEY)).toBe(historyRaw);
    // The real repository and the rendered editor must own the same pairing epoch.
    vi.mocked(mockedConnection.connectionSignal).mockImplementation(realConnection.connectionSignal);
    mocks.getDrafts.mockImplementationOnce(() => repository.getNovelEditDrafts());
    host = mountEditor();
    await flush(); await flush();
    await run({ host, repository, historyRaw });
    expect((await repository.getNovelChapter("c1"))?.content).toBe(ORIGINAL);
    expect(await getSetting(historyDb.NOVEL_DRAFT_HISTORY_KEY)).toBe(historyRaw);
    expect(await getDatabase().getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM outbox")).toMatchObject({ n: 0 });
  } finally {
    if (host) {
      const index = mounted.findIndex((item) => item.host === host);
      if (index >= 0) {
        const [item] = mounted.splice(index, 1);
        act(() => item.root.unmount());
        item.host.remove();
      }
    }
    mocks.connection = previousConnection;
    mocks.controller = previousController;
    vi.mocked(mockedConnection.connectionSignal).mockImplementation(() => mocks.controller.signal);
    await closeDatabase();
    delete process.env.TASK_DOCK_TEST_DB_FILE;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("R22 合法空正文私稿真实持久化后重新进入编辑器", () => {
  it("已存空正文必须显示为空，不能用非空电脑原稿替代且标成已存本机", async () => {
    await withReopenedPrivateDraft("", async ({ host }) => {
      const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
      expect(fields[0].value).toBe("私稿标题");
      expect(host.textContent).toContain("已存本机");
      expect(button(host, "保存草稿")?.disabled).toBe(true);
      expect(fields[1].value).toBe("");
    });
  });

  it("只改标题后真实保存并再次打开数据库仍为空正文，不能把桌面旧正文写回私稿", async () => {
    await withReopenedPrivateDraft("", async ({ host, repository }) => {
      const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
      // Do not assert the initial body here: baseline must go all the way through
      // the real save so the wrong manuscript content is independently observable.
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(fields[0], "只改标题");
        fields[0].dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
      });
      expect(button(host, "保存草稿")?.disabled).toBe(false);
      mocks.saveDraft.mockImplementationOnce(async (...args: unknown[]) => {
        const [projectId, chapterId, draft, scope] = args as Parameters<typeof repository.saveNovelEditDraft>;
        await repository.saveNovelEditDraft(projectId, chapterId, draft, scope);
      });
      await click(button(host, "保存草稿")); await flush(); await flush();
      expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
      expect(mocks.queueSync).not.toHaveBeenCalled();
      await closeDatabase();
      await openDatabase();
      expect((await repository.getNovelEditDrafts()).p1.c1).toMatchObject({
        title: "只改标题", content: "", baseUpdatedAt: 1, baseContent: ORIGINAL,
      });
    });
  });

  it("已打开编辑器遇到同时间戳的另一份本机稿，真实保存拒绝且保留当前输入",async()=>{
    await withReopenedPrivateDraft("原先打开的正文",async({host,repository})=>{
      const opened=(await repository.getNovelEditDrafts()).p1.c1;
      await repository.saveNovelEditDraft("p1","c1",{...opened,content:"另一个窗口的已存正文"});
      const before=await getSetting(repository.NOVEL_EDIT_DRAFTS_KEY);
      const body=host.querySelectorAll<HTMLTextAreaElement>("textarea")[1];
      const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!;
      await act(async()=>{setter.call(body,"本窗口的待保存输入");body.dispatchEvent(new Event("input",{bubbles:true}));await flush();});
      mocks.saveDraft.mockImplementationOnce(async(...args:unknown[])=>{
        await repository.saveNovelEditDraft(...args as Parameters<typeof repository.saveNovelEditDraft>);
      });
      await click(button(host,"保存草稿"));await flush();await flush();
      const { connectionSignal } = await vi.importActual<typeof import("../../db/syncConnection")>("../../db/syncConnection");
      expect(mocks.saveDraft.mock.calls[0][3]).toMatchObject({projectId:"p1",chapterId:"c1",signal:connectionSignal(),expectedDraft:opened});
      expect(await getSetting(repository.NOVEL_EDIT_DRAFTS_KEY)).toBe(before);
      expect(body.value).toBe("本窗口的待保存输入");
      expect(mocks.queueSync).not.toHaveBeenCalled();
      expect(mocks.recordWordsDelta).not.toHaveBeenCalled();
      expect(mocks.showToast).toHaveBeenCalledWith(expect.stringContaining("本机草稿已变化"),"danger");
    });
  });

  it.each(["本机非空稿", null])("非空私稿与无私稿仍读各自正文：%s", async (manuscript) => {
    await withReopenedPrivateDraft(manuscript, async ({ host }) => {
      const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
      expect(fields[1].value).toBe(manuscript ?? ORIGINAL);
      expect(fields[0].value).toBe(manuscript === null ? "起雾" : "私稿标题");
      expect(host.textContent).toContain(manuscript === null ? "未修改" : "已存本机");
      expect(button(host, "保存草稿")?.disabled).toBe(true);
      expect(mocks.saveDraft).not.toHaveBeenCalled();
    });
  });
});

async function saveOnlyEditedTitle(host: HTMLDivElement, repository: typeof import("../../db/novels")) {
  const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(fields[0], "只改标题");
    fields[0].dispatchEvent(new Event("input", { bubbles: true }));
    await flush();
  });
  mocks.saveDraft.mockImplementationOnce(async (...args: unknown[]) => {
    const [projectId, chapterId, draft, scope] = args as Parameters<typeof repository.saveNovelEditDraft>;
    await repository.saveNovelEditDraft(projectId, chapterId, draft, scope);
  });
  await click(button(host, "保存草稿")); await flush(); await flush();
  expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
  await closeDatabase();
  await openDatabase();
  return (await repository.getNovelEditDrafts()).p1.c1;
}

describe("R22B 旧本机私稿保存不能重新认领当前镜像基线", () => {
  it.each([
    { label: "原稿为合法空正文", basis: { baseUpdatedAt: 41, baseContent: "" } },
    { label: "旧来源基线未知", basis: { baseUpdatedAt: 0 } },
  ])("$label：B同ID镜像重进真实保存保持原始基线", async ({ basis }) => {
    await withReopenedPrivateDraft("A原本机稿件", async ({ host, repository }) => {
      const actual = await saveOnlyEditedTitle(host, repository);
      expect(actual).toMatchObject({ title: "只改标题", content: "A原本机稿件", baseUpdatedAt: basis.baseUpdatedAt });
      const raw = JSON.parse((await getSetting(repository.NOVEL_EDIT_DRAFTS_KEY))!);
      if ("baseContent" in basis) {
        expect(actual.baseContent).toBe("");
        expect(raw.p1.c1.baseContent).toBe("");
      } else {
        expect(actual).not.toHaveProperty("baseContent");
        expect(raw.p1.c1).not.toHaveProperty("baseContent");
      }
      expect(mocks.queueSync).not.toHaveBeenCalled();
    }, { basis, mirrorB: true });
  });

  it("没有旧草稿时可用当前真实镜像正文与更新时间作为新稿基线", async () => {
    await withReopenedPrivateDraft(null, async ({ host, repository }) => {
      const actual = await saveOnlyEditedTitle(host, repository);
      expect(actual).toMatchObject({ title: "只改标题", content: ORIGINAL, baseUpdatedAt: 1, baseContent: ORIGINAL });
      expect(mocks.queueSync).toHaveBeenCalledWith(expect.objectContaining({
        baseUpdatedAt: 1, baseContent: ORIGINAL,
      }), expect.objectContaining({ mode: "auto", freshSource: true }));
    });
  });

  it("同源已知非空基线、当前私稿与历史原样保留", async () => {
    await withReopenedPrivateDraft("本机非空稿", async ({ host, repository }) => {
      const actual = await saveOnlyEditedTitle(host, repository);
      expect(actual).toMatchObject({ title: "只改标题", content: "本机非空稿", baseUpdatedAt: 1, baseContent: ORIGINAL });
      expect(mocks.queueSync).not.toHaveBeenCalled();
    });
  });
});

describe("编辑器审校上下文与草稿回传", () => {
  it.each(["added", "duplicate", "legacy duplicate", "different title", "failed", "protected"] as const)("发送历史标记仅认领本次留痕的准确 ID 和内容：%s", async (scenario) => {
    mocks.controller = new AbortController();
    const host = mountEditor();
    await flush(); await flush();
    const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
    const content = `${ORIGINAL} 这是待发送的准确版本。`;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(fields[1], content);
      fields[1].dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await click(button(host, "保存草稿"));
    const title = fields[0].value;
    const entry: NovelDraftHistoryVersion = {
      id: "actual-history-id", projectId: "p1", chapterId: "c1",
      title: scenario === "different title" ? "另一个版本标题" : title,
      content, savedAt: 456, trigger: "before_send", wordCount: 30, deltaWords: 0,
    };
    const anotherSameTime: NovelDraftHistoryVersion = { ...entry, id: "another-same-time", content: "不同正文" };
    const capture = vi.spyOn(historyDb, "recordNovelDraftHistoryVersion");
    if (scenario === "failed") capture.mockRejectedValueOnce(new Error("history busy"));
    else capture.mockResolvedValueOnce(scenario === "added" ? {
      added: true, version: entry, versions: [entry, anotherSameTime], settings: DEFAULT_DRAFT_HISTORY_SETTINGS,
    } : {
      added: false, reason: scenario === "protected" ? "protected_history" : "duplicate", version: null,
      versions: [entry, anotherSameTime], settings: DEFAULT_DRAFT_HISTORY_SETTINGS,
      ...(scenario === "duplicate" || scenario === "different title" ? { duplicateVersion: entry } : {}),
    });
    const mark = vi.spyOn(historyDb, "markNovelDraftHistorySent").mockResolvedValue(null);
    await click(allButtons(host, "发送到电脑")[0]);
    await click(allButtons(host, "发送到电脑").at(-1)!);
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ trigger: "before_send", title, content }));
    // 历史失败或内容/标题不一致均不影响真正的本机入队结果，但不准猜最近的一条。
    expect(mocks.queueSync).toHaveBeenLastCalledWith(expect.objectContaining({ projectId: "p1", chapterId: "c1", title, content }), expect.objectContaining({ mode: "explicit" }));
    if (scenario === "protected") {
      expect(mocks.showToast).toHaveBeenLastCalledWith(expect.stringMatching(/已提交发送，等待电脑端接收.*提高保留上限/));
    } else {
      expect(mocks.showToast).toHaveBeenLastCalledWith("已提交发送，等待电脑端接收");
    }
    if (scenario === "added" || scenario === "duplicate") {
      expect(mark).toHaveBeenCalledExactlyOnceWith("p1", "c1", undefined, "actual-history-id", { title, content });
    } else expect(mark).not.toHaveBeenCalled();
    expect(capture).toHaveBeenCalledWith(expect.objectContaining({ trigger: "before_send", title, content,
      source: { permit: { connection: mocks.connection, signal: mocks.controller.signal },
        baseContent: ORIGINAL, baseUpdatedAt: 1, draftSavedAt: (mocks.saveDraft.mock.calls[0][2] as { savedAt: number }).savedAt },
    }));
  });

  it.each([true, false])("R10 自动留痕受保护时仍保存本机，来源仅来自已证原稿：%s", async (knownSource) => {
    mocks.controller = new AbortController();
    if (!knownSource) mocks.getDrafts.mockResolvedValueOnce({ p1: { c1: {
      title: "旧稿标题", content: "未知来源的本机私稿", savedAt: 20,
      baseUpdatedAt: 1, baseContent: ORIGINAL,
    } } });
    vi.spyOn(historyDb, "getNovelDraftHistorySettings").mockResolvedValue(DEFAULT_DRAFT_HISTORY_SETTINGS);
    vi.spyOn(historyDb, "getChapterDraftHistory").mockResolvedValue([]);
    const capture = vi.spyOn(historyDb, "recordNovelDraftHistoryVersion").mockResolvedValue({
      added: false, reason: "protected_history", version: null, versions: [], settings: DEFAULT_DRAFT_HISTORY_SETTINGS,
    });
    const host = mountEditor();
    await flush(); await flush();
    const fields = host.querySelectorAll<HTMLTextAreaElement>("textarea");
    const content = `${fields[1].value} 新保存正文。`;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(fields[1], content);
      fields[1].dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await click(button(host, "保存草稿"));
    const actual = mocks.saveDraft.mock.calls[0][2] as { title: string; content: string; savedAt: number };
    expect(capture).toHaveBeenCalledTimes(1);
    const request = capture.mock.calls[0][0];
    expect(request).toMatchObject({ trigger: "auto", title: actual.title, content, savedAt: actual.savedAt });
    if (knownSource) expect(request.source).toEqual({
      permit: { connection: mocks.connection, signal: mocks.controller.signal },
      baseContent: ORIGINAL, baseUpdatedAt: 1, draftSavedAt: actual.savedAt,
    });
    else expect(request.source).toBeUndefined();
    expect(host.textContent).toContain("已存本机");
    expect(host.textContent).not.toContain("保存失败");
    expect(mocks.showToast).toHaveBeenCalledWith(expect.stringMatching(/草稿已存本机.*提高保留上限/), "warn", "top");
  });

  it("保存自动入队携带 baseContent 与 reviewIssueIds；手动发送同样携带", async () => {
    const host = mountEditor({
      reviewIssueId: "i1",
      reviewIssueTitle: "年龄不一致",
      reviewEvidence: "老周今年七十岁",
      reviewSuggestion: "统一为六十岁。",
    });
    await flush();
    await flush();

    expect(host.textContent).toContain("正在修改审校意见：年龄不一致");
    await click(button(host, "展开审校意见原文"));
    expect(host.textContent).toContain("老周今年七十岁");
    expect(host.textContent).toContain("统一为六十岁。");

    const textareas = host.querySelectorAll("textarea");
    const contentEl = textareas[1] as HTMLTextAreaElement;
    expect(contentEl).not.toBeUndefined();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(contentEl, `${ORIGINAL} 年龄应为六十。`);
      contentEl.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });

    await click(button(host, "保存草稿"));
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    const draftArg = mocks.saveDraft.mock.calls[0][2] as Record<string, unknown>;
    expect(draftArg.baseContent).toBe(ORIGINAL);
    expect(draftArg.content).toContain("年龄应为六十");
    expect(mocks.recordWordsDelta).toHaveBeenCalledTimes(1);
    expect(mocks.recordWordsDelta.mock.calls[0][0]).toBe("p1");
    expect(mocks.recordWordsDelta.mock.calls[0][1]).toBeGreaterThan(0);
    expect(mocks.recordWordsDelta.mock.calls[0][3]).toEqual({
      permit: { connection: mocks.connection, signal: mocks.controller.signal }, chapterId: "c1",
    });

    // 已配对且内容相对基线变化：自动入队
    expect(mocks.saveOutbox).not.toHaveBeenCalled(); // KV and transport committed by one new DB boundary.
    expect(mocks.queueSync.mock.calls[0][1]).toMatchObject({ mode: "auto", freshSource: true, previousSentAt: null, previousRecord: null });
    expect(mocks.queueSync).toHaveBeenCalledTimes(1);
    const queued = mocks.queueSync.mock.calls[0][0] as { reviewIssueIds: string[]; baseContent: string };
    expect(queued.reviewIssueIds).toEqual(["i1"]);
    expect(queued.baseContent).toBe(ORIGINAL);

    // 手动发送路径：再次保存后点发送并在确认层确认
    await click(button(host, "保存草稿"));
    const sendEntries = allButtons(host, "发送到电脑");
    expect(sendEntries.length).toBeGreaterThan(0);
    await click(sendEntries[0]);
    await flush();
    // 自定义发送面板内的确认按钮（最后一个同标签按钮）
    const confirms = allButtons(host, "发送到电脑");
    await click(confirms[confirms.length - 1]);
    expect(mocks.queueSync).toHaveBeenCalledTimes(2);
    const manualArg = mocks.queueSync.mock.calls[1][0];
    expect(manualArg.baseContent).toBe(ORIGINAL);
    expect(manualArg.reviewIssueIds).toEqual(["i1"]);
    const prior = await mocks.queueSync.mock.results[0].value;
    const permit = mocks.queueSync.mock.calls[1][1] as { previousRecord: typeof prior; previousSentAt: number };
    expect(permit).toEqual(expect.objectContaining({
      mode: "explicit", freshSource: false, previousSentAt: prior.sentAt,
      previousRecord: prior,
    }));
    expect(permit.previousRecord).not.toBe(prior);
    expect(permit.previousRecord.reviewIssueIds).not.toBe(prior.reviewIssueIds);
  });

  it("确认发送后同一时间戳的审校关联变化不能用旧授权提交", async () => {
    mocks.controller = new AbortController();
    const prior = {
      projectId: "p1", chapterId: "c1", title: "旧稿", content: "已存待接收稿",
      draftSavedAt: 100, baseUpdatedAt: 1, sentAt: 101, status: "pending",
      baseContent: ORIGINAL, reviewIssueIds: ["old-issue"],
      destination: JSON.stringify([mocks.connection.instanceId, mocks.connection.deviceId, mocks.connection.tlsFingerprint]),
    };
    mocks.getDrafts.mockResolvedValueOnce({ p1: { c1: {
      title: prior.title, content: prior.content, savedAt: prior.draftSavedAt,
      baseUpdatedAt: prior.baseUpdatedAt, baseContent: ORIGINAL,
    } } });
    mocks.getOutbox.mockResolvedValueOnce({ p1: { c1: prior } });
    const host = mountEditor();
    await flush(); await flush();
    await click(allButtons(host, "发送到电脑")[0]);
    // The exact observed receipt was copied at confirmation, not aliased.
    prior.reviewIssueIds.push("new-issue");
    await click(allButtons(host, "发送到电脑").at(-1)!);
    expect(mocks.queueSync).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith("草稿或电脑已变更，请重新核对并发送", "warn", "top");
    expect((host.querySelectorAll("textarea")[1] as HTMLTextAreaElement).value).toBe(prior.content);
    expect(host.textContent).toContain("已存本机");
  });

  it("移除本机发送记录：文案明确在途与电脑既有记录，取消不删除，确认只清理本机", async () => {
    mocks.getOutbox.mockResolvedValueOnce({
      p1: { c1: {
        projectId: "p1", chapterId: "c1", title: "起雾", content: ORIGINAL,
        draftSavedAt: 100, baseUpdatedAt: 1, sentAt: 101,
        status: "pending", baseContent: ORIGINAL, reviewIssueIds: [],
      } },
    });
    const host = mountEditor();
    await flush();
    await flush();

    await click(button(host, "查看发送状态"));
    expect(host.textContent).toContain("在途请求可能仍送达");
    expect(host.textContent).toContain("电脑已收到的稿件不会撤回");
    await click(button(host, "移除本机发送记录"));
    const confirmation = host.querySelector('[aria-label="移除本机发送记录确认"]');
    expect(confirmation?.textContent).toContain("尚未发送的队列");
    expect(confirmation?.textContent).toContain("已经在途的请求可能仍送达");
    expect(confirmation?.textContent).toContain("请到电脑收件箱处理");
    expect(confirmation?.textContent).toContain("本机草稿不受影响");

    await click(button(host, "保留"));
    expect(mocks.deleteOutbox).not.toHaveBeenCalled();
    expect(mocks.removeSync).not.toHaveBeenCalled();
    await click(button(host, "移除本机发送记录"));
    await click(button(host, "移除本机发送记录"));
    expect(mocks.deleteOutbox).not.toHaveBeenCalled(); // Removal is atomic in removeNovelDraftSync.
    expect(mocks.removeSync).toHaveBeenCalledOnce();
    expect(mocks.removeSync).toHaveBeenCalledWith("p1", "c1", {
      projectId:"p1",chapterId:"c1",title:"起雾",content:ORIGINAL,draftSavedAt:100,baseUpdatedAt:1,sentAt:101,
      status:"pending",baseContent:ORIGINAL,reviewIssueIds:[],
    });
    expect(mocks.queueSync).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith("已移除本机发送记录；电脑端记录不受影响");
    expect(button(host, "查看发送状态")).toBeNull();
    const content = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    expect(content.value).toBe(ORIGINAL);
  });

  it.each(["same-timestamp revision", "changed source"] as const)("撤回确认对准原记录与原来源，拒绝陈旧许可：%s",async variant=>{
    mocks.controller=new AbortController();
    const oldController=mocks.controller;
    const prior={
      projectId:"p1",chapterId:"c1",title:"待接收旧稿",content:"待接收原版本",draftSavedAt:100,
      baseUpdatedAt:1,sentAt:101,status:"pending",baseContent:ORIGINAL,reviewIssueIds:["old-issue"],
      destination:JSON.stringify([mocks.connection.instanceId,mocks.connection.deviceId,mocks.connection.tlsFingerprint]),
    };
    mocks.getDrafts.mockResolvedValueOnce({p1:{c1:{title:prior.title,content:prior.content,savedAt:prior.draftSavedAt,baseUpdatedAt:1,baseContent:ORIGINAL}}});
    mocks.getOutbox.mockResolvedValueOnce({p1:{c1:prior}});
    const host=mountEditor();await flush();await flush();
    await click(button(host,"查看发送状态"));await click(button(host,"移除本机发送记录"));
    const confirm=host.querySelector('[aria-label="移除本机发送记录确认"]');
    expect(confirm).not.toBeNull();
    if(variant==="same-timestamp revision"){prior.content="后来同毫秒的新版本";prior.reviewIssueIds.push("new-issue");}
    else{oldController.abort();mocks.controller=new AbortController();}
    await click(button(confirm!,"移除本机发送记录"));
    expect(mocks.removeSync).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith("发送记录或来源已变更，未移除，请重新打开章节核对","warn","top");
    expect((host.querySelectorAll("textarea")[1] as HTMLTextAreaElement).value).toBe("待接收原版本");
    expect(button(host,"查看发送状态")).not.toBeNull();
  });

  it.each(["A→B", "A→B→A"] as const)("显式发送 A 的旧回包不能覆盖新编辑器代际或开启自动发送权限：%s",async variant=>{
    mocks.controller=new AbortController();
    const first={title:"最初A私稿",content:"用户第一份明确发送的私稿",savedAt:100,baseUpdatedAt:1,baseContent:ORIGINAL};
    mocks.getDrafts.mockResolvedValueOnce({p1:{c1:first}});
    const historyId="old-a-before-send-version";
    const historical:NovelDraftHistoryVersion={id:historyId,projectId:"p1",chapterId:"c1",
      title:first.title,content:first.content,savedAt:101,trigger:"before_send",wordCount:12,deltaWords:0};
    vi.spyOn(historyDb,"recordNovelDraftHistoryVersion").mockResolvedValueOnce({
      added:true,version:historical,versions:[historical],settings:DEFAULT_DRAFT_HISTORY_SETTINGS,
    });
    const mark=vi.spyOn(historyDb,"markNovelDraftHistorySent").mockResolvedValue(null);
    let releaseA:(()=>void)|undefined;
    mocks.queueSync.mockImplementationOnce(async (record)=>new Promise(resolve=>{
      releaseA=()=>resolve({...record,sentAt:Number(record.sentAt??record.draftSavedAt),
        status:"pending",destination:JSON.stringify([mocks.connection.instanceId,mocks.connection.deviceId,mocks.connection.tlsFingerprint]),
        baseContent:record.baseContent??"",reviewIssueIds:record.reviewIssueIds??[]});
    }));
    const host=mountEditor();await flush();await flush();
    await click(allButtons(host,"发送到电脑")[0]);
    await click(allButtons(host,"发送到电脑").at(-1)!);
    expect(releaseA).toBeTypeOf("function");
    expect(mocks.queueSync).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      projectId:"p1",chapterId:"c1",title:first.title,content:first.content,draftSavedAt:first.savedAt,
    }),expect.objectContaining({mode:"explicit",previousRecord:null}));
    const root=mounted.find(item=>item.host===host)!.root;
    const nav={back:vi.fn(),push:vi.fn()} as never;
    const b={title:"B独立本机稿",content:"第二章没有发送授权",savedAt:200,baseUpdatedAt:2,baseContent:"另一章真实测试原稿"};
    const reopened={title:"A新代际私稿",content:"同章重新进入后的新版私稿",savedAt:300,baseUpdatedAt:1,baseContent:ORIGINAL};
    const enter=async(chapterId:string,draft:typeof b)=>{
      mocks.getDrafts.mockResolvedValueOnce({p1:{[chapterId]:draft}});
      await act(async()=>{root.render(React.createElement(NovelEditorScreen,{projectId:"p1",chapterId,nav}));await flush();});
      await flush();await flush();
    };
    await enter("c2",b);
    if(variant==="A→B→A")await enter("c1",reopened);
    const current=variant==="A→B→A"?reopened:b;
    const fields=host.querySelectorAll<HTMLTextAreaElement>("textarea");
    expect(fields[0].value).toBe(current.title);expect(fields[1].value).toBe(current.content);
    expect(button(host,"查看发送状态")).toBeNull();
    await act(async()=>{releaseA!();await flush();});await flush();
    expect(button(host,"查看发送状态")).toBeNull();
    expect(fields[0].value).toBe(current.title);expect(fields[1].value).toBe(current.content);
    expect(vi.mocked(notifyLocalChange)).toHaveBeenCalled(); // A's actual durable queue success is not discarded
    expect(mark).toHaveBeenCalledExactlyOnceWith("p1","c1",undefined,historyId,{title:first.title,content:first.content});
    expect(mocks.showToast).not.toHaveBeenCalledWith("已提交发送，等待电脑端接收");
    expect(mocks.showToast).not.toHaveBeenCalledWith("草稿已保留本机，发送未提交，请重新核对电脑","danger","top");
    // Actual edit/save in the new route must remain local-only, not inherit
    // the old successful A request's auto-grant or previous receipt.
    await act(async()=>{
      const input=host.querySelectorAll<HTMLTextAreaElement>("textarea")[1];
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!.call(input,current.content+" 后续本机修改");
      input.dispatchEvent(new Event("input",{bubbles:true}));await flush();
    });
    await click(button(host,"保存草稿"));
    expect(mocks.saveDraft).toHaveBeenCalledWith("p1",variant==="A→B→A"?"c1":"c2",
      expect.objectContaining({content:current.content+" 后续本机修改"}),expect.anything());
    expect(mocks.queueSync).toHaveBeenCalledTimes(1);
  });

  it("旧本机草稿不自动发送；明确展示接收电脑，确认前换配对不提交", async () => {
    mocks.controller = new AbortController();
    mocks.getDrafts.mockResolvedValueOnce({p1:{c1:{title:"旧章",content:"旧稿",savedAt:100,baseUpdatedAt:1}}});
    mocks.getOutbox.mockResolvedValueOnce({p1:{c1:{projectId:"p1",chapterId:"c1",title:"旧章",content:"旧稿",
      draftSavedAt:100,baseUpdatedAt:1,sentAt:101,status:"pending",baseContent:ORIGINAL,reviewIssueIds:[]}}});
    const host=mountEditor();
    await flush(); await flush();
    expect(host.textContent).toContain("旧发送记录 · 本机保留");
    const contentEl=host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!;
    await act(async()=>{
      setter.call(contentEl,"旧稿经过本机修改");
      contentEl.dispatchEvent(new Event("input",{bubbles:true}));
      await flush();
    });
    await click(button(host,"保存草稿"));
    expect(mocks.saveDraft).toHaveBeenCalled();
    expect(mocks.queueSync).not.toHaveBeenCalled();
    expect(mocks.recordWordsDelta.mock.calls[0]?.[3]).toBeUndefined();
    const send=allButtons(host,"重新发送")[0] ?? allButtons(host,"发送到电脑")[0];
    await click(send);
    expect(host.textContent).toContain("测试电脑 · abababab");
    mocks.controller.abort();
    await click(allButtons(host,"发送到电脑").at(-1)!);
    expect(mocks.queueSync).not.toHaveBeenCalled();
    expect(mocks.showToast).toHaveBeenCalledWith("草稿或电脑已变更，请重新核对并发送", "warn", "top");
    mocks.controller=new AbortController();
  });

  it("异步落盘时重配不让保存字数或编辑进度认领新电脑", async () => {
    const original = mocks.controller;
    const oldConnection = mocks.connection;
    let releaseSave!: () => void;
    mocks.saveDraft.mockImplementationOnce(async () => new Promise<void>(resolve => { releaseSave = resolve; }));
    const host = mountEditor();
    await flush(); await flush();
    const contentEl = host.querySelectorAll("textarea")[1];
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(contentEl, `${ORIGINAL} 补充的新正文。`);
      contentEl.dispatchEvent(new Event("input", { bubbles: true }));
      await flush();
    });
    await click(button(host, "保存草稿"));
    expect(releaseSave).toBeTypeOf("function");
    await act(async () => {
      original.abort();
      mocks.controller = new AbortController();
      mocks.connection = { ...oldConnection, instanceId: "instance-b", deviceId: "dev-b", tlsFingerprint: "cd".repeat(32) };
      releaseSave();
      await flush();
      await new Promise(r => setTimeout(r, 850));
    });
    expect(mocks.recordWordsDelta.mock.calls[0]?.[3]).toEqual({ permit: { connection: oldConnection, signal: original.signal }, chapterId: "c1" });
    expect(mocks.reportProgress).toHaveBeenCalledWith("p1", expect.objectContaining({ chapterId: "c1", mode: "edit" }), { connection: oldConnection, signal: original.signal });
    expect(mocks.queueSync).not.toHaveBeenCalled();
    mocks.connection = oldConnection;
  });

  it("P0 保存未完成又继续编辑，旧写盘成功不能把后续新稿标为已保存或直接退出", async () => {
    let releaseSave!: () => void;
    mocks.saveDraft.mockImplementationOnce(async () => new Promise<void>(resolve => { releaseSave = resolve; }));
    const onBack = vi.fn();
    const host = mountEditor({ onBack });
    await flush(); await flush();
    const textarea = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    const edit = async (value: string) => { await act(async () => {
      setter.call(textarea, value); textarea.dispatchEvent(new Event("input", { bubbles: true })); await flush();
    }); };
    await edit("第一版待保存");
    await click(button(host, "保存草稿"));
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft.mock.calls[0][2]).toMatchObject({ content: "第一版待保存" });
    await edit("第二版仍未保存，不能丢");
    expect(host.querySelector('[aria-label="保存状态：未保存"]')).not.toBeNull();
    await act(async () => { releaseSave(); await flush(); });
    expect(textarea.value).toBe("第二版仍未保存，不能丢");
    expect(host.querySelector('[aria-label="保存状态：未保存"]')).not.toBeNull();
    await click(button(host, "返回阅读页"));
    expect(onBack).not.toHaveBeenCalled();
    expect(button(host, "保存草稿并退出")).not.toBeNull();
    await click(button(host, "保存草稿并退出"));
    expect(mocks.saveDraft.mock.calls[1][2]).toMatchObject({ content: "第二版仍未保存，不能丢" });
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("P0 自动保存和手动保存同章重叠时有序写盘，后一稿不会被先完成的旧写覆盖", async () => {
    let releaseSave!: () => void;
    mocks.saveDraft.mockImplementationOnce(async () => new Promise<void>(resolve => { releaseSave = resolve; }));
    const host = mountEditor(); await flush(); await flush();
    const textarea = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    const first = `${ORIGINAL}第一版增加文字。`;
    const second = `${first}第二版继续补写。`;
    const edit = async (value: string) => { await act(async () => {
      setter.call(textarea, value); textarea.dispatchEvent(new Event("input", { bubbles: true })); await flush();
    }); };
    await edit(first); await click(button(host, "保存草稿"));
    await edit(second);
    try {
      await act(async () => { for (const listener of [...mocks.appStateListeners]) listener("background"); await flush(); });
      expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => { releaseSave(); await flush(); await flush(); });
    }
    expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
    expect(mocks.saveDraft.mock.calls.map(args => (args[2] as { content: string }).content)).toEqual([first, second]);
    expect(mocks.saveDraft.mock.calls[0][3]).toMatchObject({expectedDraft:null});
    expect(mocks.saveDraft.mock.calls[1][3]).toMatchObject({expectedDraft:mocks.saveDraft.mock.calls[0][2]});
    expect(host.querySelector('[aria-label="保存状态：已存本机"]')).not.toBeNull();
    expect(mocks.recordWordsDelta).toHaveBeenCalledTimes(2);
    expect(mocks.recordWordsDelta.mock.calls[1][1]).toBeLessThanOrEqual(second.length - first.length);
  });

  it("P0 旧保存仍在途时撤回到原有文本，返回与后台自动保存也必须保留当前恢复意图", async () => {
    let releaseSave!: () => void;
    mocks.saveDraft.mockImplementationOnce(async () => new Promise<void>(resolve => { releaseSave = resolve; }));
    const onBack = vi.fn();
    const host = mountEditor({ onBack }); await flush(); await flush();
    const textarea = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    const edit = async (value: string) => { await act(async () => {
      setter.call(textarea, value); textarea.dispatchEvent(new Event("input", { bubbles: true })); await flush();
    }); };
    await edit(`${ORIGINAL}旧保存中增加的句子。`);
    await click(button(host, "保存草稿"));
    await edit(ORIGINAL); // 正文回到旧基线，但在途的另一个版本仍可能写入。
    await click(button(host, "返回阅读页"));
    expect(onBack).not.toHaveBeenCalled();
    expect(button(host, "保存草稿并退出")?.disabled).toBe(true);
    await act(async () => { for (const listener of [...mocks.appStateListeners]) listener("background"); await flush(); });
    await act(async () => { releaseSave(); await flush(); await flush(); });
    expect(mocks.saveDraft).toHaveBeenCalledTimes(2);
    expect(mocks.saveDraft.mock.calls[1][2]).toMatchObject({ content: ORIGINAL });
    expect(host.querySelector('[aria-label="保存状态：已存本机"]')).not.toBeNull();
    await click(button(host, "保存草稿并退出"));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("P0 口述插入触发的延迟自动保存必须写入插入后的正文，而不是旧闭包内容", async () => {
    mocks.useRealVoiceSheet = true; // real sheet and reducer; only speech/React Native are simulated.
    let finishTranscript!: (value: { text: string; onDevice: boolean }) => void;
    mocks.listenOnce.mockImplementationOnce(async () => new Promise(resolve => { finishTranscript = resolve; }));
    mocks.stopListening.mockImplementationOnce(() => finishTranscript({ text: "新的口述正文", onDevice: true }));
    const host = mountEditor(); await flush(); await flush();
    await click(button(host, "口述续写"));
    await flush(); await flush();
    expect(mocks.listenOnce).toHaveBeenCalledTimes(1);
    expect(button(host, "停止口述并预览"), host.textContent ?? "").not.toBeNull();
    await click(button(host, "停止口述并预览")); await flush(); await flush();
    expect(host.textContent).toContain("新的口述正文");
    await click(button(host, "插入到文末"));
    const textarea = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    expect(textarea.value).toContain("新的口述正文");
    await act(async () => { await new Promise(r => setTimeout(r, 1350)); });
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft.mock.calls[0][2]).toMatchObject({ content: textarea.value });
    expect(host.querySelector('[aria-label="保存状态：已存本机"]')).not.toBeNull();
  });

  it("编辑页所见快照确认失败保留更新横幅，重试真实写入成功才显示已确认", async () => {
    mocks.settingAck = null;
    mocks.setAck.mockRejectedValueOnce(new Error("disk full"));
    const host = mountEditor(); await flush(); await flush();
    await click(button(host, "更多编辑操作"));
    await click(button(host, "设定速查"));
    const banner = () => button(host, "电脑设定有更新，点击更新");
    await click(banner()); await click(button(host, "确认更新快照"));
    expect(mocks.setAck).toHaveBeenCalledWith("p1", 1_766_000_000_000, expect.objectContaining({ destination: JSON.stringify(["instance-a", "dev-a", "ab".repeat(32)]), signal: mocks.controller.signal }));
    expect(mocks.showToast).toHaveBeenCalledWith("确认状态保存失败，下次打开仍会提示更新", "danger");
    expect(banner()).not.toBeNull();
    await click(banner()); await click(button(host, "确认更新快照"));
    expect(banner()).toBeNull();
  });

  it("口述替换可以撤销，但设定速查后续插入不得被旧撤销覆盖", async()=>{
    mocks.controller=new AbortController();
    const host=mountEditor();await flush();await flush();
    const field=()=>host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!;
    const select=()=>act(async()=>{field().dispatchEvent(new CustomEvent("native-test-selection",{detail:{start:0,end:2}}));});
    await select();await click(button(host,"口述续写"));await click(button(host,"确认替换口述"));
    expect(field().value).toBe("新人物"+ORIGINAL.slice(2));
    await click(button(host,"撤销口述替换"));expect(field().value).toBe(ORIGINAL);
    await select();await click(button(host,"口述续写"));await click(button(host,"确认替换口述"));
    await click(button(host,"更多编辑操作"));await click(button(host,"设定速查"));
    const setting=host.querySelector('[role="dialog"][aria-label="设定速查"]')!;
    await click(button(setting,"人物 老周，查看详情"));
    await click(button(setting,"把 老周 提及到正文"));
    expect(field().value).toContain("老周");
    expect(field().value).not.toBe("新人物"+ORIGINAL.slice(2));
    expect(button(host,"撤销口述替换")).toBeNull();
  });
  it("录音后正文变化：旧选区替换拒绝，仍可显式追加到文末保留转写",async()=>{
    mocks.controller=new AbortController();
    const host=mountEditor();await flush();await flush();
    const field=()=>host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!;
    await act(async()=>field().dispatchEvent(new CustomEvent("native-test-selection",{detail:{start:0,end:2}})));
    await click(button(host,"口述续写"));
    const newer=ORIGINAL+"后续正文";
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!;
    await act(async()=>{setter.call(field(),newer);field().dispatchEvent(new Event("input",{bubbles:true}));await flush();});
    expect(field().value).toBe(newer);
    await click(button(host,"确认替换口述"));expect(field().value).toBe(newer);
    expect(mocks.showToast).toHaveBeenCalledWith("正文或选区已变化，可改为插入到文末，原文未修改","warn");
    await click(button(host,"确认追加口述"));expect(field().value).toBe(newer+"\n\n新人物");
  });
  it("设定速查提及到正文：追加名称且保留原内容", async () => {
    const host = mountEditor();
    await flush();
    await flush();

    await click(button(host, "更多编辑操作"));
    await click(button(host, "设定速查"));
    const setting = host.querySelector('[role="dialog"][aria-label="设定速查"]');
    expect(setting).not.toBeNull();
    await click(button(setting!, "人物 老周，查看详情"));
    await click(button(setting!, "把 老周 提及到正文"));

    const contentEl = host.querySelectorAll("textarea")[1] as HTMLTextAreaElement;
    expect(contentEl.value).toContain(ORIGINAL);
    expect(contentEl.value.endsWith("老周")).toBe(true);
  });
});



describe("R11 真实编辑器字数及手机接力状态", () => {
  async function typeBody(host: HTMLElement, body: string) {
    const field=host.querySelectorAll<HTMLTextAreaElement>("textarea")[1];
    const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,"value")!.set!;
    await act(async()=>{setter.call(field,body);field.dispatchEvent(new Event("input",{bubbles:true}));await flush();});
  }
  it.each(["local reject","scope failed","stale day"] as const)("正文实际成功，字数附属结果不能假成功或覆盖正文状态：%s", async(kind)=>{
    mocks.controller=new AbortController();
    if(kind==="local reject") mocks.recordWordsDelta.mockRejectedValueOnce(new Error("database busy"));
    else if(kind==="scope failed") mocks.recordWordsDelta.mockResolvedValueOnce({localWords:9,local:"recorded",scope:"failed"});
    else mocks.recordWordsDelta.mockRejectedValueOnce(new AppError("conflict","早期日期被保护",undefined,"stale_day"));
    const host=mountEditor();await flush();await flush();
    const body=ORIGINAL+" 本次独一份新正文。";
    await typeBody(host,body);await click(button(host,"保存草稿"));
    expect(mocks.saveDraft).toHaveBeenCalledTimes(1);
    expect(mocks.saveDraft.mock.calls[0][2]).toMatchObject({content:body});
    expect(mocks.recordWordsDelta).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("已存本机");
    expect(host.textContent).not.toContain("保存失败");
    expect((host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]).value).toBe(body);
    const notice = kind==="scope failed" ? /本机.*字数.*已记录.*电脑.*未确认/ : kind==="stale day" ? /较早日期.*今日.*保留/ : /草稿已存本机.*字数.*未确认.*可能少计/;
    expect(mocks.showToast).toHaveBeenCalledWith(expect.stringMatching(notice),"warn","top");
    await click(button(host,"保存草稿"));
    expect(mocks.recordWordsDelta).toHaveBeenCalledTimes(1); // 未重放同一不确定delta
    await typeBody(host, body+" 新句。" ); await click(button(host,"保存草稿"));
    expect(mocks.recordWordsDelta).toHaveBeenCalledTimes(2); // 新输入只产生自己的净增
    expect(mocks.recordWordsDelta.mock.calls[1][1]).toBeLessThan(mocks.recordWordsDelta.mock.calls[0][1]);
  });

  it.each([true,false])("已配对但尚无位置报告，对原稿/未知私稿不宣称同步：%s", async(known)=>{
    mocks.controller=new AbortController();
    if(!known) mocks.getDrafts.mockResolvedValueOnce({p1:{c1:{title:"本机私稿",content:"未知来源私稿",savedAt:20,baseUpdatedAt:1,baseContent:ORIGINAL}}});
    const host=mountEditor(); await flush();await flush();
    expect(mocks.reportProgress).not.toHaveBeenCalled();
    await click(button(host,"更多编辑操作"));
    expect(host.textContent).not.toContain("手机编辑位置已同步");
    expect(host.textContent).toContain(known?"手机编辑位置可回传电脑":"手机编辑位置仅本机记录");
  });

  it.each(["queued","local-only","protected-newer","queue failed","generic failed"] as const)("已配对的位置结果仅描述已发生本机状态：%s",async(kind)=>{
    mocks.controller=new AbortController();
    if(kind==="queue failed") mocks.reportProgress.mockRejectedValueOnce(new AppError("storage","queue busy",undefined,"novel_progress_queue_failed"));
    else if(kind==="generic failed") mocks.reportProgress.mockRejectedValueOnce(new Error("database busy"));
    else mocks.reportProgress.mockResolvedValueOnce({local:kind==="protected-newer"?"preserved-newer":"saved",delivery:kind});
    const host=mountEditor();await flush();await flush();
    await typeBody(host,ORIGINAL+" 新段落写作。");
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,850));});
    expect(mocks.reportProgress).toHaveBeenCalledTimes(1);
    expect(mocks.reportProgress).toHaveBeenCalledWith("p1", expect.objectContaining({chapterId:"c1",mode:"edit"}),{connection:mocks.connection,signal:mocks.controller.signal});
    await click(button(host,"更多编辑操作"));
    expect(host.textContent).not.toContain("手机编辑位置已同步");
    const expected={queued:/已入本机发送队列.*待同步/,"local-only":/编辑位置保存在本机/,"protected-newer":/较新.*位置已保留/,"queue failed":/本机.*位置已保留.*发送未提交/,"generic failed":/接力位置更新未确认/}[kind];
    expect(host.textContent).toMatch(expected);
    expect(host.textContent).toContain("未保存"); // 位置结果不替用户保存正文
    if(kind==="queued"||kind==="local-only"||kind==="protected-newer") expect(mocks.showToast).not.toHaveBeenCalledWith(expect.stringMatching(/接力位置更新未确认|发送未提交/),expect.anything(),expect.anything());
  });
});

it("长文编辑共用阅读画布：原生全文高度驱动外层滚动，不裁正文或切换输入实例", async () => {
  const host = mountEditor();
  await flush(); await flush();
  const scroll = host.querySelector('[aria-label="正文编辑"]');
  expect(scroll).not.toBeNull();
  expect(scroll?.textContent).toContain("编辑中");
  const body = host.querySelector('[aria-label^="章节正文"]') as HTMLTextAreaElement;
  expect(scroll?.contains(body)).toBe(true);
  expect(body.dataset.inputScroll).toBe("false");
  expect(body.dataset.inputHeight).toBe("240");
  expect(body.dataset.inputFontSize).toBe("19");
  const publishSize = async (height: number) => {
    await act(async () => { mocks.bodySizeChange?.({ nativeEvent: { contentSize: { width: 300, height } } }); await flush(); });
  };
  expect(mocks.bodySizeChange).not.toBeNull();
  await publishSize(5200.2);
  expect(body.dataset.inputHeight).toBe("5201");
  expect(body.value).toBe(ORIGINAL);
  expect(host.querySelector('[aria-label^="章节正文"]')).toBe(body);
  await publishSize(Number.NaN);
  expect(body.dataset.inputHeight).toBe("5201");
  await publishSize(300);
  expect(body.dataset.inputHeight).toBe("300");
  expect(mocks.saveDraft).not.toHaveBeenCalled();
});

describe("移动编辑器原提交回执真实状态呈现", () => {
  it("commit后自动刷新原提交回执；ACK丢失的独立真实回执可见，不覆写私稿或触发发送", async () => {
    mocks.controller = new AbortController();
    mocks.connection.pairingId = "receipt-generation";
    const destination = JSON.stringify([mocks.connection.instanceId, mocks.connection.deviceId, mocks.connection.tlsFingerprint]);
    const record = { projectId: "p1", chapterId: "c1", title: "已保存私稿", content: "只保留在本机的可编辑稿",
      draftSavedAt: 100, sentAt: 101, baseUpdatedAt: 1, baseContent: ORIGINAL, status: "pending" as const,
      reviewIssueIds: [], destination };
    mocks.getDrafts.mockResolvedValueOnce({ p1: { c1: { title: record.title, content: record.content,
      savedAt: record.draftSavedAt, baseUpdatedAt: 1, baseContent: ORIGINAL } } });
    mocks.getOutbox.mockResolvedValueOnce({ p1: { c1: record } });
    const identity = { v: 1 as const, projectId: "p1", chapterId: "c1", destination, pairingId: "receipt-generation",
      opId: "frozen-original-op", payloadHash: legacyDraftPayloadHash("frozen-original-op", {
        projectId: record.projectId, chapterId: record.chapterId, title: record.title, content: record.content,
        draftSavedAt: record.draftSavedAt, sentAt: record.sentAt, baseUpdatedAt: 1, baseContent: ORIGINAL, reviewIssueIds: [],
      })!, draftSavedAt: 100, sentAt: 101, acknowledged: false };
    mocks.readReceipt.mockResolvedValue(identity);
    const host = mountEditor(); await flush(); await flush();
    expect(host.textContent).toContain("本机已提交 · 传输待确认");
    expect(host.textContent).not.toContain("电脑已采纳原提交");
    expect(mocks.readReceipt).toHaveBeenLastCalledWith("p1", "c1", mocks.controller.signal, record);
    const accepted = { ...identity, remoteAvailability: "verified" as const,
      remote: { status: "applied" as const, merged: false, resolvedAt: 120, verifiedAt: 121 } };
    mocks.readReceipt.mockResolvedValue(accepted);
    await act(async () => { notifyLocalChange(); }); await flush();
    expect(host.textContent).toContain("电脑已采纳原提交 · 本机ACK未确认");
    const textarea = host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!;
    expect(textarea.value).toBe(record.content);
    expect(mocks.saveDraft).not.toHaveBeenCalled(); expect(mocks.queueSync).not.toHaveBeenCalled();
    // A fresh private edit cannot inherit the old submission's processing result.
    await act(async () => {
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, record.content + " 新私稿");
      textarea.dispatchEvent(new Event("input", { bubbles: true })); await flush();
    });
    expect(host.textContent).toContain("当前草稿未提交 · 查看原发送记录");
    expect(host.textContent).not.toContain("电脑已采纳原提交");
    await click(button(host, "查看发送状态"));
    const panel = host.querySelector('[role="dialog"][aria-label="发送状态"]')!;
    expect(panel.textContent).toContain("回执仅对应原提交");
    expect(panel.textContent).toContain("电脑已采纳原提交 · 本机ACK未确认");
    const stale = { ...accepted, remoteAvailability: "unavailable" as const };
    mocks.readReceipt.mockResolvedValue(stale);
    await act(async () => { notifyLocalChange(); }); await flush();
    expect(panel.textContent).toContain("上次确认：电脑已采纳原提交 · 当前未核验");
    expect(textarea.value).toBe(record.content + " 新私稿");
    expect(mocks.saveDraft).not.toHaveBeenCalled(); expect(mocks.queueSync).not.toHaveBeenCalled();
  });

  it("切换配对后迟到的已采纳回执不装饰原编辑器稿件，也不会引发再发送", async () => {
    mocks.controller = new AbortController();
    mocks.connection.pairingId = "pair-old";
    const destination = JSON.stringify([mocks.connection.instanceId, mocks.connection.deviceId, mocks.connection.tlsFingerprint]);
    const record = { projectId: "p1", chapterId: "c1", title: "原提交私稿", content: "原编辑器内容",
      draftSavedAt: 100, sentAt: 101, baseUpdatedAt: 1, baseContent: ORIGINAL, status: "pending" as const,
      reviewIssueIds: [], destination };
    mocks.getDrafts.mockResolvedValueOnce({ p1: { c1: { title: record.title, content: record.content, savedAt: 100,
      baseUpdatedAt: 1, baseContent: ORIGINAL } } });
    mocks.getOutbox.mockResolvedValueOnce({ p1: { c1: record } });
    const receipt: LegacyDraftReceiptEvidence = { v: 1, projectId: "p1", chapterId: "c1", destination, pairingId: "pair-old",
      opId: "original-delayed", payloadHash: legacyDraftPayloadHash("original-delayed", {
        projectId: "p1", chapterId: "c1", title: record.title, content: record.content, baseUpdatedAt: 1,
        baseContent: ORIGINAL, draftSavedAt: 100, sentAt: 101, reviewIssueIds: [],
      })!, draftSavedAt: 100, sentAt: 101, acknowledged: true, remoteAvailability: "verified",
      remote: { status: "applied", merged: false, resolvedAt: 120, verifiedAt: 121 } };
    let release!: (value: LegacyDraftReceiptEvidence) => void;
    const pending = new Promise<LegacyDraftReceiptEvidence>(resolve => { release = resolve; });
    mocks.readReceipt.mockImplementationOnce(async () => pending);
    const host = mountEditor(); await flush(); await flush();
    expect(host.textContent).toContain("正在核验发送状态");
    expect(mocks.readReceipt).toHaveBeenCalledTimes(1);
    const prior = mocks.connection;
    try {
      await act(async () => {
        const old = mocks.controller; mocks.controller = new AbortController(); old.abort();
        mocks.connection = { ...prior, instanceId: "new-instance", deviceId: "new-device", tlsFingerprint: "cd".repeat(32), pairingId: "pair-new" };
        release(receipt); await flush();
      });
      expect(host.textContent).not.toContain("电脑已采纳原提交");
      expect(host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!.value).toBe(record.content);
      expect(mocks.saveDraft).not.toHaveBeenCalled();
      expect(mocks.queueSync).not.toHaveBeenCalled();
    } finally { mocks.connection = prior; }
  });
});

describe("真实Editor焦点下仅原提交回执租约", () => {
  function receiptFixture() {
    mocks.controller = new AbortController();
    mocks.connection.pairingId = "receipt-only-pair";
    mocks.registerReceiptLease.mockReturnValue(mocks.releaseReceiptLease);
    const destination = JSON.stringify([mocks.connection.instanceId, mocks.connection.deviceId, mocks.connection.tlsFingerprint]);
    const record = { projectId: "p1", chapterId: "c1", title: "私稿", content: "编辑器内保留的原始私稿",
      draftSavedAt: 100, sentAt: 101, baseUpdatedAt: 1, baseContent: ORIGINAL, status: "pending" as const,
      destination, reviewIssueIds: [] };
    mocks.getDrafts.mockResolvedValueOnce({ p1: { c1: { title: record.title, content: record.content, savedAt: 100,
      baseUpdatedAt: 1, baseContent: ORIGINAL } } });
    mocks.getOutbox.mockResolvedValueOnce({ p1: { c1: record } });
    const proof: LegacyDraftReceiptEvidence = {
      v: 1, projectId: "p1", chapterId: "c1", destination, pairingId: "receipt-only-pair", opId: "receipt-only-op",
      payloadHash: legacyDraftPayloadHash("receipt-only-op", {
        projectId: "p1", chapterId: "c1", title: record.title, content: record.content, baseContent: ORIGINAL,
        baseUpdatedAt: 1, draftSavedAt: 100, sentAt: 101, reviewIssueIds: [],
      })!, draftSavedAt: 100, sentAt: 101, acknowledged: false,
    };
    mocks.readReceipt.mockResolvedValue(proof);
    return { record, proof };
  }
  async function nativeState(state: string) {
    await act(async () => {
      mocks.appStateValue = state;
      for (const listener of [...mocks.appStateListeners]) listener(state);
      await flush();
    });
  }

  it("后台挂载不授权，前台精确原提交授权一次；同版暂读不重启，背景撤销，重新前台需重新读取", async () => {
    mocks.appStateValue = "background";
    const { record, proof } = receiptFixture();
    const host = mountEditor(); await flush(); await flush();
    expect(mocks.registerReceiptLease).not.toHaveBeenCalled();
    expect(mocks.readReceipt).not.toHaveBeenCalled();
    await nativeState("active"); await flush();
    expect(mocks.registerReceiptLease).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", chapterId: "c1", signal: mocks.controller.signal });
    let deliver!: (receipt: LegacyDraftReceiptEvidence | null) => void;
    mocks.readReceipt.mockImplementationOnce(() => new Promise(resolve => { deliver = resolve; }));
    await act(async () => notifyLocalChange()); await flush();
    expect(host.textContent).toContain("正在核验发送状态");
    expect(mocks.releaseReceiptLease).not.toHaveBeenCalled();
    expect(mocks.registerReceiptLease).toHaveBeenCalledTimes(1);
    await act(async () => deliver(proof)); await flush();
    expect(mocks.registerReceiptLease).toHaveBeenCalledTimes(1);
    expect(mocks.releaseReceiptLease).not.toHaveBeenCalled();
    const readCount = mocks.readReceipt.mock.calls.length;
    await nativeState("background");
    expect(mocks.releaseReceiptLease).toHaveBeenCalledTimes(1);
    await nativeState("active"); await flush();
    expect(mocks.readReceipt.mock.calls.length).toBeGreaterThan(readCount);
    expect(mocks.registerReceiptLease).toHaveBeenCalledTimes(2);
    await nativeState("active"); // duplicate lifecycle callback must not start another worker
    expect(mocks.registerReceiptLease).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!.value).toBe(record.content);
    const item = mounted.pop()!;
    await act(async () => item.root.unmount()); item.host.remove();
    expect(mocks.releaseReceiptLease).toHaveBeenCalledTimes(2);
    expect(mocks.saveDraft).not.toHaveBeenCalled();
    expect(mocks.queueSync).not.toHaveBeenCalled();
    // The receipt worker never needs private manuscript text or credentials.
    expect(Object.keys(mocks.registerReceiptLease.mock.calls[0][0]).sort()).toEqual(["chapterId", "projectId", "signal"]);
  });

  it.each(["terminal", "unsupported", "read-failed", "source-aborted"] as const)(
    "非终态提交的共享租约在 %s 立即结束，保留本机编辑稿，不启动普通同步或重发", async (end) => {
    const { record, proof } = receiptFixture();
    const host = mountEditor(); await flush(); await flush();
    expect(mocks.registerReceiptLease).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", chapterId: "c1", signal: mocks.controller.signal });
    if (end === "source-aborted") {
      await act(async () => {
        const old = mocks.controller; mocks.controller = new AbortController(); old.abort(); await flush();
      });
    } else {
      if (end === "read-failed") mocks.readReceipt.mockRejectedValue(new Error("receipt read failed"));
      else if (end === "unsupported") mocks.readReceipt.mockResolvedValue({ ...proof, remoteAvailability: "unavailable" });
      else mocks.readReceipt.mockResolvedValue({ ...proof, remoteAvailability: "verified",
        remote: { status: "applied", merged: false, resolvedAt: 120, verifiedAt: 121 } });
      await act(async () => notifyLocalChange()); await flush();
    }
    expect(mocks.releaseReceiptLease).toHaveBeenCalledTimes(1);
    expect(mocks.registerReceiptLease).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll<HTMLTextAreaElement>("textarea")[1]!.value).toBe(record.content);
    expect(mocks.saveDraft).not.toHaveBeenCalled(); expect(mocks.queueSync).not.toHaveBeenCalled();
    if (end === "terminal") expect(host.textContent).toContain("电脑已采纳原提交 · 本机ACK未确认");
    if (end === "unsupported") expect(host.textContent).not.toContain("电脑已采纳原提交");
  });
});
