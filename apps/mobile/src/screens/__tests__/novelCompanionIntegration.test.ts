/* @vitest-environment jsdom */
// 第二批 E/G 阅读页集成：本章审校入口计数 → 面板 → 带意见上下文进编辑器；
// 顶栏设定入口 → 快照状态/条目 → 定位回调不报错。
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { NovelReaderScreen } from "../NovelReaderScreen";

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

vi.mock("../../db/novels", () => ({
  getNovel: async () => ({
    id: "p1", name: "雾港纪事", status: "draft", note: "", volumeCount: 0,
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
  getNovelChapter: async () => CHAPTER,
  getNovelEditDrafts: async () => ({}),
  deleteNovelEditDraft: vi.fn(async () => undefined),
  saveNovelAnnotation: vi.fn(async () => ({})),
  setNovelReaderSettings: vi.fn(async () => undefined),
  setNovelReadingPosition: vi.fn(async () => undefined),
  getNovelCompanionSnapshot: vi.fn(async () => ({ projectId: "p1", payload: COMPANION_PAYLOAD, generatedAt: 1_766_000_000_000 })),
  getNovelSettingAck: vi.fn(async () => 1_766_000_000_000),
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
vi.mock("../../feedback/ToastProvider", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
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

    // 设定入口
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
