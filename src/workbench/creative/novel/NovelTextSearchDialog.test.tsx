/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextSearchDialog } from "./NovelTextSearchDialog";
import { searchContent, searchHit, searchNoteHit, searchPage, searchSource } from "./NovelTextSearchFixtures";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

beforeEach(() => {
  vi.resetAllMocks();
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source" ? searchSource : searchPage());
});
afterEach(cleanup);

function setup(props: Partial<ComponentProps<typeof NovelTextSearchDialog>> = {}) {
  const onClose = vi.fn();
  const onOpenTextSearchHit = vi.fn().mockResolvedValue(true);
  const result = render(<NovelTextSearchDialog open projectId="book" onClose={onClose}
    onOpenTextSearchHit={onOpenTextSearchHit} {...props} />);
  return { ...result, onClose, onOpenTextSearchHit };
}
function submit(query = "🌊潮") {
  fireEvent.change(screen.getByLabelText("搜索词"), { target: { value: query } });
  fireEvent.submit(screen.getByRole("search", { name: "本书全文搜索" }));
}

it("从本书范围搜索正文，等待当前草稿保存后才能查询并定位", async () => {
  let saved!: (value: boolean) => void;
  const flushBeforeSearch = vi.fn(() => new Promise<boolean>(resolve => { saved = resolve; }));
  const { onClose, onOpenTextSearchHit } = setup({ flushBeforeSearch });
  submit();
  expect(api.invoke).not.toHaveBeenCalled();
  expect(flushBeforeSearch).toHaveBeenCalledOnce();
  await act(async () => { saved(true); });
  fireEvent.click(await screen.findByRole("button", { name: `定位正文 ${searchHit.title}` }));
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "all", cursor: null, limit: 30,
  });
  expect(onOpenTextSearchHit).toHaveBeenCalledExactlyOnceWith(searchHit, expect.any(AbortSignal));
  await screen.findByText(/找到 2 处命中/);
  expect(onClose).toHaveBeenCalledOnce();
});

it("保存失败不发送查询；章节原文无法定位时保留结果并说明下一步", async () => {
  const flushBeforeSearch = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { onClose } = setup({ flushBeforeSearch, onOpenTextSearchHit: vi.fn().mockResolvedValue(false) });
  submit();
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("尚未保存"));
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  fireEvent.click(await screen.findByRole("button", { name: `定位正文 ${searchHit.title}` }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("未能定位正文"));
  expect(screen.getByRole("list", { name: "全文搜索结果" })).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
});

it("资料在同一窗口读取经项目和哈希核验的原文，保留结果并准确选择 emoji", async () => {
  setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: `查看资料原文 ${searchNoteHit.title}` }));
  const input = await screen.findByLabelText(`资料原文：${searchSource.title}`) as HTMLTextAreaElement;
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByRole("list", { name: "全文搜索结果" })).toBeTruthy();
  expect(input.value).toBe(searchContent.replace(/\r\n/g, "\n"));
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("🌊潮");
  expect(document.activeElement).toBe(input);
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search_source", {
    projectId: "book", kind: "note", id: "note-1", contentHash: "current-sha",
  });
  fireEvent.click(screen.getByRole("button", { name: "收起原文" }));
  expect(screen.queryByLabelText(`资料原文：${searchSource.title}`)).toBeNull();
  expect(screen.getByRole("list", { name: "全文搜索结果" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: `查看资料原文 ${searchNoteHit.title}` }));
});

it.each([
  { ...searchSource, contentHash: "stale" },
  { ...searchSource, projectId: "another-book" },
  { ...searchSource, id: "another-note" },
  { ...searchSource, content: "正文已替换" },
])("资料已变化或越出本书作用域时拒绝错误原文预览 %#", async (source) => {
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source" ? source : searchPage());
  setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: `查看资料原文 ${searchNoteHit.title}` }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("已变化"));
  expect(screen.queryByRole("textbox", { name: /资料原文/ })).toBeNull();
});

it("切换搜索条件废弃迟到结果，失败后可保留词并再次提交", async () => {
  let first!: (value: ReturnType<typeof searchPage>) => void;
  api.invoke.mockImplementationOnce(() => new Promise(resolve => { first = resolve; }))
    .mockRejectedValueOnce(new Error("索引读取失败"))
    .mockResolvedValueOnce(searchPage({ query: "新词", hits: [] }));
  setup(); submit();
  fireEvent.change(screen.getByLabelText("搜索词"), { target: { value: "新词" } });
  await act(async () => { first(searchPage()); });
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "索引读取失败");
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  expect(await screen.findByText("没有找到匹配内容")).toBeTruthy();
});

it("游标续页保留已有命中，搜索范围选择不复用旧结果", async () => {
  api.invoke.mockResolvedValueOnce(searchPage({ hits: [searchHit], hasMore: true, nextCursor: "cursor-1" }))
    .mockResolvedValueOnce(searchPage({ hits: [searchNoteHit] }));
  setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多结果" }));
  await screen.findByText(/找到 2 处命中/);
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "all", cursor: "cursor-1", limit: 30,
  });
  fireEvent.click(screen.getByRole("combobox", { name: "搜索范围" }));
  fireEvent.click(await screen.findByRole("option", { name: "本书资料" }));
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
});

it("关闭或切书后不把迟到的旧书资料或命中带入新窗口", async () => {
  let source!: (value: typeof searchSource) => void;
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source"
    ? new Promise(resolve => { source = resolve; }) : searchPage());
  const { rerender } = setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: `查看资料原文 ${searchNoteHit.title}` }));
  rerender(<NovelTextSearchDialog open projectId="another-book" onClose={vi.fn()} />);
  await act(async () => { source(searchSource); });
  expect(screen.queryByRole("textbox", { name: /资料原文/ })).toBeNull();
  expect((screen.getByLabelText("搜索词") as HTMLInputElement).value).toBe("");
});

it("中文输入法确认 Enter 不触发自定义提交，搜索按原生表单入口处理", () => {
  setup();
  const input = screen.getByLabelText("搜索词");
  fireEvent.change(input, { target: { value: "潮" } });
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
  expect(api.invoke).not.toHaveBeenCalled();
});

it("本书资料范围使用同一受控读取入口预览知识文档", async () => {
  const hit = { ...searchNoteHit, kind: "document" as const, id: "document-1", noteId: null, documentId: "document-1", title: "水文知识文档" };
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source"
    ? { ...searchSource, kind: "document", id: hit.id, title: hit.title }
    : searchPage({ scope: "materials", hits: [hit] }));
  setup();
  fireEvent.click(screen.getByRole("combobox", { name: "搜索范围" }));
  fireEvent.click(await screen.findByRole("option", { name: "本书资料" }));
  submit();
  fireEvent.click(await screen.findByRole("button", { name: `查看资料原文 ${hit.title}` }));
  expect(await screen.findByLabelText(`资料原文：${hit.title}`)).toBeTruthy();
  expect(api.invoke).toHaveBeenNthCalledWith(1, "novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "materials", cursor: null, limit: 30,
  });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search_source", {
    projectId: "book", kind: "document", id: hit.id, contentHash: "current-sha",
  });
});

it("关闭搜索或切书会中止尚未完成的正文打开请求", async () => {
  let complete!: (value: boolean) => void;
  const navigate = vi.fn();
  const onOpenTextSearchHit = vi.fn(async (_hit, signal?: AbortSignal) => {
    const ok = await new Promise<boolean>(resolve => { complete = resolve; });
    if (signal?.aborted) return false;
    navigate();
    return ok;
  });
  const { rerender, onClose } = setup({ onOpenTextSearchHit });
  submit();
  fireEvent.click(await screen.findByRole("button", { name: `定位正文 ${searchHit.title}` }));
  const signal = onOpenTextSearchHit.mock.calls[0][1]!;
  rerender(<NovelTextSearchDialog open={false} projectId="book" onClose={onClose} />);
  expect(signal.aborted).toBe(true);
  await act(async () => { complete(true); });
  expect(navigate).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

it("已明确失效的分页游标不能重复发送，保留旧结果，重新搜索成功后才能续页", async () => {
  api.invoke.mockResolvedValueOnce(searchPage({hits:[searchHit],hasMore:true,nextCursor:"cursor-old"}))
    .mockRejectedValueOnce(new Error("搜索正文或资料已经变化，请重新搜索"))
    .mockRejectedValueOnce(new Error("暂时读取失败"))
    .mockResolvedValueOnce(searchPage({hits:[searchHit],hasMore:true,nextCursor:"cursor-new"}))
    .mockResolvedValueOnce(searchPage({hits:[searchNoteHit]}));
  setup(); submit();
  fireEvent.click(await screen.findByRole("button",{name:"加载更多结果"}));
  await screen.findByRole("alert");
  expect(screen.getByRole("status").textContent).toContain("旧分页已失效");
  expect(screen.getByRole("button",{name:`定位正文 ${searchHit.title}`})).toBeTruthy();
  const more = screen.getByRole("button",{name:"加载更多结果"}) as HTMLButtonElement;
  expect(more.disabled).toBe(true);
  fireEvent.click(more);
  expect(api.invoke).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button",{name:"重新搜索"}));
  expect((await screen.findByRole("alert")).textContent).toContain("暂时读取失败");
  expect(screen.queryByRole("button",{name:"加载更多结果"})).toBeNull();
  fireEvent.click(screen.getByRole("button",{name:"重新搜索"}));
  const next = await screen.findByRole("button",{name:"加载更多结果"}) as HTMLButtonElement;
  expect(next.disabled).toBe(false);
  fireEvent.click(next);
  await screen.findByText(/找到 2 处命中/);
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search",expect.objectContaining({cursor:"cursor-new"}));
});

it("续页中的临时错误保留重试能力，不能把确认过的截断警告洗掉", async () => {
  api.invoke.mockResolvedValueOnce(searchPage({hits:[searchHit],hasMore:true,nextCursor:"cursor",truncated:true,warning:"单份原文最多显示 200 处命中"}))
    .mockRejectedValueOnce(new Error("暂时读取失败"))
    .mockResolvedValueOnce(searchPage({hits:[searchNoteHit],truncated:false,warning:null}));
  setup(); submit();
  fireEvent.click(await screen.findByRole("button",{name:"加载更多结果"}));
  await screen.findByRole("alert");
  const retry = screen.getByRole("button",{name:"加载更多结果"}) as HTMLButtonElement;
  expect(retry.disabled).toBe(false);
  fireEvent.click(retry);
  await screen.findByText(/找到 2 处命中/);
  expect(screen.getByText("单份原文最多显示 200 处命中")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("返回旧搜索结果时携带已失效分页状态，不复活相同游标", async () => {
  api.invoke.mockResolvedValueOnce(searchPage({hits:[searchHit],hasMore:true,nextCursor:"cursor-old"}))
    .mockRejectedValueOnce(new Error("全文搜索分页标记失效，请重新搜索"));
  const onLocated = vi.fn();
  const {rerender} = setup({onLocated});
  submit();
  fireEvent.click(await screen.findByRole("button",{name:"加载更多结果"}));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button",{name:`定位正文 ${searchHit.title}`}));
  await act(async () => { await Promise.resolve(); });
  expect(onLocated).toHaveBeenCalledWith(expect.objectContaining({cursorInvalid:true}));
  rerender(<NovelTextSearchDialog open={false} projectId="book" onClose={vi.fn()} />);
  rerender(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} resume={onLocated.mock.calls[0][0]} />);
  expect((screen.getByRole("button",{name:"加载更多结果"}) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("status").textContent).toContain("旧分页已失效");
});
