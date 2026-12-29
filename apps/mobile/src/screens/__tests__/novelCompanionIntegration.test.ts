/* @vitest-environment jsdom */
// 第二批 E/G 阅读页集成：本章审校入口计数 → 面板 → 带意见上下文进编辑器；
// 顶栏设定入口 → 快照状态/条目 → 定位回调不报错。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReaderScreen } from "../NovelReaderScreen";
import { AppError } from "../../lib/errors";
import type { NovelProgressReportOutcome } from "../../db/novelProgress";
import type { LegacyDraftReceiptEvidence, LegacyDraftReceiptHistoryPage } from "../../db/legacyDraftReceipts";
import type { NovelDraftOutboxMap } from "../../lib/novelDraftOutbox";
import type { NovelEditDraftMap } from "../../lib/novelEditDrafts";
import type { NovelCompanionScope } from "../../db/novels";
import type { ReviewSeenMap } from "../../lib/novelCompanion";

const syncFixture = vi.hoisted(() => ({
  controller: new AbortController(),
  readingSequence: 0,
  connection: null as { baseUrl: string; instanceId: string; deviceId: string; tlsFingerprint: string; pairingId?: string } | null,
  receiptHistory: vi.fn(async (..._args: unknown[]): Promise<LegacyDraftReceiptHistoryPage> => ({status:"available",entries:[],nextOffset:null,unreadableCount:0})),
  mirror: null as string | null,
  outbox: {} as NovelDraftOutboxMap,
  drafts: {} as NovelEditDraftMap,
  reportProgress: vi.fn(async (...args: unknown[]): Promise<NovelProgressReportOutcome> => {
    const permit=args[2] as {signal:AbortSignal}|undefined;
    return permit?.signal.aborted ? {local:"held",delivery:"protected-scope"} : {local:"saved",delivery:permit?"queued":"local-only"};
  }),
  pendingRead: null as Promise<NovelDraftOutboxMap> | null,
  pendingChapter: null as Promise<unknown> | null,
  snapshotPayload: null as string | null,
  ack: 1_766_000_000_000 as number | null,
  seen: null as ReviewSeenMap | null,
  setAck: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  saveSeen: vi.fn(async (..._args: unknown[]): Promise<void> => undefined),
  getAck: vi.fn(async (_id: string, _scope: NovelCompanionScope | null): Promise<number | null> => syncFixture.ack),
  getSeen: vi.fn(async (_id: string, _scope: NovelCompanionScope | null): Promise<ReviewSeenMap | null> => syncFixture.seen),
  showToast: vi.fn(),
}));
vi.mock("../../db/legacyDraftReceipts", async importOriginal => {
  const actual = await importOriginal<typeof import("../../db/legacyDraftReceipts")>();
  return { ...actual, listLegacyDraftReceiptHistory: syncFixture.receiptHistory };
});
vi.mock("../../db/syncConnection", () => ({ connectionSignal: () => syncFixture.controller.signal,
  loadConnection: async () => syncFixture.connection }));
vi.mock("../../db/sync", () => ({ loadNovelMirrorDestination: async () => syncFixture.mirror,
  queueNovelProgressSync: vi.fn(async () => undefined) }));
vi.mock("../../db/novelProgress", () => ({
  captureNovelProgressPermit: async (signal: AbortSignal) => {
    const connection = syncFixture.connection;
    if (!connection || signal.aborted || syncFixture.mirror !== JSON.stringify([
      connection.instanceId, connection.deviceId, connection.tlsFingerprint,
    ])) return null;
    return { connection, signal };
  },
  reportNovelProgress: syncFixture.reportProgress,
}));

const CHAPTER = {
  id: "c1", volumeId: null, title: "起雾", wordCount: 20, sortOrder: 1, updatedAt: 1,
  projectId: "p1", content: "老周守在灯塔下，望着潮水。\n\n潮水退到很远的地方。",
};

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
  reviewIssues: [
    {
      id: "i1", projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
      issueType: "continuity", type: "continuity", severity: "high",
      title: "年龄不一致", description: "前后年龄冲突。", evidence: "潮水退到很远的地方",
      suggestedAction: "统一为六十岁。", status: "open", paragraphIndex: 1, updatedAt: 100,
    },
    {
      id: "i3", projectId: "p1", chapterId: "c1", chapterTitle: "起雾",
      severity: "medium", title: "已解决问题", status: "fixed", paragraphIndex: 1, updatedAt: 200,
    },
  ],
});

// These old-native Reader fixtures deliberately do not provide native page animation.
vi.mock("../../theme/MotionProvider", () => ({ useReduceMotion: () => false }));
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
  const TextInput = (props: Record<string, unknown>) =>
    React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        (props.onChangeText as ((v: string) => void) | undefined)?.(e.target.value),
    });
  const ScrollView = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => ({ scrollTo: vi.fn(), scrollToEnd: vi.fn() }));
    return React.createElement("div", clean(props), props.children as React.ReactNode);
  });
  return {
    View: host("div"), Text: host("span"), Pressable, TextInput, ScrollView,
    ActivityIndicator: () => null,
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
  };
});

vi.mock("../../db/novels", async () => ({
  createNovelCompanionScope: (await vi.importActual<typeof import("../../db/novels")>("../../db/novels")).createNovelCompanionScope,
  captureNovelReadingEvent: (projectId: string, signal: AbortSignal) => ({ projectId, signal, epoch: "companion-fixture", sequence: ++syncFixture.readingSequence, observedAt: Date.now() }),
  captureNovelReadingSession: async (projectId: string, signal: AbortSignal) => {
    if (signal.aborted || signal !== syncFixture.controller.signal) return null;
    const connection = syncFixture.connection;
    if (!connection) return { projectId, signal, source: "local" as const, destination: null };
    const destination = JSON.stringify([connection.instanceId, connection.deviceId, connection.tlsFingerprint]);
    return syncFixture.mirror === destination ? { projectId, signal, source: "mirror" as const, destination } : null;
  },
  getNovel: async (id: string) => ({
    id, name: "雾港纪事", status: "draft", note: "", volumeCount: 0,
    chapterCount: 1, wordCount: 40, updatedAt: 1, lastChapterId: "c1",
    lastChapterNo: 1, lastChapterTitle: "起雾",
  }),
  listNovelVolumes: async () => [],
  listNovelChapters: async () => [CHAPTER],
  getNovelReadingPosition: async () => null,
  getNovelReaderSettings: async () => ({ fontSize: 17, lineHeight: 1.95, fontFamily: "serif" }),
  getNovelAnnotations: async () => ({}),
  getNovelBookmarks: async () => ({}),
  saveNovelBookmark: vi.fn(async () => ({})),
  deleteNovelBookmark: vi.fn(async () => ({})),
  getNovelChapter: async () => syncFixture.pendingChapter ?? CHAPTER,
  getNovelEditDrafts: async () => syncFixture.drafts,
  deleteNovelEditDraft: vi.fn(async () => undefined),
  saveNovelAnnotation: vi.fn(async () => ({})),
  setNovelReaderSettings: vi.fn(async () => undefined),
  setNovelReadingPosition: vi.fn(async () => "saved" as const),
  getNovelCompanionSnapshot: vi.fn(async () => ({ projectId: "p1", payload: syncFixture.snapshotPayload ?? COMPANION_PAYLOAD, generatedAt: 1_766_000_000_000 })),
  getNovelSettingAck: syncFixture.getAck,
  getNovelReviewSeen: syncFixture.getSeen,
  setNovelSettingAck: syncFixture.setAck,
  saveNovelReviewSeen: syncFixture.saveSeen,
  getNovelDraftOutbox: vi.fn(async () => syncFixture.pendingRead ?? syncFixture.outbox),
}));

vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement("div", { role: "dialog", "aria-label": props.accessibilityLabel as string }, props.children as React.ReactNode)
        : null,
  };
});
vi.mock("../../components/ConfirmSheet", () => ({ ConfirmSheet: () => null }));
vi.mock("../../components/BackButton", async () => {
  const React = await import("react");
  return { BackButton: (p: { onPress: () => void; label: string }) =>
    React.createElement("button", { "aria-label": p.label, onClick: p.onPress }, p.label) };
});
vi.mock("../../components/NovelAnnotationSheet", () => ({ NovelAnnotationSheet: () => null }));
vi.mock("../../components/NovelBookmarksList", () => ({ NovelBookmarksList: () => null }));
vi.mock("../../components/NovelChapterList", () => ({ NovelChapterList: () => null }));
vi.mock("../../components/NovelExportSheet", () => ({ NovelExportSheet: () => null }));
vi.mock("../../components/NovelReaderSettingsSheet", () => ({ NovelReaderSettingsSheet: () => null }));
vi.mock("../../components/icons/AppIcon", () => ({ AppIcon: () => null }));
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: syncFixture.showToast }) }));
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
  syncFixture.controller.abort();
  syncFixture.controller = new AbortController();
  syncFixture.connection = null;
  syncFixture.receiptHistory.mockReset(); syncFixture.receiptHistory.mockResolvedValue({status:"available",entries:[],nextOffset:null,unreadableCount:0});
  syncFixture.mirror = null;
  syncFixture.outbox = {};
  syncFixture.drafts = {};
  syncFixture.reportProgress.mockReset();
  syncFixture.reportProgress.mockImplementation(async (...args) => {
    const permit=args[2] as {signal:AbortSignal}|undefined;
    return permit?.signal.aborted ? {local:"held",delivery:"protected-scope"} : {local:"saved",delivery:permit?"queued":"local-only"};
  });
  syncFixture.pendingRead = null;
  syncFixture.pendingChapter = null;
  syncFixture.snapshotPayload = null;
  syncFixture.ack = 1_766_000_000_000;
  syncFixture.seen = null;
  syncFixture.setAck.mockReset(); syncFixture.setAck.mockResolvedValue(undefined);
  syncFixture.saveSeen.mockReset(); syncFixture.saveSeen.mockResolvedValue(undefined);
  syncFixture.getAck.mockClear(); syncFixture.getSeen.mockClear(); syncFixture.showToast.mockClear();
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
async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLButtonElement).click();
    await flush();
  });
}

describe("阅读页 E/G 接入", () => {
  it("配对切换前尚未启动的A节流请求取消，B独立打开后只向真实B上报", async () => {
    const connectionA = { baseUrl: "https://a.test:47822", instanceId: "instance-a", deviceId: "device-a", tlsFingerprint: "a".repeat(64) };
    const connectionB = { baseUrl: "https://b.test:47822", instanceId: "instance-b", deviceId: "device-b", tlsFingerprint: "b".repeat(64) };
    syncFixture.connection = connectionA;
    syncFixture.mirror = JSON.stringify([connectionA.instanceId, connectionA.deviceId, connectionA.tlsFingerprint]);
    const originalSignal = syncFixture.controller.signal;
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    const render = (version: number) => root.render(React.createElement(NovelReaderScreen, {
      projectId: "p1", initialChapterId: "c1", version, nav: { back: vi.fn(), push: vi.fn() } as never,
    }));
    // Do not race a real-clock 450ms throttle against slower test machines.
    // Only advance its actual timer after invalidating A's verified source.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => render(0));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(host.textContent).toContain("潮水退到很远的地方");
      expect(syncFixture.reportProgress).not.toHaveBeenCalled();
      await act(async () => {
        const old = syncFixture.controller;
        syncFixture.controller = new AbortController();
        old.abort();
        syncFixture.connection = connectionB;
        syncFixture.mirror = JSON.stringify([connectionB.instanceId, connectionB.deviceId, connectionB.tlsFingerprint]);
      });
      expect(originalSignal.aborted).toBe(true);
      expect(host.textContent).toContain("阅读来源已变化");
      expect(host.textContent).not.toContain("潮水退到很远的地方");
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(syncFixture.reportProgress).not.toHaveBeenCalled();

      syncFixture.pendingChapter = Promise.resolve({ ...CHAPTER, title: "乙来源章节", content: "乙电脑的独立正文。" });
      await act(async () => render(1));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
      expect(host.textContent).toContain("乙电脑的独立正文。");
      expect(host.textContent).not.toContain("潮水退到很远的地方");
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1);
      expect(syncFixture.reportProgress).toHaveBeenCalledWith("p1",
        expect.objectContaining({ chapterId: "c1", chapterTitle: "乙来源章节", mode: "read" }),
        { connection: connectionB, signal: syncFixture.controller.signal });
      expect(syncFixture.reportProgress).not.toHaveBeenCalledWith(
        expect.anything(), expect.anything(), { connection: connectionA, signal: originalSignal });
    } finally { vi.useRealTimers(); }
  });

  it.each(["held", "wrong destination", "changed draft", "exact authorized"] as const)("本机草稿 %s 不冒充其他配对的续读进度", async (kind) => {
    const connection = { baseUrl: "https://a.test:47822", instanceId: "instance-a", deviceId: "device-a", tlsFingerprint: "a".repeat(64) };
    const route = JSON.stringify([connection.instanceId, connection.deviceId, connection.tlsFingerprint]);
    syncFixture.connection = connection; syncFixture.mirror = route;
    const draft = { title: "本机稿", content: "仅本机草稿\n\n后续段落", savedAt: 5, baseUpdatedAt: 1 };
    syncFixture.drafts = { p1: { c1: draft } };
    syncFixture.outbox = { p1: { c1: {
      projectId: "p1", chapterId: "c1", title: draft.title,
      content: kind === "changed draft" ? "过时的发送稿" : draft.content,
      draftSavedAt: draft.savedAt, baseUpdatedAt: 1, sentAt: 6, status: "pending", baseContent: CHAPTER.content, reviewIssueIds: [],
      destination: kind === "wrong destination" ? JSON.stringify(["instance-b", "device-b", "b".repeat(64)]) : route,
      ...(kind === "held" ? { held: true as const } : {}),
    } } };
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    await act(async () => { root.render(React.createElement(NovelReaderScreen, {
      projectId: "p1", initialChapterId: "c1", nav: { back: vi.fn(), push: vi.fn() } as never,
    })); await flush(); await flush(); });
    expect(host.textContent).toContain("仅本机草稿");
    await act(async () => { await new Promise(r => setTimeout(r, 500)); });
    const expectedPermit = kind === "exact authorized" ? { connection, signal: syncFixture.controller.signal } : undefined;
    expect(syncFixture.reportProgress).toHaveBeenCalledWith("p1", expect.objectContaining({ chapterTitle: "本机稿", mode: "read" }), expectedPermit);
  });
  it("项目切换且章节ID相同，旧本机草稿和延迟上报不会串到新项目", async () => {
    syncFixture.drafts = { p1: { c1: { title: "旧项目草稿", content: "不可显示到另一本书", savedAt: 1, baseUpdatedAt: 1 } } };
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    const render = (projectId: string) => root.render(React.createElement(NovelReaderScreen, {
      projectId, initialChapterId: "c1", nav: { back: vi.fn(), push: vi.fn() } as never,
    }));
    await act(async () => { render("p1"); await flush(); await flush(); });
    expect(host.textContent).toContain("不可显示到另一本书");
    let finish!: (chapter: unknown) => void;
    syncFixture.pendingChapter = new Promise(resolve => { finish = resolve; });
    await act(async () => { render("p2"); await flush(); });
    expect(host.textContent).not.toContain("不可显示到另一本书");
    await act(async () => {
      finish({ ...CHAPTER, projectId: "p2", title: "乙项目章节", content: "乙项目当前正文" });
      await flush();
    });
    expect(host.textContent).toContain("乙项目当前正文");
    await act(async () => { await new Promise(r => setTimeout(r, 500)); });
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1);
    expect(syncFixture.reportProgress).toHaveBeenCalledWith("p2", expect.objectContaining({ chapterTitle: "乙项目章节" }), undefined);
  });

  it("仅显示当前镜像的本机提交；重新配对清除状态且旧异步读取不能恢复", async () => {
    const routeA = JSON.stringify(["instance-a", "device-a", "a".repeat(64)]);
    const routeB = JSON.stringify(["instance-b", "device-b", "b".repeat(64)]);
    const record = { projectId: "p1", chapterId: "c1", title: "起雾", content: "正文修订",
      draftSavedAt: 10, baseUpdatedAt: 1, sentAt: 12, status: "pending" as const, baseContent: "旧正文",
      destination: routeA, reviewIssueIds: ["i1", "i3"] };
    syncFixture.connection = { baseUrl: "https://local.test:47822", instanceId: "instance-a", deviceId: "device-a", tlsFingerprint: "a".repeat(64) };
    syncFixture.mirror = routeA;
    syncFixture.outbox = { p1: { c1: record } };
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    mounted.push({ root, host });
    await act(async () => {
      root.render(React.createElement(NovelReaderScreen, {
        projectId: "p1", initialChapterId: "c1", nav: { back: vi.fn(), push: vi.fn() } as never,
      }));
      await flush(); await flush();
    });
    const entry = button(host, "本章审校意见，1 条待处理");
    await click(entry);
    const sheet = () => host.querySelector('[role="dialog"][aria-label="本章审校意见"]');
    expect(sheet()?.textContent).toContain("已提交待接收/复核");
    expect(sheet()?.textContent).toContain("已解决");
    expect(sheet()?.textContent).not.toContain("已回传待复核");

    let finish!: (outbox: NovelDraftOutboxMap) => void;
    syncFixture.pendingRead = new Promise(resolve => { finish = resolve; });
    await click(entry); // another read remains pending
    await act(async () => {
      const old = syncFixture.controller;
      syncFixture.controller = new AbortController();
      old.abort();
      syncFixture.connection = { baseUrl: "https://second.test:47822", instanceId: "instance-b", deviceId: "device-b", tlsFingerprint: "b".repeat(64) };
      syncFixture.mirror = routeB;
      syncFixture.outbox = { p1: { c1: { ...record, destination: routeB } } };
      finish({ p1: { c1: record } }); // late A response
      syncFixture.pendingRead = null;
      await flush();
    });
    // The sheet closes on re-pair; check the entire rendered route for stale evidence.
    expect(sheet()).toBeNull();
    expect(host.textContent).not.toContain("年龄不一致");
    expect(host.textContent).not.toContain("已解决问题");
    expect(host.textContent).not.toContain("已提交待接收/复核");
    expect(button(host, "本章审校意见，1 条待处理")).toBeNull();
  });

  it("设定确认只在真实写入成功后清除；A迟响应不能确认同时间戳的B快照", async () => {
    const A = { baseUrl: "https://a.test:47822", instanceId: "instance-a", deviceId: "device-a", tlsFingerprint: "a".repeat(64) };
    const B = { baseUrl: "https://b.test:47822", instanceId: "instance-b", deviceId: "device-b", tlsFingerprint: "b".repeat(64) };
    const routeA = JSON.stringify([A.instanceId, A.deviceId, A.tlsFingerprint]);
    const routeB = JSON.stringify([B.instanceId, B.deviceId, B.tlsFingerprint]);
    syncFixture.connection = A; syncFixture.mirror = routeA; syncFixture.ack = null;
    let finishAck!: () => void;
    syncFixture.setAck.mockImplementationOnce(async () => new Promise<void>(resolve => { finishAck = resolve; }));
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    const render = (version: number) => root.render(React.createElement(NovelReaderScreen, {
      projectId: "p1", initialChapterId: "c1", version, nav: { back: vi.fn(), push: vi.fn() } as never,
    }));
    await act(async () => { render(0); await flush(); await flush(); });
    expect(syncFixture.getAck).toHaveBeenCalledWith("p1", expect.objectContaining({ destination: routeA, signal: syncFixture.controller.signal }));
    expect(syncFixture.saveSeen).toHaveBeenCalledTimes(1);
    expect(syncFixture.saveSeen.mock.calls[0][2]).toMatchObject({ destination: routeA });
    await click(button(host, "更多阅读操作")); await click(button(host, "设定速查"));
    const banner = () => button(host, "电脑设定有更新，点击更新");
    await click(banner()); await click(button(host, "确认更新快照"));
    expect(syncFixture.setAck).toHaveBeenCalledWith("p1", 1_766_000_000_000, expect.objectContaining({ destination: routeA, snapshot: expect.objectContaining({ payload: COMPANION_PAYLOAD }) }));
    expect(banner()).not.toBeNull(); // 未落盘，不假标已确认。
    const oldSignal = syncFixture.controller.signal;
    await act(async () => {
      syncFixture.controller.abort(); syncFixture.controller = new AbortController();
      syncFixture.connection = B; syncFixture.mirror = routeB;
      syncFixture.snapshotPayload = COMPANION_PAYLOAD.replaceAll("老周", "乙电脑人物");
      render(1); await flush(); await flush();
    });
    expect(oldSignal.aborted).toBe(true);
    // Reset the old sheet, even if B has a coincidentally identical entry id
    // and timestamp. Explicitly enter B's own settings snapshot.
    expect(host.querySelector('[role="dialog"][aria-label="设定速查"]')).toBeNull();
    expect(banner()).toBeNull();
    await click(button(host, "更多阅读操作")); await click(button(host, "设定速查"));
    const sheet = host.querySelector('[role="dialog"][aria-label="设定速查"]');
    expect(sheet?.textContent).toContain("乙电脑人物");
    expect(sheet?.textContent).not.toContain("老周");
    expect(banner()).not.toBeNull();
    expect(syncFixture.getAck).toHaveBeenLastCalledWith("p1", expect.objectContaining({
      destination: routeB, signal: syncFixture.controller.signal,
    }));
    await act(async () => { finishAck(); await flush(); });
    expect(banner()).not.toBeNull(); // A 成功晚应答亦不能确认 B。
    expect(syncFixture.setAck).toHaveBeenCalledTimes(1);
    await click(banner()); await click(button(host, "确认更新快照"));
    expect(syncFixture.setAck).toHaveBeenCalledTimes(2);
    expect(syncFixture.setAck.mock.calls[1][2]).toMatchObject({ destination: routeB, signal: syncFixture.controller.signal,
      snapshot: expect.objectContaining({ payload: syncFixture.snapshotPayload }) });
    expect(banner()).toBeNull();
  });

  it("审校更新失败保留未确认更新可重试，仅使用实际镜像scope写入已见状态", async () => {
    const connection = { baseUrl: "https://a.test:47822", instanceId: "instance-a", deviceId: "device-a", tlsFingerprint: "a".repeat(64) };
    const route = JSON.stringify([connection.instanceId, connection.deviceId, connection.tlsFingerprint]);
    syncFixture.connection = connection; syncFixture.mirror = route; syncFixture.seen = {};
    syncFixture.saveSeen.mockRejectedValueOnce(new Error("disk full"));
    const host = document.createElement("div"); document.body.appendChild(host);
    const root = createRoot(host); mounted.push({ root, host });
    await act(async () => { root.render(React.createElement(NovelReaderScreen, {
      projectId: "p1", initialChapterId: "c1", nav: { back: vi.fn(), push: vi.fn() } as never,
    })); await flush(); await flush(); });
    expect(syncFixture.saveSeen).not.toHaveBeenCalled();
    await click(button(host, "本章审校意见，1 条待处理"));
    const banner = () => button(host, "电脑端审校有 2 条更新，点击更新已读状态");
    await click(banner());
    expect(syncFixture.saveSeen).toHaveBeenCalledWith("p1", expect.objectContaining({ i1: expect.anything(), i3: expect.anything() }), expect.objectContaining({ destination: route }));
    expect(syncFixture.showToast).toHaveBeenCalledWith("审校已读状态保存失败，请重试", "danger");
    expect(banner()).not.toBeNull();
    await click(banner());
    expect(banner()).toBeNull();
  });

  it("Reader实时审校刷新期间保留详情并停用旧关联，原证据失效不关闭详情",async()=>{
    const route=JSON.stringify(["instance-a","device-a","a".repeat(64)]);
    syncFixture.connection={baseUrl:"https://local.test:47822",instanceId:"instance-a",deviceId:"device-a",tlsFingerprint:"a".repeat(64)};
    syncFixture.mirror=route;
    const record={projectId:"p1",chapterId:"c1",title:"起雾",content:"正文修订",draftSavedAt:10,baseUpdatedAt:1,
      sentAt:12,status:"pending" as const,baseContent:"旧正文",destination:route,reviewIssueIds:["i1"]};
    syncFixture.outbox={p1:{c1:record}};
    const host=document.createElement("div");document.body.appendChild(host);
    const root=createRoot(host);mounted.push({root,host});
    const push=vi.fn();
    const render=async(version:number)=>{
      await act(async()=>root.render(React.createElement(NovelReaderScreen,{projectId:"p1",initialChapterId:"c1",version,nav:{push,back:vi.fn()} as never})));
      await flush();await flush();
    };
    await render(0);
    await click(button(host,"本章审校意见，1 条待处理"));
    const sheet=()=>host.querySelector('[role="dialog"][aria-label="本章审校意见"]')!;
    await click(button(sheet(),"连续性发现，严重，年龄不一致，状态已提交待接收/复核"));
    expect(sheet().textContent).toContain("原文证据");
    let release!:(outbox:NovelDraftOutboxMap)=>void;
    syncFixture.pendingRead=new Promise(resolve=>{release=resolve});
    try{
      await render(1);
      expect(sheet().textContent).toContain("年龄不一致");
      expect(sheet().textContent).toContain("提交状态待核实");
      expect(button(sheet(),"在草稿中修改该意见")?.disabled).toBe(true);
      await click(button(sheet(),"在草稿中修改该意见"));
      expect(push).not.toHaveBeenCalled();
      syncFixture.pendingRead=null;await act(async()=>release(syncFixture.outbox));await flush();await flush();
      expect(sheet().textContent).toContain("已提交待接收/复核");
    }finally{syncFixture.pendingRead=null;release(syncFixture.outbox)}
    const payload=JSON.parse(COMPANION_PAYLOAD);
    payload.reviewIssues[0].evidence="本章已不存在的独一份证据";
    syncFixture.snapshotPayload=JSON.stringify(payload);
    await render(2);
    expect(sheet().textContent).toContain("本章已不存在的独一份证据");
    await click(button(sheet(),"在正文中定位该意见"));
    expect(sheet().textContent).toContain("本章已不存在的独一份证据");
    expect(syncFixture.showToast).toHaveBeenCalledWith("原文证据不存在或定位不唯一，意见仍保留在当前面板","warn");
    await click(button(sheet(),"关闭审校意见"));
    expect(host.querySelector('[role="dialog"][aria-label="本章审校意见"]')).toBeNull();
  });

  it("审校入口计数并带意见上下文跳转编辑器；设定入口可打开并定位", async () => {
    const push = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => {
      root.render(
        React.createElement(NovelReaderScreen, {
          projectId: "p1", initialChapterId: "c1",
          nav: { back: vi.fn(), push } as never,
        }),
      );
      await flush();
      await flush();
    });
    mounted.push({ root, host });

    // 本章 1 条未解决（另 1 条已解决）
    const entry = button(host, "本章审校意见，1 条待处理");
    expect(entry).not.toBeNull();
    await click(entry);
    const sheet = host.querySelector('[role="dialog"][aria-label="本章审校意见"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain("年龄不一致");
    expect(sheet!.textContent).toContain("已解决");

    await click(button(sheet!, "连续性发现，严重，年龄不一致，状态待修改"));
    expect(sheet!.textContent).toContain("修改建议");
    await click(button(sheet!, "在草稿中修改该意见"));

    const editorCall = push.mock.calls.find((c) => c[0] === "novel_editor");
    expect(editorCall).toBeDefined();
    expect(editorCall?.[4]).toMatchObject({
      projectId: "p1",
      chapterId: "c1",
      novelReviewIssueId: "i1",
      novelReviewIssueTitle: "年龄不一致",
      novelReviewEvidence: "潮水退到很远的地方",
      novelReviewSuggestion: "统一为六十岁。",
    });

    // 设定入口（顶栏按 L 原型只保留返回/标题/听稿，其余入口收进更多菜单）
    await click(button(host, "更多阅读操作"));
    await click(button(host, "设定速查"));
    const setting = host.querySelector('[role="dialog"][aria-label="设定速查"]');
    expect(setting).not.toBeNull();
    expect(setting!.textContent).toContain("老周");
    await click(button(setting!, "人物 老周，查看详情"));
    await click(button(setting!, "在正文中定位 老周"));
    // 定位后关闭面板（不抛错即通过）
    expect(host.querySelector('[role="dialog"][aria-label="设定速查"]')).toBeNull();
  });
});

describe("R11 阅读位置失败及真实当前段重试",()=>{
  async function openReader() {
    syncFixture.connection={baseUrl:"https://a.test:47822",instanceId:"instance-a",deviceId:"device-a",tlsFingerprint:"a".repeat(64)};
    syncFixture.mirror=JSON.stringify(["instance-a","device-a","a".repeat(64)]);
    const host=document.createElement("div");document.body.appendChild(host);
    const root=createRoot(host);mounted.push({root,host});
    await act(async()=>{root.render(React.createElement(NovelReaderScreen,{projectId:"p1",initialChapterId:"c1",nav:{back:vi.fn(),push:vi.fn()} as never}));await flush();await flush();});
    expect(host.textContent).toContain("潮水退到很远的地方");
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,500));});
    return {host,root};
  }
  it("本机位置已保留但queue失败：只提示一回，用户原地显式重试用同一捕获许可",async()=>{
    syncFixture.reportProgress.mockRejectedValueOnce(new AppError("storage","queue busy",undefined,"novel_progress_queue_failed"));
    const {host}=await openReader();
    const first=syncFixture.reportProgress.mock.calls[0];
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1);
    expect(syncFixture.showToast).toHaveBeenCalledWith(expect.stringMatching(/本机.*接力位置已保留.*发送未提交/),"warn","top");
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,510));});
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1); // 不因状态渲染无限自动重试
    await click(button(host,"更多阅读操作"));
    let finish!: (value:NovelProgressReportOutcome)=>void;
    syncFixture.reportProgress.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const retry=button(host,"重试接力位置");expect(retry).not.toBeNull();
    try {
      await act(async()=>{retry!.click();retry!.click();await flush();});
      expect(syncFixture.reportProgress).toHaveBeenCalledTimes(2);
      expect(syncFixture.reportProgress.mock.calls[1]).toEqual(first); // same project, chapter, para, permit; no recapture
      expect(button(host,"重试接力位置")?.disabled).toBe(true);
    } finally {await act(async()=>{finish?.({local:"saved",delivery:"queued"});await flush();});}
    expect(button(host,"重试接力位置")).toBeNull();
    expect(syncFixture.showToast).toHaveBeenLastCalledWith(expect.stringMatching(/已入本机发送队列.*待同步/),expect.anything(),expect.anything());
  });
  it("普通本机位置写入未知只提示未确认而非保存成功，原许可失效不再提供旧位置重试",async()=>{
    syncFixture.reportProgress.mockRejectedValueOnce(new Error("storage busy"));
    const {host}=await openReader();
    expect(syncFixture.showToast).toHaveBeenCalledWith(expect.stringMatching(/接力位置更新未确认/),"warn","top");
    await click(button(host,"更多阅读操作"));
    expect(button(host,"重试接力位置")).not.toBeNull();
    await act(async()=>{
      syncFixture.controller.abort();syncFixture.controller=new AbortController();
      syncFixture.connection={baseUrl:"https://b.test:47822",instanceId:"instance-b",deviceId:"device-b",tlsFingerprint:"b".repeat(64)};
      syncFixture.mirror=JSON.stringify(["instance-b","device-b","b".repeat(64)]);await flush();
    });
    expect(button(host,"重试接力位置")).toBeNull();
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1);
  });
  it("已保护较新位置不是写入失败，无手动错误重试入口",async()=>{
    syncFixture.reportProgress.mockResolvedValueOnce({local:"preserved-newer",delivery:"protected-newer"});
    const {host}=await openReader(); await click(button(host,"更多阅读操作"));
    expect(button(host,"重试接力位置")).toBeNull();
    expect(syncFixture.showToast).not.toHaveBeenCalledWith(expect.stringMatching(/接力位置更新未确认|发送未提交/),expect.anything(),expect.anything());
  });
  it("已启动的A接力请求在换源后晚失败，不显示A错误/重试且B真实入口仍可使用",async()=>{
    let fail!: (reason:Error)=>void;
    syncFixture.reportProgress.mockImplementationOnce(()=>new Promise((_resolve,reject)=>{fail=reject;}));
    const {host,root}=await openReader();
    const old = syncFixture.controller;
    const connectionA=syncFixture.connection;
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(1);
    expect(syncFixture.reportProgress).toHaveBeenCalledWith("p1",expect.objectContaining({chapterId:"c1"}),
      {connection:connectionA,signal:old.signal});
    const connectionB={baseUrl:"https://b.test:47822",instanceId:"instance-b",deviceId:"device-b",tlsFingerprint:"b".repeat(64)};
    await act(async()=>{
      syncFixture.controller=new AbortController();
      old.abort();
      syncFixture.connection=connectionB;
      syncFixture.mirror=JSON.stringify(["instance-b","device-b","b".repeat(64)]);
      await flush();
    });
    expect(host.textContent).toContain("阅读来源已变化");
    expect(button(host,"更多阅读操作")).toBeNull();
    expect(button(host,"重试接力位置")).toBeNull();
    expect(old.signal.aborted).toBe(true);

    syncFixture.pendingChapter=Promise.resolve({...CHAPTER,title:"新电脑章节",content:"新来源正文。"});
    await act(async()=>{root.render(React.createElement(NovelReaderScreen,{projectId:"p1",initialChapterId:"c1",version:1,
      nav:{back:vi.fn(),push:vi.fn()} as never}));await flush();await flush();});
    expect(host.textContent).toContain("新来源正文。");
    await act(async()=>{await new Promise(resolve=>setTimeout(resolve,500));});
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(2);
    expect(syncFixture.reportProgress.mock.calls[1]).toEqual(["p1",expect.objectContaining({chapterId:"c1",chapterTitle:"新电脑章节",mode:"read"}),
      {connection:connectionB,signal:syncFixture.controller.signal}]);
    // Fail the actual in-flight A request only AFTER B's own report is shown.
    await act(async()=>{fail(new Error("late A failure"));await flush();});
    await click(button(host,"更多阅读操作"));
    expect(button(host,"重试接力位置")).toBeNull();
    expect(syncFixture.showToast).not.toHaveBeenCalledWith(expect.stringMatching(/接力位置更新未确认|发送未提交/),expect.anything(),expect.anything());
    expect(syncFixture.reportProgress).toHaveBeenCalledTimes(2);
  });
});

describe("Reader审校面板的原提交回执历史", () => {
  it("原提交真实状态与审校意见独立；ACK丢失真实远端可见、缓存标上次确认、分页与配对隔离", async () => {
    const destination = JSON.stringify(["instance-a", "device-a", "a".repeat(64)]);
    syncFixture.connection = { baseUrl: "https://local.test:47822", instanceId: "instance-a",
      deviceId: "device-a", tlsFingerprint: "a".repeat(64), pairingId: "pair-a" };
    syncFixture.mirror = destination;
    const base: LegacyDraftReceiptEvidence = { v: 1, projectId: "p1", chapterId: "c1", destination, pairingId: "pair-a",
      opId: "original-applied", payloadHash: "1".repeat(64), draftSavedAt: 100, sentAt: 101, acknowledged: false,
      remote: { status: "applied", merged: true, resolvedAt: 111, verifiedAt: 112 }, remoteAvailability: "verified" };
    const cached: LegacyDraftReceiptEvidence = { ...base, opId: "original-cached", payloadHash: "2".repeat(64), acknowledged: true,
      remote: { status: "rejected", merged: false, resolvedAt: 109, verifiedAt: 112 }, remoteAvailability: "unavailable" };
    const superseded: LegacyDraftReceiptEvidence = { ...base, opId: "original-other", payloadHash: "3".repeat(64), acknowledged: true,
      remote: { status: "superseded", merged: false, resolvedAt: 110, verifiedAt: 112 } };
    syncFixture.receiptHistory.mockImplementation(async (...args) => args[4] === 0
      ? { status: "available", entries: [base, cached], nextOffset: 5, unreadableCount: 3 }
      : { status: "available", entries: [superseded], nextOffset: null, unreadableCount: 0 });
    const host = document.createElement("div"); document.body.appendChild(host); const root = createRoot(host);
    const nav = { back: vi.fn(), push: vi.fn() };
    mounted.push({ root, host });
    await act(async () => root.render(React.createElement(NovelReaderScreen, { projectId: "p1", initialChapterId: "c1", nav: nav as never })));
    await flush(); await flush();
    await click(button(host, "本章审校意见，1 条待处理"));
    const sheet = host.querySelector('[role="dialog"][aria-label="本章审校意见"]')!;
    expect(sheet.textContent).toContain("年龄不一致");
    expect(sheet.textContent).toContain("待修改");
    expect(syncFixture.receiptHistory).not.toHaveBeenCalled();
    const dialogs = host.querySelectorAll('[role="dialog"]').length;
    await click(button(sheet, "原提交回执历史")); await flush();
    expect(syncFixture.receiptHistory).toHaveBeenLastCalledWith("p1", "c1", syncFixture.controller.signal, 5, 0);
    expect(sheet.textContent).toContain("电脑已采纳原提交（合并） · 本机ACK未确认");
    expect(sheet.textContent).toContain("上次确认：电脑已退回原提交 · 当前未核验");
    expect(sheet.textContent).toContain("3 条历史记录无法核验");
    expect(sheet.textContent).toContain("待修改"); // a manuscript receipt never resolves an issue
    expect(host.querySelectorAll('[role="dialog"]').length).toBe(dialogs);
    await click(button(sheet, "查看原提交回执：original-applied"));
    expect(sheet.textContent).toContain(base.payloadHash);
    expect(sheet.textContent).toContain("另一独立证据");
    expect(sheet.textContent).toContain("最近核验时间");
    await click(button(sheet, "回执历史下一页")); await flush();
    expect(syncFixture.receiptHistory).toHaveBeenLastCalledWith("p1", "c1", syncFixture.controller.signal, 5, 5);
    expect(sheet.textContent).toContain("原提交已被后续稿替代");
    expect(sheet.textContent).not.toContain("电脑已采纳原提交");
    await act(async () => {
      const old = syncFixture.controller; syncFixture.controller = new AbortController(); old.abort();
      syncFixture.connection = { ...syncFixture.connection!, instanceId: "instance-b", pairingId: "pair-b", tlsFingerprint: "b".repeat(64) };
      syncFixture.mirror = JSON.stringify(["instance-b", "device-a", "b".repeat(64)]);
      await flush();
    });
    expect(host.textContent).not.toContain("原提交已被后续稿替代");
    expect(host.textContent).not.toContain(base.payloadHash);
    expect(nav.push).not.toHaveBeenCalled();
  });
});
