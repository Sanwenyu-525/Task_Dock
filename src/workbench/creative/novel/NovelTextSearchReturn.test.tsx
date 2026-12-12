/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ManuscriptDirectoryHeader } from "./ManuscriptDirectoryHeader";
import { searchDirectory, searchExternalRoots, searchHit, searchPage } from "./NovelTextSearchFixtures";

const api = vi.hoisted(() => ({ invoke: vi.fn(), roots: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));
vi.mock("../../../lib/novelSources", () => ({ novelSourceRootList: api.roots }));
vi.mock("./NovelSourcesDialog", () => ({
  NovelSourcesDialog: ({ open, onSearchExternal }: { open: boolean; onSearchExternal: () => void }) =>
    open ? <button onClick={onSearchExternal}>搜索原件</button> : null,
}));

beforeEach(() => {
  vi.resetAllMocks();
  api.invoke.mockResolvedValue(searchPage({ hits: [searchHit] }));
});
afterEach(cleanup);

const button = (name: string) => screen.getByRole("button", { name });
const open = () => fireEvent.click(button("全文搜索"));
const hits = () => screen.getAllByRole("button", { name: `定位正文 ${searchHit.title}` });
const input = () => screen.getByLabelText("搜索词");
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

function setup() {
  const locate = vi.fn().mockResolvedValue(true);
  const header = (projectId = "book", directory = searchDirectory) => (
    <ManuscriptDirectoryHeader {...directory} projectId={projectId} archived={false} totalWords={26}
      directoryId="directory" treeCollapsed={false} collapseButtonRef={{ current: null }}
      onToggleCollapsed={vi.fn()} onNotice={vi.fn()} onImported={vi.fn()} onOpenTextSearchHit={locate} />
  );
  const view = render(header());
  open();
  return { locate, header, ...view };
}

async function submit() {
  fireEvent.change(input(), { target: { value: "🌊潮" } });
  fireEvent.click(button("搜索"));
  await screen.findByRole("list", { name: "全文搜索结果" });
}

it("按卷找回同章第二处命中，续页不重复检索，改稿后重新搜索清除旧定位", async () => {
  const { locate } = setup();
  const second = { ...searchHit, startScalar: 10, endScalar: 12 };
  const page = (hit: typeof searchHit, nextCursor: string | null) =>
    searchPage({ scope: "manuscript", hits: [hit], hasMore: !!nextCursor, nextCursor });
  api.invoke.mockResolvedValueOnce(page(searchHit, "page-2")).mockResolvedValueOnce(page(second, "page-3"))
    .mockResolvedValueOnce(page({ ...searchHit, startScalar: 22, endScalar: 24 }, null))
    .mockResolvedValueOnce(page(searchHit, null));
  fireEvent.click(screen.getByRole("combobox", { name: "搜索范围" }));
  fireEvent.click(await screen.findByRole("option", { name: "正文" }));
  fireEvent.click(screen.getByRole("combobox", { name: "正文卷章范围" }));
  fireEvent.click(await screen.findByRole("option", { name: "整卷 · 第一卷" }));
  await submit();
  fireEvent.click(button("加载更多结果"));
  await waitFor(() => expect(hits()).toHaveLength(2));
  fireEvent.click(hits()[1]);
  await closed();
  expect(button("全文搜索").getAttribute("data-tip")).toMatch(/返回上次搜索结果/);
  open();
  expect(input()).toHaveProperty("value", "🌊潮");
  expect(screen.getByLabelText("正文卷章范围")).toHaveProperty("value", "整卷 · 第一卷");
  expect(hits().map(hit => hit.getAttribute("aria-current"))).toEqual([null, "true"]);
  await waitFor(() => expect(document.activeElement).toBe(hits()[1]));
  expect(api.invoke).toHaveBeenCalledTimes(2);
  fireEvent.click(button("加载更多结果"));
  await waitFor(() => expect(hits()).toHaveLength(3));
  const filter = { scope: "manuscript", manuscriptFilter: { kind: "volume", volumeId: "volume-1" } };
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({ ...filter, cursor: "page-3" }));
  locate.mockResolvedValueOnce(false);
  fireEvent.click(hits()[1]);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("重新搜索"));
  expect(locate).toHaveBeenLastCalledWith(second, expect.any(AbortSignal));
  fireEvent.click(button("重新搜索"));
  await waitFor(() => expect(hits()).toHaveLength(1));
  expect(api.invoke).toHaveBeenLastCalledWith("novel_text_search", expect.objectContaining({ ...filter, cursor: null }));
  expect(screen.queryByText("上次定位")).toBeNull();
});

it("独立的外部原件入口不带入上次结果，改词或主动关闭后清空", async () => {
  setup();
  await submit();
  fireEvent.click(hits()[0]);
  await closed();
  api.roots.mockResolvedValueOnce({ items: searchExternalRoots, total: 2 });
  fireEvent.click(button("外部资料"));
  fireEvent.click(button("搜索原件"));
  await screen.findByRole("button", { name: "管理外部资料" });
  expect(input()).toHaveProperty("value", "");
  expect(screen.queryByText("上次定位")).toBeNull();
  fireEvent.click(button("关闭"));
  open();
  expect(input()).toHaveProperty("value", "🌊潮");
  fireEvent.change(input(), { target: { value: "新词" } });
  expect(screen.queryByText("上次定位")).toBeNull();
  fireEvent.click(button("关闭"));
  open();
  expect(input()).toHaveProperty("value", "");
  expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
});

it("切书后不保留命中，回到原书也不恢复旧片段", async () => {
  const { rerender, header } = setup();
  await submit();
  fireEvent.click(hits()[0]);
  await closed();
  for (const id of ["other", "book"]) {
    rerender(header(id));
    open();
    expect(input()).toHaveProperty("value", "");
    expect(screen.queryByRole("list", { name: "全文搜索结果" })).toBeNull();
    fireEvent.click(button("关闭"));
  }
});
