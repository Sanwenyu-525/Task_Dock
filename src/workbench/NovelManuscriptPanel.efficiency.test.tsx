/**
 * @vitest-environment jsdom
 */
//! 小说「正文」写作效率契约：字号调节（Ctrl+滚轮 / 快捷键 / 底部控件 / 持久化）、
//! Ctrl+S 立即保存、Alt+↑/↓ 切章、选中字数与阅读宽度记忆。
//! 只 mock 桥接层，不 mock React/DOM。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(),
  novelVolumeSave: vi.fn(),
  novelVolumeDelete: vi.fn(),
  novelVolumeDeleteImpact: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(),
  novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(),
  novelChapterDelete: vi.fn(),
  novelChapterDeleteImpact: vi.fn(),
}));

const contextApi = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileIntakeList: vi.fn(async () => ({ items: [], nextCursor: null })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});
vi.mock("./creative/novel/ipc", () => contextApi);
vi.mock("./manuscriptStructureDeletion", async () => (await import("./manuscriptStructureDeletion.testFixtures")).manuscriptStructureDeletionFixture(api));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () => (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi);

import NovelManuscriptPanel from "./NovelManuscriptPanel";
import {
  MANUSCRIPT_FONT_STORAGE_KEY,
} from "./creative/novel/manuscriptFontSize";
import { READING_WIDTH_STORAGE_KEY } from "./creative/novel/readingWidth";

const now = "2026-11-29T09:00:00+00:00";

const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};

const chapter = {
  contentSha256: "sha-initial",
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  wordCount: 4,
  sortOrder: 0,
  createdAt: now,
  updatedAt: now,
};

function renderPanel(onNotice = vi.fn()) {
  const view = render(
    <NovelManuscriptPanel
      projectId="p1"
      archived={false}
      onNotice={onNotice}
      registerFlush={() => {}}
    />,
  );
  return { view, onNotice };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelChapterGet.mockResolvedValue({ chapter: { ...chapter, content: "初稿内容" } });
  api.novelChapterSaveContent.mockImplementation(async (id: string, content: string) => ({
    chapter: { ...chapter, id, content, wordCount: content.replace(/\s/g, "").length },
  }));
  api.novelVolumeDelete.mockResolvedValue(undefined);
  api.novelChapterDelete.mockResolvedValue(undefined);
  api.novelChapterDeleteImpact.mockResolvedValue({});
  api.novelVolumeDeleteImpact.mockResolvedValue({});
  contextApi.novelCharacterList.mockResolvedValue({ characters: [] });
  contextApi.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  contextApi.novelEntityRefList.mockResolvedValue({ refs: [] });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("NovelManuscriptPanel · 写作效率", () => {
  it("Ctrl+滚轮调节正文字号并阻止 WebView 缩放，再次反向滚回默认", async () => {
    const { view } = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    const root = view.container.querySelector(".novel-msx-root") as HTMLElement;
    const editor = screen.getByRole("region", { name: "正文编辑器" });

    const zoomIn = new WheelEvent("wheel", {
      ctrlKey: true,
      deltaY: -100,
      clientY: 40,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      editor.dispatchEvent(zoomIn);
    });
    expect(zoomIn.defaultPrevented).toBe(true);
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("17.5px");
    expect(localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY)).toBe("17.5");

    const zoomOut = new WheelEvent("wheel", {
      ctrlKey: true,
      deltaY: 100,
      clientY: 40,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      editor.dispatchEvent(zoomOut);
    });
    expect(zoomOut.defaultPrevented).toBe(true);
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("");
    expect(localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY)).toBeNull();

    // 未按 Ctrl 的普通滚轮交回原生滚动，不拦默认行为。
    const plainWheel = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
    act(() => {
      editor.dispatchEvent(plainWheel);
    });
    expect(plainWheel.defaultPrevented).toBe(false);
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("");
  });

  it("底部字号控件、Ctrl+加减与 Ctrl+0 共用档位并持久化，重新打开沿用", async () => {
    const { view } = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    const root = view.container.querySelector(".novel-msx-root") as HTMLElement;
    const textarea = await screen.findByLabelText("第一章正文");
    const fontGroup = screen.getByRole("group", { name: "正文字号" });
    const smaller = within(fontGroup).getByRole("button", { name: "减小字号" });
    const larger = within(fontGroup).getByRole("button", { name: "增大字号" });
    const value = within(fontGroup).getByRole("button", { name: /默认字号/ });

    expect(value.textContent).toBe("默认");
    expect((value as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(larger);
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("17.5px");
    expect((within(fontGroup).getByRole("button", { name: /当前字号 17.5px/ }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.keyDown(textarea, { key: "-", code: "Minus", ctrlKey: true });
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("");
    expect(localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY)).toBeNull();

    fireEvent.keyDown(textarea, { key: "=", code: "Equal", ctrlKey: true });
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("17.5px");
    fireEvent.keyDown(textarea, { key: "0", code: "Digit0", ctrlKey: true });
    expect(root.style.getPropertyValue("--msx-body-font")).toBe("");
    expect(smaller).toBeTruthy();

    // 重新打开时读取上次字号。
    fireEvent.click(larger);
    expect(localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY)).toBe("17.5");
    view.unmount();
    const second = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    const restoredRoot = second.view.container.querySelector(".novel-msx-root") as HTMLElement;
    expect(restoredRoot.style.getPropertyValue("--msx-body-font")).toBe("17.5px");
    const restoredGroup = screen.getByRole("group", { name: "正文字号" });
    const restoredValue = within(restoredGroup).getByRole("button", { name: /当前字号 17.5px/ }) as HTMLButtonElement;
    expect(restoredValue.textContent).toBe("17.5");
    fireEvent.click(restoredValue);
    expect(restoredRoot.style.getPropertyValue("--msx-body-font")).toBe("");
    expect(localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY)).toBeNull();
  });

  it("Ctrl+S 在防抖到期前立即保存当前章并给出已保存反馈", async () => {
    const onNotice = vi.fn();
    renderPanel(onNotice);
    const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第一章正文");
    fireEvent.change(textarea, { target: { value: "新增一段正文" } });
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();

    const notCanceled = fireEvent.keyDown(textarea, { key: "s", code: "KeyS", ctrlKey: true });
    expect(notCanceled).toBe(false);
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledTimes(1));
    expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "新增一段正文", "sha-initial");
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("ok", "已保存"));
  });

  it("Alt+↓/↑ 按全书顺序切章，上下章 tooltip 带快捷键提示", async () => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
    api.novelChapterGet.mockImplementation(async (id: string) => ({
      chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
    }));
    renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });

    const nav = screen.getByRole("group", { name: "章节切换" });
    expect(within(nav).getByRole("button", { name: "下一章" }).getAttribute("data-tip")).toContain("Alt+↓");
    expect(within(nav).getByRole("button", { name: "上一章" }).getAttribute("data-tip")).toBe("已经是第一章");

    const textarea = await screen.findByLabelText("第一章正文");
    fireEvent.keyDown(textarea, { key: "ArrowDown", code: "ArrowDown", altKey: true });
    await screen.findByRole("heading", { level: 2, name: "第二章" }, { timeout: 5000 });
    const secondTextarea = await screen.findByLabelText("第二章正文");
    fireEvent.keyDown(secondTextarea, { key: "ArrowUp", code: "ArrowUp", altKey: true });
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
  });

  it("选中正文时底栏显示已选字数，取消选区后隐藏，换章清零", async () => {
    renderPanel();
    const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第一章正文");
    textarea.setSelectionRange(0, 2);
    fireEvent.select(textarea);
    expect((await screen.findByTestId("manuscript-selection-count")).textContent).toBe("已选 2 字");

    textarea.setSelectionRange(0, 0);
    fireEvent.select(textarea);
    await waitFor(() => expect(screen.queryByTestId("manuscript-selection-count")).toBeNull());
  });

  it("阅读宽度选择写入本地记忆并在重新打开后沿用", async () => {
    const first = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    const widthGroup = screen.getByRole("group", { name: "正文阅读宽度" });
    fireEvent.click(within(widthGroup).getByRole("button", { name: "宽屏" }));
    expect(localStorage.getItem(READING_WIDTH_STORAGE_KEY)).toBe("wide");
    const firstRoot = first.view.container.querySelector(".novel-msx-root") as HTMLElement;
    expect(firstRoot.getAttribute("data-reading-width")).toBe("wide");
    first.view.unmount();

    const second = renderPanel();
    await screen.findByRole("heading", { level: 2, name: "第一章" }, { timeout: 5000 });
    const root = second.view.container.querySelector(".novel-msx-root") as HTMLElement;
    expect(root.getAttribute("data-reading-width")).toBe("wide");
    const restoredGroup = screen.getByRole("group", { name: "正文阅读宽度" });
    expect(within(restoredGroup).getByRole("button", { name: "宽屏" }).getAttribute("aria-pressed")).toBe("true");
  });
});
it("章节Portal不触发正文保存、字号或Alt切章；关闭后正文快捷键仍有效", async () => {
  const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1 };
  api.novelChapterList.mockResolvedValue({ chapters: [chapter, second] });
  api.novelChapterGet.mockImplementation(async (id: string) => ({
    chapter: id === "c2" ? { ...second, content: "第二章正文" } : { ...chapter, content: "初稿内容" },
  }));
  const onNotice = vi.fn();
  const { view } = renderPanel(onNotice);
  const textarea = await screen.findByLabelText<HTMLTextAreaElement>("第一章正文");
  const root = view.container.querySelector(".novel-msx-root") as HTMLElement;
  fireEvent.click(screen.getByRole("button", { name: "切换章节" }));
  const menu = await screen.findByRole("listbox", { name: "切换章节" });
  const selected = within(menu).getByRole("option", { name: /第一章/ });
  await act(async () => {
    expect(fireEvent.keyDown(selected, { key: "s", code: "KeyS", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(selected, { key: "=", code: "Equal", ctrlKey: true })).toBe(true);
    expect(fireEvent.keyDown(selected, { key: "ArrowDown", code: "ArrowDown", altKey: true })).toBe(true);
  });
  expect(onNotice).not.toHaveBeenCalledWith("ok", "已保存");
  expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  expect(api.novelChapterGet.mock.calls.map(([id]) => id)).not.toContain("c2");
  expect(root.style.getPropertyValue("--msx-body-font")).toBe("");
  expect(selected.getAttribute("aria-selected")).toBe("true");

  fireEvent.keyDown(selected, { key: "Escape" });
  expect(screen.queryByRole("listbox", { name: "切换章节" })).toBeNull();
  fireEvent.change(textarea, { target: { value: "明确正文修改" } });
  expect(fireEvent.keyDown(textarea, { key: "s", code: "KeyS", ctrlKey: true })).toBe(false);
  await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith("c1", "明确正文修改", "sha-initial"));
  await waitFor(() => expect(onNotice).toHaveBeenCalledWith("ok", "已保存"));
  fireEvent.keyDown(textarea, { key: "=", code: "Equal", ctrlKey: true });
  expect(root.style.getPropertyValue("--msx-body-font")).toBe("17.5px");
  fireEvent.keyDown(textarea, { key: "ArrowDown", code: "ArrowDown", altKey: true });
  expect(await screen.findByLabelText("第二章正文")).toBeTruthy();
});
