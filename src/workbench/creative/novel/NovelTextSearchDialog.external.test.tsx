/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextSearchDialog } from "./NovelTextSearchDialog";
import { searchExternalHit, searchExternalRoots, searchExternalSource, searchPage } from "./NovelTextSearchFixtures";
import type { NovelTextSearchPage } from "./NovelTextSearchIpc";

const api = vi.hoisted(() => ({ invoke: vi.fn(), roots: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));
vi.mock("../../../lib/novelSources", () => ({ novelSourceRootList: api.roots }));

beforeEach(() => {
  vi.resetAllMocks();
  api.roots.mockResolvedValue({ items: searchExternalRoots, total: 2 });
  api.invoke.mockImplementation(async (command: string, args) => command === "novel_text_search_source"
    ? searchExternalSource : externalPage({ scope: args.scope }));
});
afterEach(cleanup);

function externalPage(patch: Partial<NovelTextSearchPage> = {}) {
  return searchPage({ scope: "external", hits: [searchExternalHit], ...patch });
}
async function setup(props: Partial<ComponentProps<typeof NovelTextSearchDialog>> = {}) {
  const result = render(<NovelTextSearchDialog open projectId="book" initialScope="external" onClose={vi.fn()} {...props} />);
  await waitFor(() => expect(screen.getByRole("combobox", { name: "外部文件目录" })).toHaveProperty("disabled", false));
  return result;
}
function submit() {
  fireEvent.change(screen.getByLabelText("搜索词"), { target: { value: "🌊潮" } });
  fireEvent.submit(screen.getByRole("search", { name: "本书全文搜索" }));
}
async function chooseScope(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "搜索范围" }));
  fireEvent.click(await screen.findByRole("option", { name }));
}
async function chooseRoot(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "外部文件目录" }));
  fireEvent.click(await screen.findByRole("option", { name: new RegExp(`^${name}`) }));
}
const hitName = "查看外部原文 调研 / 水文/河岸.md";

it("默认全部不读取外部目录；选择外部文件后才读取，全部启用目录请求不加字段且不触发正文保存", async () => {
  const flushBeforeSearch = vi.fn().mockResolvedValue(false);
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} flushBeforeSearch={flushBeforeSearch} />);
  expect(api.roots).not.toHaveBeenCalled();
  expect(screen.queryByRole("combobox", { name: "外部文件目录" })).toBeNull();
  await chooseScope("外部文件");
  await waitFor(() => expect(screen.getByRole("combobox", { name: "外部文件目录" })).toHaveProperty("disabled", false));
  expect(api.roots).toHaveBeenCalledExactlyOnceWith("book");
  expect(screen.getByRole("combobox", { name: "外部文件目录" }).textContent).toContain("本书全部启用目录");
  submit();
  await screen.findByRole("button", { name: hitName });
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "external", cursor: null, limit: 30,
  });
  expect(flushBeforeSearch).not.toHaveBeenCalled();
});

it("选择目录时仅包含本书启用根，发送 externalRootId，并显示根名与相对路径区分同名文件", async () => {
  api.roots.mockResolvedValue({ items: [{ ...searchExternalRoots[0], folderPath: String.raw`\\?\D:\作者资料\调研` }, searchExternalRoots[1],
    { ...searchExternalRoots[0], id: "disabled", enabled: false, folderPath: "D:\\停用目录" },
    { ...searchExternalRoots[0], id: "foreign", projectId: "another-book", folderPath: "D:\\其他书目录" }], total: 4 });
  await setup();
  fireEvent.click(screen.getByRole("combobox", { name: "外部文件目录" }));
  expect(screen.queryByRole("option", { name: /停用目录|其他书目录/ })).toBeNull();
  fireEvent.click(await screen.findByRole("option", { name: /^调研/ }));
  expect(screen.getByRole("combobox", { name: "外部文件目录" }).textContent).toBe("调研");
  expect(screen.getByText(`当前目录：${String.raw`D:\作者资料\调研`}`)).toBeTruthy();
  submit();
  expect(await screen.findByRole("button", { name: hitName })).toBeTruthy();
  expect(screen.getByText("外部文件 · 调研")).toBeTruthy();
  expect(screen.getByText("水文/河岸.md")).toBeTruthy();
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "external", cursor: null, limit: 30, externalRootId: "root-1",
  });
});

it("只有同名目录需要在下拉列表中显示完整路径以供区分", async () => {
  api.roots.mockResolvedValue({ items: [
    { ...searchExternalRoots[0], folderPath: String.raw`\\?\D:\资料甲\调研` },
    { ...searchExternalRoots[1], folderPath: String.raw`\\?\D:\资料乙\调研` },
  ], total: 2 });
  await setup();
  fireEvent.click(screen.getByRole("combobox", { name: "外部文件目录" }));
  expect(await screen.findByRole("option", { name: `调研（${String.raw`D:\资料甲\调研`}）` })).toBeTruthy();
  expect(screen.getByRole("option", { name: `调研（${String.raw`D:\资料乙\调研`}）` })).toBeTruthy();
});

it("外部原文同窗只读，按文件身份读取并准确选中 emoji 命中，收起后回到原结果", async () => {
  await setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: hitName }));
  const input = await screen.findByRole("textbox", { name: "外部原文：调研 / 水文/河岸.md" }) as HTMLTextAreaElement;
  expect(input.readOnly).toBe(true);
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("🌊潮");
  expect(document.activeElement).toBe(input);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search_source", {
    projectId: "book", kind: "external", id: "file-1", contentHash: "current-sha",
  });
  expect(screen.getByRole("region", { name: "外部原文预览" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "收起原文" }));
  expect(screen.queryByRole("textbox", { name: /外部原文/ })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: hitName }));
});

it("原文件已隐藏、删除或目录停用时保留命中并提示重搜或管理目录", async () => {
  api.invoke.mockImplementation(async (command: string) => {
    if (command === "novel_text_search_source") throw new Error("外部文件已隐藏或不可用");
    return externalPage();
  });
  const onOpenExternalSources = vi.fn();
  await setup({ onOpenExternalSources }); submit();
  fireEvent.click(await screen.findByRole("button", { name: hitName }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("请重新搜索"));
  expect(screen.queryByRole("textbox", { name: /外部原文/ })).toBeNull();
  expect(screen.getByRole("list", { name: "全文搜索结果" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "管理外部资料" }));
  expect(onOpenExternalSources).toHaveBeenCalledOnce();
});

it.each([
  { ...searchExternalSource, projectId: "foreign-book" },
  { ...searchExternalSource, kind: "note" },
  { ...searchExternalSource, id: "file-other" },
  { ...searchExternalSource, contentHash: "changed" },
  { ...searchExternalSource, content: "内容发生变化" },
])("外部原文身份、哈希或偏移不匹配时拒绝预览 %#", async (source) => {
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source" ? source : externalPage());
  await setup(); submit();
  fireEvent.click(await screen.findByRole("button", { name: hitName }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("已变化"));
  expect(screen.queryByRole("textbox", { name: /外部原文/ })).toBeNull();
});

it("目录读取失败与空目录均阻止查询，刷新后可恢复", async () => {
  api.roots.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce({ items: [], total: 0 });
  render(<NovelTextSearchDialog open projectId="book" initialScope="external" onClose={vi.fn()} />);
  expect(await screen.findByText(/目录加载失败：读取失败/)).toBeTruthy();
  submit();
  expect(api.invoke).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "搜索" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("button", { name: "刷新目录" }));
  expect(await screen.findByText(/尚未启用外部资料目录/)).toBeTruthy();
  fireEvent.submit(screen.getByRole("search", { name: "本书全文搜索" }));
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "刷新目录" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "搜索" })).toHaveProperty("disabled", false));
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  expect(await screen.findByRole("button", { name: hitName })).toBeTruthy();
});

it("切换根目录废弃旧续页，离开外部范围不夹带根筛选", async () => {
  let finishPage!: (page: NovelTextSearchPage) => void;
  api.invoke.mockResolvedValueOnce(externalPage({ hasMore: true, nextCursor: "old-root-cursor" }))
    .mockImplementationOnce(() => new Promise(resolve => { finishPage = resolve; }));
  await setup();
  await chooseRoot("调研"); submit();
  fireEvent.click(await screen.findByRole("button", { name: "加载更多结果" }));
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({
    cursor: "old-root-cursor", externalRootId: "root-1",
  }));
  await chooseRoot("设定");
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  await act(async () => { finishPage(externalPage()); });
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  await chooseScope("全部");
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "all", cursor: null, limit: 30,
  });
});

it("刷新后所选目录消失时阻止旧根查询，改选全部可恢复", async () => {
  await setup(); await chooseRoot("调研"); submit();
  await screen.findByRole("list", { name: "全文搜索结果" });
  api.roots.mockResolvedValueOnce({ items: [searchExternalRoots[1]], total: 1 });
  fireEvent.click(screen.getByRole("button", { name: "刷新目录" }));
  expect(await screen.findByText(/所选目录已删除或停用/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "搜索" })).toHaveProperty("disabled", true);
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  await chooseRoot("本书全部启用目录");
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByRole("list", { name: "全文搜索结果" });
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", {
    projectId: "book", query: "🌊潮", scope: "external", cursor: null, limit: 30,
  });
});

it("切书后不接收旧书迟到的目录列表", async () => {
  let finishRoots!: (result: { items: typeof searchExternalRoots; total: number }) => void;
  api.roots.mockImplementationOnce(() => new Promise(resolve => { finishRoots = resolve; }))
    .mockResolvedValueOnce({ items: [], total: 0 });
  const { rerender } = render(<NovelTextSearchDialog open projectId="book" initialScope="external" onClose={vi.fn()} />);
  rerender(<NovelTextSearchDialog open projectId="new-book" initialScope="external" onClose={vi.fn()} />);
  await screen.findByText(/尚未启用外部资料目录/);
  await act(async () => { finishRoots({ items: searchExternalRoots, total: 2 }); });
  expect(screen.getByRole("combobox", { name: "外部文件目录" })).toHaveProperty("disabled", true);
  expect(screen.queryByText(/本书 2 个启用目录/)).toBeNull();
});

it("外部搜索未完成时换范围，迟到的旧范围结果不覆盖新查询", async () => {
  let finishSearch!: (page: NovelTextSearchPage) => void;
  api.invoke.mockImplementationOnce(() => new Promise(resolve => { finishSearch = resolve; }))
    .mockResolvedValueOnce(searchPage({ scope: "materials", hits: [] }));
  await setup(); submit();
  await chooseScope("本书资料");
  fireEvent.click(screen.getByRole("button", { name: "搜索" }));
  await screen.findByText("没有找到匹配内容");
  await act(async () => { finishSearch(externalPage()); });
  expect(screen.queryByRole("button", { name: hitName })).toBeNull();
  expect(screen.getByText("没有找到匹配内容")).toBeTruthy();
});

it("离开再回外部范围时不接收上次迟到的目录列表", async () => {
  let finishRoots!: (result: { items: typeof searchExternalRoots; total: number }) => void;
  api.roots.mockImplementationOnce(() => new Promise(resolve => { finishRoots = resolve; }))
    .mockResolvedValueOnce({ items: [searchExternalRoots[1]], total: 1 });
  render(<NovelTextSearchDialog open projectId="book" initialScope="external" onClose={vi.fn()} />);
  await chooseScope("全部");
  await chooseScope("外部文件");
  await screen.findByText(/本书 1 个启用目录/);
  await act(async () => { finishRoots({ items: searchExternalRoots, total: 2 }); });
  expect(screen.queryByText(/本书 2 个启用目录/)).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "外部文件目录" }));
  expect(screen.queryByRole("option", { name: /^调研/ })).toBeNull();
  expect(screen.getByRole("option", { name: /^设定/ })).toBeTruthy();
});

it("关闭搜索后迟到的外部原文不会带入再次打开的弹窗", async () => {
  let finishSource!: (source: typeof searchExternalSource) => void;
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_source"
    ? new Promise(resolve => { finishSource = resolve; }) : externalPage());
  const onClose = vi.fn();
  const { rerender } = await setup({ onClose }); submit();
  fireEvent.click(await screen.findByRole("button", { name: hitName }));
  rerender(<NovelTextSearchDialog open={false} projectId="book" initialScope="external" onClose={onClose} />);
  rerender(<NovelTextSearchDialog open projectId="book" initialScope="external" onClose={onClose} />);
  await act(async () => { finishSource(searchExternalSource); });
  expect(screen.queryByRole("textbox", { name: /外部原文/ })).toBeNull();
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
  expect(screen.getByLabelText("搜索词")).toHaveProperty("value", "");
});
