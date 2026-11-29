/**
 * @vitest-environment jsdom
 */
//! NoteEditor 阅读态与来源追踪测试：
//! - 编辑/预览切换：预览只渲染安全 AST，不注入 HTML、不加载远程图片；
//! - 危险链接降级为不可点文本；http 链接交给 openExternalUrl；
//! - 来源收集记录可跳回收集箱；旧本地草稿由用户选择恢复/丢弃。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Note, NoteDraft } from "../../store/useNotesStore";

const store = vi.hoisted(() => ({
  active: null as Note | null,
  draft: { title: "标题", content: "" } as NoteDraft,
  saveState: "saved",
  saveError: null as string | null,
  savedAt: null as string | null,
  conflict: false,
  restored: false,
  localDraftOffer: null as NoteDraft | null,
  templates: [],
  linkOptions: { tasks: [], workspaces: [] },
  linkOptionsLoading: false,
  updateDraft: vi.fn(),
  flushSave: vi.fn(),
  retrySave: vi.fn(),
  reloadFromServer: vi.fn(),
  togglePin: vi.fn(),
  toggleFavorite: vi.fn(),
  linkTask: vi.fn(),
  linkWorkspace: vi.fn(),
  applyTemplate: vi.fn(),
  restoreOfferedDraft: vi.fn(),
  discardOfferedDraft: vi.fn(),
  remove: vi.fn(),
  setState: vi.fn(),
}));

const ui = vi.hoisted(() => ({
  showToast: vi.fn(),
  setTab: vi.fn(),
}));

const capture = vi.hoisted(() => ({ ensureItem: vi.fn() }));
const external = vi.hoisted(() => ({ openExternalUrl: vi.fn(async () => undefined) }));

const useNotesStoreMock = vi.hoisted(() =>
  Object.assign(
    (selector: (s: typeof store) => unknown) => selector(store),
    {
      getState: () => store,
      setState: (patch: Partial<typeof store>) => Object.assign(store, patch),
    },
  ),
);

vi.mock("../../store/useNotesStore", () => ({ useNotesStore: useNotesStoreMock }));
vi.mock("../../store/useUiStore", () => ({
  useUiStore: Object.assign((selector: (s: typeof ui) => unknown) => selector(ui), {
    getState: () => ui,
  }),
}));
vi.mock("../../store/useCaptureStore", () => ({
  useCaptureStore: Object.assign(() => undefined, {
    getState: () => capture,
  }),
}));
vi.mock("../../lib/externalLinks", () => external);

import NoteEditor from "./NoteEditor";

function note(overrides: Partial<Note> = {}): Note {
  return {
    id: "n1",
    title: "标题",
    content: "",
    pinned: false,
    favorite: false,
    task_id: null,
    workspace_id: null,
    source_capture_id: null,
    revision: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(store, {
    active: note({ content: "# 一级标题\n\n正文 **粗体**" }),
    draft: { title: "标题", content: "# 一级标题\n\n正文 **粗体**" },
    saveState: "saved",
    saveError: null,
    savedAt: null,
    conflict: false,
    restored: false,
    localDraftOffer: null,
  });
});

describe("NoteEditor 阅读态", () => {
  it("切换预览后渲染 Markdown 结构，编辑态仍是纯文本", async () => {
    const user = userEvent.setup();
    render(<NoteEditor />);

    expect(screen.getByRole("textbox", { name: "笔记正文" })).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "阅读" }));

    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toBeTruthy());
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("一级标题");
    expect(screen.queryByRole("textbox", { name: "笔记正文" })).toBeNull();
  });

  it("原始 HTML 与 javascript 链接不会被当作活动内容执行", async () => {
    const user = userEvent.setup();
    store.active = note({ content: "<script>alert(1)</script>\n\n[危险](javascript:alert(1))" });
    store.draft = { title: "标题", content: store.active.content };
    render(<NoteEditor />);

    await user.click(screen.getByRole("tab", { name: "阅读" }));
    await waitFor(() => expect(screen.getByText(/<script>alert\(1\)<\/script>/)).toBeTruthy());
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(screen.getByText("危险").closest("a")).toBeNull();
  });

  it("http 链接交给系统打开，不使用 WebView 导航", async () => {
    const user = userEvent.setup();
    store.active = note({ content: "[文档](https://example.com/doc)" });
    store.draft = { title: "标题", content: store.active.content };
    render(<NoteEditor />);

    await user.click(screen.getByRole("tab", { name: "阅读" }));
    const link = await screen.findByRole("link", { name: "文档" });
    await user.click(link);
    expect(external.openExternalUrl).toHaveBeenCalledWith("https://example.com/doc");
  });
});

describe("NoteEditor 来源与草稿选择", () => {
  it("来源收集记录按钮跳回收集箱并定位原条目", async () => {
    const user = userEvent.setup();
    store.active = note({ source_capture_id: "cap-1" });
    render(<NoteEditor />);

    await user.click(screen.getByRole("button", { name: "收集箱" }));
    expect(capture.ensureItem).toHaveBeenCalledWith("cap-1");
    expect(ui.setTab).toHaveBeenCalledWith("inbox");
  });

  it("旧草稿只在用户确认后恢复，丢弃不会写入草稿", async () => {
    const user = userEvent.setup();
    store.localDraftOffer = { title: "旧标题", content: "旧内容" };
    render(<NoteEditor />);

    await user.click(screen.getByRole("button", { name: "覆盖保存" }));
    expect(store.restoreOfferedDraft).toHaveBeenCalledTimes(1);

    cleanup();
    store.localDraftOffer = { title: "旧标题", content: "旧内容" };
    render(<NoteEditor />);
    await user.click(screen.getByRole("button", { name: "放弃本地修改" }));
    expect(store.discardOfferedDraft).toHaveBeenCalledTimes(1);
  });
});
