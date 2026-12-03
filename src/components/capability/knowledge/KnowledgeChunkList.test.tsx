/**
 * @vitest-environment jsdom
 */
//! 分块诊断列表：首屏参数、分页追加去重、文档切换清理、旧请求失效、
//! projectId 传递、失败保留已加载内容、命中偏移标记。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ capabilityDocumentChunks: vi.fn() }));
vi.mock("../../../lib/bridge", () => api);

import KnowledgeChunkList, { isHitChunk } from "./KnowledgeChunkList";

beforeEach(() => api.capabilityDocumentChunks.mockReset());
afterEach(cleanup);

const chunk = (ordinal: number, startOffset: number, content: string) => ({
  ordinal,
  startOffset,
  content,
});

function page(
  chunks: ReturnType<typeof chunk>[],
  total: number,
  offset: number,
  hasMore: boolean,
) {
  return { chunks, total, offset, limit: 50, hasMore };
}

describe("KnowledgeChunkList", () => {
  it("首屏按 offset=0/limit=50 加载并传递 projectId", async () => {
    api.capabilityDocumentChunks.mockResolvedValue(page([chunk(0, 0, "第一块正文")], 1, 0, false));
    render(<KnowledgeChunkList docId="d1" projectId="p1" lastHitOffset={null} />);

    await screen.findByText("第一块正文");
    expect(api.capabilityDocumentChunks).toHaveBeenCalledWith("d1", "p1", 0, 50);
    expect(screen.getByText("第 0 块")).toBeTruthy();
    expect(screen.getByText("字符偏移 0")).toBeTruthy();
    expect(screen.getByText("已加载 1 / 共 1")).toBeTruthy();
  });

  it("加载更多按已加载量继续并去重追加", async () => {
    api.capabilityDocumentChunks
      .mockResolvedValueOnce(page([chunk(0, 0, "第一块正文")], 2, 0, true))
      .mockResolvedValueOnce(page([chunk(0, 0, "第一块正文"), chunk(1, 100, "第二块正文")], 2, 1, false));
    render(<KnowledgeChunkList docId="d1" lastHitOffset={null} />);

    await screen.findByText("第一块正文");
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText("第二块正文");
    expect(api.capabilityDocumentChunks).toHaveBeenLastCalledWith("d1", undefined, 1, 50);
    expect(screen.getAllByText("第一块正文")).toHaveLength(1);
  });

  it("切换文档清理旧块并让旧请求失效", async () => {
    let resolveOld!: (value: unknown) => void;
    const oldPromise = new Promise((resolve) => {
      resolveOld = resolve;
    });
    api.capabilityDocumentChunks.mockImplementation((docId: string) => {
      if (docId === "d1") return oldPromise;
      return Promise.resolve(page([chunk(0, 0, "新文档块")], 1, 0, false));
    });

    const { rerender } = render(<KnowledgeChunkList docId="d1" lastHitOffset={null} />);
    rerender(<KnowledgeChunkList docId="d2" lastHitOffset={null} />);
    await screen.findByText("新文档块");

    resolveOld(page([chunk(0, 0, "旧文档块")], 1, 0, false));
    await waitFor(() => expect(screen.queryByText("旧文档块")).toBeNull());
    expect(api.capabilityDocumentChunks).toHaveBeenLastCalledWith("d2", undefined, 0, 50);
  });

  it("加载更多失败时保留已加载内容", async () => {
    api.capabilityDocumentChunks
      .mockResolvedValueOnce(page([chunk(0, 0, "第一块正文")], 2, 0, true))
      .mockRejectedValueOnce(new Error("分块读取失败"));
    render(<KnowledgeChunkList docId="d1" lastHitOffset={null} />);

    await screen.findByText("第一块正文");
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText(/分块读取失败/);
    expect(screen.getByText("第一块正文")).toBeTruthy();
  });

  it("文档切换时重置 moreBusy，旧加载更多不会卡住新文档", async () => {
    let resolveOldMore!: (value: unknown) => void;
    const oldMore = new Promise((resolve) => {
      resolveOldMore = resolve;
    });
    api.capabilityDocumentChunks.mockImplementation((docId: string, _p: string | undefined, offset: number) => {
      if (docId === "d1" && offset === 0) return Promise.resolve(page([chunk(0, 0, "旧首屏")], 10, 0, true));
      if (docId === "d1") return oldMore;
      if (offset === 0) return Promise.resolve(page([chunk(0, 0, "新首屏")], 10, 0, true));
      return Promise.resolve(page([chunk(1, 100, "新第二块")], 10, 1, false));
    });

    const { rerender } = render(<KnowledgeChunkList docId="d1" lastHitOffset={null} />);
    await screen.findByText("旧首屏");
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));

    rerender(<KnowledgeChunkList docId="d2" lastHitOffset={null} />);
    await screen.findByText("新首屏");
    // 旧 d1 的加载更多还悬着；新文档的 moreBusy 已被 reset，必须能立即继续加载。
    const more = screen.getByRole("button", { name: "加载更多" });
    expect((more as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(more);
    await screen.findByText("新第二块");
    expect(api.capabilityDocumentChunks).toHaveBeenCalledWith("d2", undefined, 1, 50);

    resolveOldMore(page([chunk(1, 100, "旧第二块")], 10, 1, false));
    await waitFor(() => expect(screen.queryByText("旧第二块")).toBeNull());
    expect(screen.getByText("新第二块")).toBeTruthy();
  });

  it("命中偏移按后端分块 start_offset 精确标记，重叠窗口只命中正确一块", async () => {
    // 真实后端 1200/200 重叠窗口：第 1 块起点 1000，内容覆盖到 2200，
    // 与第 0 块（0..1200）范围重叠。旧范围判断会同时标记两块。
    api.capabilityDocumentChunks.mockResolvedValue(
      page(
        [
          chunk(0, 0, "A".repeat(1200)),
          chunk(1, 1000, "B".repeat(1200)),
        ],
        2,
        0,
        false,
      ),
    );
    render(<KnowledgeChunkList docId="d1" lastHitOffset={1000} />);

    await screen.findByText("B".repeat(1200));
    expect(screen.getAllByText("检索命中")).toHaveLength(1);
    expect(
      screen.getByText("B".repeat(1200)).closest(".kb-chunk")?.className,
    ).toContain("is-hit");
    expect(
      screen.getByText("A".repeat(1200)).closest(".kb-chunk")?.className,
    ).not.toContain("is-hit");
    expect(isHitChunk(chunk(0, 0, ""), 1000)).toBe(false);
    expect(isHitChunk(chunk(1, 1000, ""), 1000)).toBe(true);
    expect(isHitChunk(chunk(1, 1000, ""), 1001)).toBe(false);
  });

  it("Unicode 内容仍以字符起始偏移精确匹配", async () => {
    api.capabilityDocumentChunks.mockResolvedValue(
      page([chunk(0, 0, "中文😀开头"), chunk(1, 5, "😀再次命中中文")], 2, 0, false),
    );
    render(<KnowledgeChunkList docId="d1" lastHitOffset={5} />);

    await screen.findByText("😀再次命中中文");
    // start_offset 是 Unicode 字符偏移（后端 chars()），不是 UTF-16 长度或字节数。
    expect(screen.getAllByText("检索命中")).toHaveLength(1);
    expect(isHitChunk(chunk(0, 0, ""), 5)).toBe(false);
    expect(isHitChunk(chunk(1, 5, ""), 5)).toBe(true);
    expect(isHitChunk(chunk(1, 5, ""), 9)).toBe(false);
  });

  it("空文档展示空态", async () => {
    api.capabilityDocumentChunks.mockResolvedValue(page([], 0, 0, false));
    render(<KnowledgeChunkList docId="d1" lastHitOffset={null} />);
    await screen.findByText(/没有可展示的分块/);
  });
});
