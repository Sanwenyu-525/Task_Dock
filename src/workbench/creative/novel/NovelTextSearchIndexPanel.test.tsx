/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelTextSearchDialog } from "./NovelTextSearchDialog";
import { NovelTextSearchIndexPanel } from "./NovelTextSearchIndexPanel";
import type { NovelTextSearchIndexStatus } from "./NovelTextSearchIpc";
import { searchPage } from "./NovelTextSearchFixtures";

const api = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

function indexStatus(overrides: Partial<NovelTextSearchIndexStatus> = {}): NovelTextSearchIndexStatus {
  return {
    projectId: "book",
    state: "current",
    indexedDocuments: 5,
    currentDocuments: 5,
    upToDateDocuments: 5,
    staleDocuments: 0,
    missingDocuments: 0,
    removedDocuments: 0,
    pendingDocuments: 0,
    indexedChapters: 3,
    indexedNotes: 1,
    indexedKnowledgeDocuments: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.invoke.mockImplementation(async (command: string) => command === "novel_text_search_index_status"
    ? indexStatus() : searchPage());
});
afterEach(cleanup);

it("通过索引管理入口显式读取并展示已同步状态，不影响普通搜索的调用顺序", async () => {
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} />);
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "索引管理" }));
  expect(await screen.findByText("已同步")).toBeTruthy();
  expect(api.invoke).toHaveBeenCalledWith("novel_text_search_index_status", { projectId: "book" });
  expect(screen.getByText(/已索引 5 \/ 5 份正文与资料，可直接搜索/)).toBeTruthy();
  expect(screen.getByText(/正文 3 份 · 关联笔记 1 份 · 知识文档 1 份/)).toBeTruthy();
  expect(screen.getByRole("button", { name: "收起索引管理" })).toBeTruthy();
  expect(api.invoke).toHaveBeenCalledTimes(1);
});

it("展示待更新原因，并按游标分多批重建，结束后刷新状态", async () => {
  const stale = indexStatus({
    state: "stale", indexedDocuments: 3, upToDateDocuments: 2, staleDocuments: 1,
    missingDocuments: 1, removedDocuments: 1, pendingDocuments: 3,
  });
  let statusCalls = 0;
  api.invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
    if (command === "novel_text_search_index_status") return ++statusCalls === 1 ? stale : indexStatus();
    if (command === "novel_text_search_rebuild_index") {
      const cursor = (args as { cursor: string | null }).cursor;
      return cursor === null
        ? { projectId: "book", processedDocuments: 2, totalDocuments: 3, done: false, nextCursor: "batch-2" }
        : { projectId: "book", processedDocuments: 1, totalDocuments: 3, done: true, nextCursor: null };
    }
    return searchPage();
  });
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "索引管理" }));
  expect(await screen.findByText("待更新")).toBeTruthy();
  expect(screen.getByText(/有 3 份待处理（已变化 1，未索引 1，已移除 1）/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
  expect(await screen.findByText("索引已重建：共 3 份正文与资料。")).toBeTruthy();
  const rebuildCalls = api.invoke.mock.calls.filter(call => call[0] === "novel_text_search_rebuild_index");
  expect(rebuildCalls).toEqual([
    ["novel_text_search_rebuild_index", { projectId: "book", cursor: null, batchSize: 8 }],
    ["novel_text_search_rebuild_index", { projectId: "book", cursor: "batch-2", batchSize: 8 }],
  ]);
  expect(statusCalls).toBe(2);
  expect(screen.getByText("已同步")).toBeTruthy();
  expect(screen.getByRole("button", { name: "收起索引管理" })).toBeTruthy();
});

it("重建期间禁用搜索并显示进度，可在当前批次结束后停止且不再请求下一批", async () => {
  let finishBatch!: (value: { projectId: string; processedDocuments: number; totalDocuments: number; done: boolean; nextCursor: string | null }) => void;
  let rebuildCall = 0;
  api.invoke.mockImplementation((command: string) => {
    if (command === "novel_text_search_index_status") return Promise.resolve(indexStatus());
    if (command === "novel_text_search_rebuild_index") {
      rebuildCall += 1;
      if (rebuildCall === 1) {
        return Promise.resolve({ projectId: "book", processedDocuments: 2, totalDocuments: 4, done: false, nextCursor: "batch-2" });
      }
      return new Promise(resolve => { finishBatch = resolve; });
    }
    return Promise.resolve(searchPage());
  });
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "索引管理" }));
  await screen.findByText("已同步");
  fireEvent.change(screen.getByLabelText("搜索词"), { target: { value: "潮" } });
  fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
  expect(await screen.findByText("正在分批重建：已完成 2 / 4 份")).toBeTruthy();
  expect((screen.getByLabelText("搜索词") as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "索引重建中…" }) as HTMLButtonElement).disabled).toBe(true);
  const stop = screen.getByRole("button", { name: "停止重建" }) as HTMLButtonElement;
  expect(stop.disabled).toBe(false);
  fireEvent.click(stop);
  expect(screen.getByRole("button", { name: "正在停止…" })).toBeTruthy();
  await act(async () => {
    finishBatch({ projectId: "book", processedDocuments: 1, totalDocuments: 4, done: false, nextCursor: "batch-3" });
  });
  expect(await screen.findByText("已停止重建：已完成 3 / 4 份，已完成的批次会保留。")).toBeTruthy();
  expect(rebuildCall).toBe(2);
  expect(screen.getByRole("button", { name: "收起索引管理" })).toBeTruthy();
  expect((screen.getByLabelText("搜索词") as HTMLInputElement).disabled).toBe(false);
});

it("重建失败时显示错误和已保留批次，允许再次重建；非法游标停止循环", async () => {
  let rebuildCall = 0;
  api.invoke.mockImplementation(async (command: string) => {
    if (command === "novel_text_search_index_status") return indexStatus({ state: "notBuilt", indexedDocuments: 0, upToDateDocuments: 0, missingDocuments: 2, pendingDocuments: 2, currentDocuments: 2, indexedChapters: 0, indexedNotes: 0, indexedKnowledgeDocuments: 0 });
    if (command === "novel_text_search_rebuild_index") {
      rebuildCall += 1;
      if (rebuildCall === 1) return { projectId: "book", processedDocuments: 1, totalDocuments: 2, done: false, nextCursor: "batch-2" };
      if (rebuildCall === 2) return { projectId: "book", processedDocuments: 0, totalDocuments: 2, done: false, nextCursor: "batch-2" };
      throw new Error("全文资料超过单份 8 MiB 上限");
    }
    return searchPage();
  });
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "索引管理" }));
  expect(await screen.findByText("尚未建立")).toBeTruthy();
  expect(screen.getByText(/尚未建立索引，共 2 份正文与资料/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "索引重建分页标记未推进，请重新开始。");
  expect(screen.getByText("已完成 1 / 2 份，已完成的批次会保留；可重新开始重建。")).toBeTruthy();
  expect((screen.getByRole("button", { name: "重建索引" }) as HTMLButtonElement).disabled).toBe(false);

  api.invoke.mockClear();
  api.invoke.mockImplementation(async (command: string) => {
    if (command === "novel_text_search_index_status") return indexStatus({ state: "notBuilt", indexedDocuments: 0, upToDateDocuments: 0, missingDocuments: 2, pendingDocuments: 2, currentDocuments: 2, indexedChapters: 0, indexedNotes: 0, indexedKnowledgeDocuments: 0 });
    if (command === "novel_text_search_rebuild_index") throw new Error("全文资料超过单份 8 MiB 上限");
    return searchPage();
  });
  fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
  await waitFor(() => expect(screen.getByRole("alert")).toHaveProperty("textContent", "全文资料超过单份 8 MiB 上限"));
});

it("外部文件范围说明不进入全文索引，不请求状态接口", () => {
  render(<NovelTextSearchIndexPanel projectId="book" active={false} />);
  expect(screen.getByText(/外部文件按「外部资料」的扫描结果检索，不写入全文索引/)).toBeTruthy();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("刷新状态失败展示错误且不伪造已同步，重新打开面板可重试", async () => {
  let fail = true;
  api.invoke.mockImplementation(async (command: string) => {
    if (command === "novel_text_search_index_status") {
      if (fail) throw new Error("索引版本较新，请更新应用");
      return indexStatus();
    }
    return searchPage();
  });
  render(<NovelTextSearchDialog open projectId="book" onClose={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "索引管理" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "索引版本较新，请更新应用");
  expect(screen.queryByText("已同步")).toBeNull();
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
  expect(await screen.findByText("已同步")).toBeTruthy();
});
