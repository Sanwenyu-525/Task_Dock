/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextSearchDialog } from "./NovelTextSearchDialog";
import { searchDirectory, searchHit, searchPage } from "./NovelTextSearchFixtures";
import type { NovelTextSearchManuscriptFilter, NovelTextSearchPage } from "./NovelTextSearchIpc";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

beforeEach(() => {
  vi.resetAllMocks();
  api.invoke.mockImplementation(async (_command, args) => searchPage({ scope: args.scope, hits: [searchHit] }));
});
afterEach(cleanup);

const onClose = vi.fn();
async function setup() {
  const result = render(<NovelTextSearchDialog open projectId="book" onClose={onClose} manuscriptDirectory={searchDirectory} />);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("搜索词")));
  return result;
}
async function chooseScope(name = "正文") {
  fireEvent.click(screen.getByRole("combobox", { name: "搜索范围" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}
async function chooseFilter(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "正文卷章范围" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}
function submit() {
  fireEvent.change(screen.getByLabelText("搜索词"), { target: { value: "🌊潮" } });
  fireEvent.submit(screen.getByRole("search", { name: "本书全文搜索" }));
}

it("仅正文显示卷章选择，默认全书且请求形状保持兼容", async () => {
  await setup();
  expect(screen.queryByRole("combobox", { name: "正文卷章范围" })).toBeNull();
  await chooseScope();
  expect(screen.getByLabelText("正文卷章范围")).toHaveProperty("value", "全书正文");
  submit();
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "manuscript", cursor: null, limit: 30,
  });
  await chooseScope("本书资料");
  expect(screen.queryByRole("combobox", { name: "正文卷章范围" })).toBeNull();
});

it.each<[string, NovelTextSearchManuscriptFilter]>([
  ["整卷 · 第一卷", { kind: "volume", volumeId: "volume-1" }],
  ["整卷 · 第二卷", { kind: "volume", volumeId: "volume-2" }],
  ["未分卷正文", { kind: "unfiled" }],
  ["第二卷 · 第十二章：渡河前夜", { kind: "chapter", chapterId: "chapter-2" }],
  ["未分卷 · 尾声", { kind: "chapter", chapterId: "chapter-unfiled" }],
])("选择 %s 后仅发送该正文筛选，清除回到全书", async (label, manuscriptFilter) => {
  await setup();
  await chooseScope();
  await chooseFilter(label);
  expect(screen.getByText(`当前范围：${label}`)).toBeTruthy();
  submit();
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "manuscript", cursor: null, limit: 30, manuscriptFilter,
  });
  const clear = screen.getByRole("button", { name: "清除卷章筛选" });
  act(() => { clear.focus(); });
  fireEvent.click(clear);
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  expect(screen.queryByRole("button", { name: "清除卷章筛选" })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "正文卷章范围" }));
  expect(screen.getByRole("option", { selected: true })).toHaveProperty("textContent", "全书正文");
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "manuscript", cursor: null, limit: 30,
  });
});

it("章节筛选输入法确认 Enter 不误选候选章节", async () => {
  await setup();
  await chooseScope();
  const input = screen.getByRole("combobox", { name: "正文卷章范围" });
  fireEvent.change(input, { target: { value: "12" } });
  await screen.findByRole("option", { name: "第一卷 · 第十二章：渡河前夜" });
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
  expect(screen.getByText("当前范围：全书正文")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "清除卷章筛选" })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(screen.getByText("当前范围：第一卷 · 第十二章：渡河前夜")).toBeTruthy();
});

it("未分卷正文命中明确显示章节位置", async () => {
  api.invoke.mockResolvedValueOnce(searchPage({ scope: "manuscript", hits: [{
    ...searchHit, id: "chapter-unfiled", chapterId: "chapter-unfiled", volumeId: null, volumeTitle: null,
  }] }));
  await setup();
  await chooseScope();
  await chooseFilter("未分卷正文");
  submit();
  expect(await screen.findByText("正文 · 未分卷")).toBeTruthy();
});

it.each(["12", "１２", "第十二章"])("输入 %s 准确按章号查找，用卷位置区分同名章并可键盘选择", async (query) => {
  await setup();
  await chooseScope();
  const input = screen.getByRole("combobox", { name: "正文卷章范围" });
  fireEvent.change(input, { target: { value: query } });
  expect(await screen.findByRole("option", { name: "第一卷 · 第十二章：渡河前夜" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "第二卷 · 第十二章：渡河前夜" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: /第一百一十二章/ })).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(input).toHaveProperty("value", "第二卷 · 第十二章：渡河前夜");
  expect(api.invoke).not.toHaveBeenCalled();
  submit();
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({
    manuscriptFilter: { kind: "chapter", chapterId: "chapter-2" },
  }));
});

it("切换卷章立即清空命中和分页，不让旧续页覆盖新范围", async () => {
  let finishOldPage!: (page: NovelTextSearchPage) => void;
  api.invoke.mockResolvedValueOnce(searchPage({ scope: "manuscript", hasMore: true, nextCursor: "volume-1-cursor" }))
    .mockImplementationOnce(() => new Promise(resolve => { finishOldPage = resolve; }))
    .mockResolvedValueOnce(searchPage({ scope: "manuscript", hits: [{ ...searchHit, title: "第二卷的新结果" }] }));
  await setup();
  await chooseScope();
  await chooseFilter("整卷 · 第一卷");
  submit();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多结果" }));
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({
    cursor: "volume-1-cursor", manuscriptFilter: { kind: "volume", volumeId: "volume-1" },
  }));
  await chooseFilter("整卷 · 第二卷");
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  expect(screen.queryByRole("button", { name: "加载更多结果" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("button", { name: "定位正文 第二卷的新结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({
    cursor: null, manuscriptFilter: { kind: "volume", volumeId: "volume-2" },
  }));
  await act(async () => { finishOldPage(searchPage({ scope: "manuscript", hits: [{ ...searchHit, title: "迟到的第一卷续页" }] })); });
  expect(screen.queryByRole("button", { name: "定位正文 迟到的第一卷续页" })).toBeNull();
  expect(screen.getByRole("button", { name: "定位正文 第二卷的新结果" })).toBeTruthy();
});

it("等待保存时更改精确章范围会废弃尚未发出的旧查询", async () => {
  let finishSave!: (ok: boolean) => void;
  const flushBeforeSearch = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishSave = resolve; }))
    .mockResolvedValueOnce(true);
  render(<NovelTextSearchDialog open projectId="book" onClose={onClose}
    manuscriptDirectory={searchDirectory} flushBeforeSearch={flushBeforeSearch} />);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("搜索词")));
  await chooseScope();
  await chooseFilter("第一卷 · 第十二章：渡河前夜");
  submit();
  await chooseFilter("第二卷 · 第十二章：渡河前夜");
  await act(async () => { finishSave(true); });
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_text_search", expect.objectContaining({
    manuscriptFilter: { kind: "chapter", chapterId: "chapter-2" }, cursor: null,
  }));
});

it.each(["整卷 · 第二卷", "第二卷 · 第十二章：渡河前夜"])("目录移除 %s 时明确显示失效，可清除再搜索", async (label) => {
  let finishSearch!: (page: NovelTextSearchPage) => void;
  api.invoke.mockImplementationOnce(() => new Promise(resolve => { finishSearch = resolve; }));
  const { rerender } = await setup();
  await chooseScope();
  await chooseFilter(label);
  submit();
  rerender(<NovelTextSearchDialog open projectId="book" onClose={onClose} manuscriptDirectory={{
    volumes: searchDirectory.volumes.filter(volume => volume.id !== "volume-2"),
    chapters: searchDirectory.chapters.filter(chapter => chapter.id !== "chapter-2"),
  }} />);
  expect(screen.getByText(/所选卷或章节已不在当前目录中/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "搜索" })).toHaveProperty("disabled", true);
  await act(async () => { finishSearch(searchPage({ scope: "manuscript" })); });
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  fireEvent.submit(screen.getByRole("search", { name: "本书全文搜索" }));
  expect(api.invoke).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "清除卷章筛选" }));
  expect(screen.queryByText(/所选卷或章节已不在当前目录中/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "manuscript", cursor: null, limit: 30,
  });
});

it("离开正文范围会清除卷章限制，资料查询不夹带隐藏筛选", async () => {
  await setup();
  await chooseScope();
  await chooseFilter("整卷 · 第二卷");
  await chooseScope("本书资料");
  submit();
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "materials", cursor: null, limit: 30,
  });
  await chooseScope();
  expect(screen.getByLabelText("正文卷章范围")).toHaveProperty("value", "全书正文");
});
