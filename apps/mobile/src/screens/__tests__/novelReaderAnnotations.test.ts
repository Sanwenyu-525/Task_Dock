/* @vitest-environment jsdom */
// 阅读页「摘录与想法」集成契约（v1.7）：
// 点段落开面板 → 输入原地计数 → 写盘失败保面板保输入并提示 → 保存成功关面板；
// 已有摘录面板删除二次确认（取消回面板保留输入 / 确认删除）；
// 目录抽屉「目录 / 摘录与想法」页签、数量徽标、stale 不误跳只提示、列表删除二次确认。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReaderScreen } from "../NovelReaderScreen";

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
  annotations: {} as Record<string, Record<string, Record<string, { excerpt: string; note: string; savedAt: number }>>>,
  drafts: {} as Record<string, Record<string, unknown>>,
  saveFails: false,
  deleteFails: false,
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
      onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => onChangeText?.(event.target.value),
    });
  };
  const ScrollView = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => ({ scrollTo: () => undefined, scrollToEnd: () => undefined }));
    return React.createElement("div", clean(props), props.children as React.ReactNode);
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

vi.mock("../../db/novels", () => ({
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
  getNovelAnnotations: async () => state.annotations,
  getNovelBookmarks: async () => ({}),
  saveNovelBookmark: vi.fn(async () => ({})),
  deleteNovelBookmark: vi.fn(async () => ({})),
  getNovelChapter: async (id: string) => CHAPTER_DATA[id] ?? null,
  getNovelEditDrafts: async () => state.drafts,
  deleteNovelEditDraft: vi.fn(async () => undefined),
  saveNovelAnnotation: vi.fn(
    async (
      projectId: string,
      chapterId: string,
      paraIndex: number,
      input: { excerpt: string; note: string; savedAt: number },
    ) => {
      if (state.saveFails) throw new Error("disk full");
      const next = {
        ...state.annotations,
        [projectId]: {
          ...(state.annotations[projectId] ?? {}),
          [chapterId]: {
            ...((state.annotations[projectId] ?? {})[chapterId] ?? {}),
            [String(paraIndex)]: { excerpt: input.excerpt, note: input.note, savedAt: input.savedAt },
          },
        },
      };
      state.annotations = next;
      return next;
    },
  ),
  deleteNovelAnnotation: vi.fn(async (projectId: string, chapterId: string, paraIndex: number) => {
    if (state.deleteFails) throw new Error("disk full");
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
  setNovelReadingPosition: vi.fn(async () => undefined),
  // 第二批 E/G：默认无快照、无 ack/seen/outbox 关联，避免干扰摘录测试。
  getNovelCompanionSnapshot: vi.fn(async () => null),
  getNovelSettingAck: vi.fn(async () => null),
  getNovelReviewSeen: vi.fn(async () => null),
  setNovelSettingAck: vi.fn(async () => undefined),
  saveNovelReviewSeen: vi.fn(async () => undefined),
  getNovelDraftOutbox: vi.fn(async () => ({})),
}));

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
  state.annotations = {};
  state.drafts = {};
  state.saveFails = false;
  state.deleteFails = false;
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

function typeNote(host: HTMLElement, text: string) {
  const input = host.querySelector('textarea[aria-label="想法"]') as HTMLTextAreaElement | null;
  expect(input).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input, text);
    input!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("阅读页摘录与想法（v1.7）", () => {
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
    await click(button(sheet!, "保存摘录"));
    expect(state.showToast).toHaveBeenLastCalledWith("想法已保存在本机");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();
    expect(state.annotations.p1.c1["0"].excerpt).toBe("潮水退到很远的地方。");
    expect(state.annotations.p1.c1["0"].note).toBe("潮声像在提醒她");
    // 保存后段落出现想法条，点它可重新编辑
    expect(button(host, "编辑这段的想法：潮声像在提醒她")).not.toBeNull();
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
    await click(button(host, "第 1 段，点击摘录或写想法"));
    const sheet = host.querySelector<HTMLElement>('[role="dialog"][aria-label="摘录与想法"]')!;
    expect(sheet.textContent).toContain("摘录与想法");
    expect(sheet.textContent).toContain("3 / 500");
    expect(button(sheet, "保存修改")).not.toBeNull();
    typeNote(host, "改了但还没保存");

    await click(button(sheet, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]');
    expect(confirm).not.toBeNull();
    expect(confirm!.textContent).toContain("删除这条摘录？");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).toBeNull();

    // 取消：回到面板，保留未保存的输入，原摘录仍在
    await click(button(confirm!, "保留"));
    const back = host.querySelector<HTMLTextAreaElement>(
      '[role="dialog"][aria-label="摘录与想法"] textarea[aria-label="想法"]',
    );
    expect(back).not.toBeNull();
    expect(back!.value).toBe("改了但还没保存");
    expect(state.annotations.p1.c1["0"].note).toBe("旧想法");

    // 再删除并确认
    await click(button(host, "删除这条摘录与想法"));
    const confirm2 = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    await click(button(confirm2, "删除摘录"));
    expect(state.showToast).toHaveBeenLastCalledWith("已删除摘录");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(state.annotations).toEqual({});
    expect(button(host, "编辑这段的想法：旧想法")).toBeNull();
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
    await click(button(host, "第 1 段，点击摘录或写想法"));
    await click(button(host, "删除这条摘录与想法"));
    const confirm = host.querySelector<HTMLElement>('[role="dialog"][aria-label="删除摘录确认"]')!;
    state.deleteFails = true;
    await click(button(confirm, "删除摘录"));
    expect(state.showToast).toHaveBeenLastCalledWith("本机存储不可用，未能删除摘录", "danger", "top");
    expect(state.annotations.p1.c1["0"].note).toBe("旧想法");
    expect(host.querySelector('[role="dialog"][aria-label="摘录与想法"]')).not.toBeNull();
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
    await click(button(notesDrawer, "定位到第 2 段摘录，原段落已变化"));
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
    await click(button(listAgain, "定位到第 1 段摘录"));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });
});