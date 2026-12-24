/* @vitest-environment jsdom */
// 编辑器 G 集成：审校上下文条；保存/自动入队/手动发送携带 baseContent 与 reviewIssueIds；
// 设定速查「提及到正文」插入名称且不丢既有内容。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelEditorScreen } from "../NovelEditorScreen";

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
  saveDraft: vi.fn(async (..._args: unknown[]) => undefined),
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
  queueSync: vi.fn(async (record: unknown) => record),
  setAck: vi.fn(async () => undefined),
  recordWordsDelta: vi.fn(async (_projectId: string, _delta: number) => 0),
  reportProgress: vi.fn(async () => undefined),
  consumeHandoff: vi.fn(() => null),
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
  const TextInput = (props: Record<string, unknown>) =>
    React.createElement("textarea", {
      ...clean(props),
      value: props.value as string,
      onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) =>
        (props.onChangeText as ((v: string) => void) | undefined)?.(e.target.value),
    });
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
    AppState: { addEventListener: vi.fn(() => ({ remove: vi.fn() })), currentState: "active" },
    BackHandler: { addEventListener: vi.fn(() => ({ remove: vi.fn() })) },
    StyleSheet: { create: (v: unknown) => v, hairlineWidth: 1, absoluteFillObject: {} },
    useWindowDimensions: () => ({ width: 390, height: 780 }),
  };
});

vi.mock("../../db/novels", () => ({
  getNovel: async () => ({
    id: "p1", name: "雾港纪事", status: "draft", note: "", volumeCount: 0,
    chapterCount: 1, wordCount: 40, updatedAt: 1, lastChapterId: "c1",
    lastChapterNo: 1, lastChapterTitle: "起雾",
  }),
  getNovelChapter: async () => ({
    id: "c1", volumeId: null, title: "起雾", wordCount: 20, sortOrder: 1,
    updatedAt: 1, projectId: "p1", content: ORIGINAL,
  }),
  getNovelEditDrafts: async () => ({}),
  listNovelChapters: async () => [{ id: "c1", title: "起雾", sortOrder: 1 }],
  getNovelDraftOutbox: async () => ({}),
  getNovelCompanionSnapshot: async () => ({
    projectId: "p1", payload: COMPANION_PAYLOAD, generatedAt: 1_766_000_000_000,
  }),
  getNovelSettingAck: async () => 1_766_000_000_000,
  setNovelSettingAck: mocks.setAck,
  saveNovelEditDraft: mocks.saveDraft,
  saveNovelDraftOutboxRecord: mocks.saveOutbox,
  deleteNovelDraftOutboxRecord: vi.fn(async () => ({})),
}));

vi.mock("../../db/sync", () => ({
  queueNovelDraftSync: mocks.queueSync,
  removeNovelDraftSync: vi.fn(async () => undefined),
}));
vi.mock("../../db/syncConnection", () => ({
  loadConnection: vi.fn(async () => ({ baseUrl: "https://sync.example", tlsFingerprint: "ab".repeat(32) })),
}));
vi.mock("../../db/novelProgress", () => ({
  recordNovelDailyWordsDelta: mocks.recordWordsDelta,
  reportNovelProgress: mocks.reportProgress,
}));
vi.mock("../../lib/novelHandoffLaunch", () => ({
  consumePendingHandoffTarget: mocks.consumeHandoff,
}));
vi.mock("../../lib/readAloudEngine", () => ({
  getReadAloudCapabilities: vi.fn(async () => ({ available: false, reason: "test" })),
  speakParagraph: vi.fn(async () => undefined),
  stopReadAloud: vi.fn(),
}));
vi.mock("../../modules/speech-recognition", () => ({
  getSpeechCapabilities: vi.fn(async () => ({ available: true, permission: true })),
  listenOnce: vi.fn(async () => ({ text: "", onDevice: false })),
  stopSpeechListening: vi.fn(),
  cancelSpeechListening: vi.fn(),
}));
vi.mock("../../db/notes", () => ({
  createNote: vi.fn(async () => ({ id: "note-1" })),
}));
vi.mock("../../lib/sync/connectionState", () => ({ isLegacyConnection: () => false }));
vi.mock("../../lib/sync/localChange", () => ({ notifyLocalChange: vi.fn() }));
vi.mock("../../components/BottomSheet", async () => {
  const React = await import("react");
  return {
    BottomSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement("div", { role: "dialog", "aria-label": props.accessibilityLabel as string }, props.children as React.ReactNode)
        : null,
  };
});
vi.mock("../../components/ConfirmSheet", async () => {
  const React = await import("react");
  return {
    ConfirmSheet: (props: Record<string, unknown>) =>
      props.visible
        ? React.createElement(
            "div",
            { role: "dialog", "aria-label": props.accessibilityLabel as string },
            React.createElement("button", { "aria-label": props.confirmLabel as string, onClick: props.onConfirm as () => void }, "确认"),
          )
        : null,
  };
});
vi.mock("../../components/BackButton", () => ({ BackButton: () => null }));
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
  vi.clearAllMocks();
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

describe("编辑器审校上下文与草稿回传", () => {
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

    // 已配对且内容相对基线变化：自动入队
    expect(mocks.saveOutbox).toHaveBeenCalledTimes(1);
    const outboxArg = mocks.saveOutbox.mock.calls[0][2] as Record<string, unknown>;
    expect(outboxArg.baseContent).toBe(ORIGINAL);
    expect(outboxArg.reviewIssueIds).toEqual(["i1"]);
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
    expect(mocks.saveOutbox).toHaveBeenCalledTimes(2);
    const manualArg = mocks.saveOutbox.mock.calls[1][2] as Record<string, unknown>;
    expect(manualArg.baseContent).toBe(ORIGINAL);
    expect(manualArg.reviewIssueIds).toEqual(["i1"]);
    expect(mocks.queueSync).toHaveBeenCalledTimes(2);
  });

  it("设定速查提及到正文：追加名称且保留原内容", async () => {
    const host = mountEditor();
    await flush();
    await flush();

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


