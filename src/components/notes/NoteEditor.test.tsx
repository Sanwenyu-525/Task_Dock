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

import type {
  Note,
  NoteCaptureSource,
  NoteDraft,
  NoteShelfLink,
} from "../../store/useNotesStore";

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
  categories: [],
  tags: [] as Array<{ tag: string; note_count: number }>,
  captureSources: [] as NoteCaptureSource[],
  loadCaptureSources: vi.fn(async (_noteId?: string): Promise<NoteCaptureSource[]> => []),
  loadShelfLinks: vi.fn(async (_noteId?: string): Promise<NoteShelfLink[]> => []),
  linkShelf: vi.fn(async () => undefined),
  unlinkShelf: vi.fn(async () => undefined),
  setActiveCategory: vi.fn(async () => undefined),
  setActiveTags: vi.fn(async () => undefined),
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
  setCollectionSub: vi.fn(),
}));

const search = vi.hoisted(() => ({ requestLocate: vi.fn() }));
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
vi.mock("../../store/useGlobalSearchStore", () => ({
  useGlobalSearchStore: { getState: () => search },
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
    captureSources: [],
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

describe("NoteEditor 分类、标签与暂存引用", () => {
  it("输入标签回车写入 store；已建立引用展示名称、分区与失效状态", async () => {
    const user = userEvent.setup();
    store.active = note({
      category_id: null,
      tags: ["旧标签"],
    } as Partial<Note>);
    store.loadShelfLinks.mockResolvedValueOnce([
      {
        note_id: "n1",
        shelf_item_id: "shelf-1",
        state: "active",
        kind: "text",
        display_name: "会议记录",
        exists_state: "ok",
        group_id: "shelf-default",
        group_name: "默认分区",
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
      {
        note_id: "n1",
        shelf_item_id: "shelf-2",
        state: "active",
        kind: "file",
        display_name: "已删除文件",
        exists_state: "missing",
        group_id: null,
        group_name: null,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-01T00:00:00Z",
      },
    ]);
    render(<NoteEditor />);

    expect(await screen.findByText(/会议记录 · 默认分区/)).toBeTruthy();
    expect(screen.getByText(/已删除文件 · 已失效/)).toBeTruthy();
    expect(screen.getByText("旧标签")).toBeTruthy();

    const tagInput = screen.getByLabelText("添加标签");
    await user.type(tagInput, "新标签{Enter}");
    await waitFor(() =>
      expect(store.setActiveTags).toHaveBeenCalledWith(["旧标签", "新标签"]),
    );
  });
});

describe("NoteEditor 来源追踪与标签补全", () => {
  it("展示全部收集来源：可定位有效来源，失效来源禁用并标记已删除", async () => {
    const user = userEvent.setup();
    store.captureSources = [
      {
        capture_id: "cap-1",
        relation_kind: "converted_from",
        position: 0,
        created_at: "2026-12-01T00:00:00Z",
        exists: true,
        kind: "text",
        preview: "第一条想法",
      },
      {
        capture_id: "cap-2",
        relation_kind: "appended",
        position: 1,
        created_at: "2026-12-01T00:00:00Z",
        exists: false,
        kind: null,
        preview: null,
      },
    ];
    render(<NoteEditor />);

    expect(await screen.findByText(/转换自/)).toBeTruthy();
    const missing = screen.getByText(/来源已删除/);
    expect(missing.closest("button")?.disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: /第一条想法/ }));
    expect(search.requestLocate).toHaveBeenCalledWith(
      expect.objectContaining({ id: "cap-1", category: "capture" }),
    );
  });

  it("已有标签自动补全：点击建议标签写入笔记", async () => {
    const user = userEvent.setup();
    store.tags = [{ tag: "建议标签", note_count: 3 }];
    store.active = note({ tags: [] });
    store.draft = { title: "标题", content: "" };
    render(<NoteEditor />);

    const tagInput = screen.getByLabelText("添加标签");
    await user.type(tagInput, "建议");
    const suggestion = await screen.findByRole("button", { name: "建议标签" });
    await user.click(suggestion);
    await waitFor(() =>
      expect(store.setActiveTags).toHaveBeenCalledWith(["建议标签"]),
    );
  });
});

describe("NoteEditor 来源与草稿选择", () => {
  it("来源收集记录按钮跳回收集箱并下发一次性定位意图", async () => {
    const user = userEvent.setup();
    store.active = note({ source_capture_id: "cap-1" });
    render(<NoteEditor />);

    await user.click(screen.getByRole("button", { name: "收集箱" }));
    expect(store.flushSave).toHaveBeenCalledTimes(1);
    expect(ui.setTab).toHaveBeenCalledWith("inbox");
    expect(ui.setCollectionSub).toHaveBeenCalledWith("inbox");
    expect(search.requestLocate).toHaveBeenCalledWith({
      category: "capture",
      id: "cap-1",
      kind: "capture",
      parentId: null,
      keyword: "",
    });
  });

  it("未解决的保存冲突阻断跳转，保留冲突处理入口", async () => {
    const user = userEvent.setup();
    store.active = note({ source_capture_id: "cap-1" });
    store.saveState = "failed";
    store.conflict = true;
    render(<NoteEditor />);

    await user.click(screen.getByRole("button", { name: "收集箱" }));

    expect(store.flushSave).toHaveBeenCalledTimes(1);
    expect(ui.showToast).toHaveBeenCalledWith("保存失败：内容已被其他窗口修改", {
      kind: "warning",
    });
    expect(ui.setTab).not.toHaveBeenCalled();
    expect(search.requestLocate).not.toHaveBeenCalled();
  });

  it("连续点击来源入口不产生重复丢弃，每次都下发新的定位意图", async () => {
    const user = userEvent.setup();
    store.active = note({ source_capture_id: "cap-1" });
    render(<NoteEditor />);

    const button = screen.getByRole("button", { name: "收集箱" });
    await user.click(button);
    await user.click(button);

    expect(store.flushSave).toHaveBeenCalledTimes(2);
    expect(search.requestLocate).toHaveBeenCalledTimes(2);
    expect(ui.setTab).toHaveBeenCalledTimes(2);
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
