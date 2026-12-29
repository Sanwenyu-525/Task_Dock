/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelMobileIntakeDialog } from "./NovelMobileIntakeDialog";
import type { NovelMobileIntakeItem } from "../../../lib/bridge";

const listMock = vi.fn();
const processMock = vi.fn();

vi.mock("../../../lib/bridge", () => ({
  novelMobileIntakeList: (...args: unknown[]) => listMock(...args),
  novelMobileIntakeProcess: (...args: unknown[]) => processMock(...args),
}));

function item(overrides: Partial<NovelMobileIntakeItem> = {}): NovelMobileIntakeItem {
  return {
    id: "intake-1",
    projectId: "book-1",
    projectName: "雾港纪事",
    chapterId: "ch-1",
    chapterTitle: "第一章 雾里的灯塔",
    paragraphIndex: 3,
    excerpt: "灯塔在雾里眨了三下。",
    idea: "这里是不是该埋一个伏笔？",
    clientSavedAt: 1766830000000,
    clientSentAt: 1766830001000,
    receivedAt: "2026-12-29T10:00:00Z",
    status: "pending",
    revision: 1,
    resolvedAt: null,
    resolutionReason: "",
    resolutionNote: "",
    targetKind: "none",
    targetId: null,
    targetProjectId: null,
    chapterUpdatedAt: null,
    chapterHash: null,
    sourceAvailable: true,
    sourceChanged: false,
    ...overrides,
  };
}

const notice = vi.fn();
const changed = vi.fn();
const close = vi.fn();

function renderDialog() {
  return render(
    <NovelMobileIntakeDialog
      open
      projectId="book-1"
      onClose={close}
      onNotice={notice}
      onChanged={changed}
    />,
  );
}

beforeEach(() => {
  listMock.mockReset();
  processMock.mockReset();
  notice.mockClear();
  changed.mockClear();
  close.mockClear();
});
afterEach(cleanup);

it("加载当前作品的待处理批注并展示快照、来源状态与警告标记", async () => {
  listMock.mockResolvedValue({
    items: [item({ sourceChanged: true })],
    nextCursor: null,
  });
  renderDialog();
  expect(await screen.findByText("灯塔在雾里眨了三下。")).toBeTruthy();
  expect(screen.getByText("第一章 雾里的灯塔")).toBeTruthy();
  expect(screen.getByText(/雾港纪事 · 第 4 段/)).toBeTruthy();
  expect(screen.getByText("这里是不是该埋一个伏笔？")).toBeTruthy();
  expect(screen.getByText("原稿已更新，摘录为批注时的快照")).toBeTruthy();
  expect(listMock).toHaveBeenCalledWith("book-1", "pending", null, 100);
});

it("收入资料带 expectedRevision 与当前作品，成功后从待处理列表移除并通知宿主", async () => {
  listMock.mockResolvedValue({ items: [item()], nextCursor: null });
  processMock.mockResolvedValue({
    id: "intake-1",
    status: "materialized",
    revision: 2,
    resolvedAt: "2026-12-29T10:01:00Z",
    targetKind: "note",
    targetId: "note-1",
    targetProjectId: "book-1",
    changed: true,
  });
  renderDialog();
  fireEvent.click(await screen.findByRole("button", { name: /收入资料/ }));
  await waitFor(() => expect(processMock).toHaveBeenCalledWith("intake-1", 1, "materialize_note", "book-1", null));
  await waitFor(() => expect(screen.queryByText("灯塔在雾里眨了三下。")).toBeNull());
  expect(changed).toHaveBeenCalledTimes(1);
  expect(notice).toHaveBeenCalledWith("ok", "已收入资料，并生成来源批注笔记。");
});

it("忽略后的批注出现在已忽略筛选，可恢复待处理并从该筛选移除", async () => {
  listMock.mockImplementation((_projectId: string, status: string) => {
    if (status === "pending") return Promise.resolve({ items: [item()], nextCursor: null });
    if (status === "ignored") {
      return Promise.resolve({
        items: [item({ status: "ignored", revision: 3, resolvedAt: "2026-12-29T10:01:00Z", resolutionReason: "ignored" })],
        nextCursor: null,
      });
    }
    return Promise.resolve({ items: [], nextCursor: null });
  });
  processMock.mockResolvedValue({
    id: "intake-1",
    status: "pending",
    revision: 4,
    resolvedAt: null,
    targetKind: "none",
    targetId: null,
    targetProjectId: null,
    changed: true,
  });
  renderDialog();
  fireEvent.click(await screen.findByRole("tab", { name: "已忽略" }));
  const restore = await screen.findByRole("button", { name: /恢复待处理/ });
  expect(screen.getByText("已忽略", { selector: ".novel-intake-pill" })).toBeTruthy();
  fireEvent.click(restore);
  await waitFor(() => expect(processMock).toHaveBeenCalledWith("intake-1", 3, "reopen", null, null));
  await waitFor(() => expect(screen.queryByText("灯塔在雾里眨了三下。")).toBeNull());
  expect(notice).toHaveBeenCalledWith("info", "已恢复为待处理。");
});

it("处理冲突时保留原卡片并展示可读错误，不伪造成功", async () => {
  listMock.mockResolvedValue({ items: [item()], nextCursor: null });
  processMock.mockRejectedValue(new Error("批注刚被处理过，请刷新后重试"));
  renderDialog();
  fireEvent.click(await screen.findByRole("button", { name: /收入资料/ }));
  expect(await screen.findByText("处理失败：批注刚被处理过，请刷新后重试")).toBeTruthy();
  expect(screen.getByText("灯塔在雾里眨了三下。")).toBeTruthy();
  expect(changed).not.toHaveBeenCalled();
  expect(notice).toHaveBeenCalledWith("error", "处理手机批注失败：批注刚被处理过，请刷新后重试");
});

it("读取失败展示错误和重试，不把空态当成功", async () => {
  listMock.mockRejectedValueOnce(new Error("数据库暂时不可用")).mockResolvedValueOnce({ items: [], nextCursor: null });
  renderDialog();
  expect(await screen.findByText("读取手机批注失败：数据库暂时不可用")).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
  });
  expect(await screen.findByText("还没有待处理的手机批注。")).toBeTruthy();
});
