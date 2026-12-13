/**
 * @vitest-environment jsdom
 */
//! P1 搜索请求代际：停止 A 后立即开始 B，A 晚到不得覆盖 B 的结果或状态。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SearchResult } from "../../lib/filesWorkspace/workspaceSearch";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string) => key,
  }),
}));

vi.mock("../../lib/filesWorkspace/workspaceSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/filesWorkspace/workspaceSearch")>();
  return { ...actual, searchWorkspace: vi.fn() };
});

import { searchWorkspace } from "../../lib/filesWorkspace/workspaceSearch";
import WorkspaceSearchDialog from "./WorkspaceSearchDialog";

const runSearch = vi.mocked(searchWorkspace);

afterEach(() => {
  cleanup();
  runSearch.mockReset();
});

function result(name: string): SearchResult {
  return {
    hits: [
      {
        paneId: "p1",
        paneLabel: "A",
        dirPath: "D:\\a",
        path: `D:\\a\\${name}`,
        entry: { name, kind: "file", ext: "txt", size: 1, modifiedMs: 1, hidden: false, category: "text" },
      },
    ],
    dirsVisited: 1,
    filesScanned: 1,
    truncated: false,
    failedDirs: 0,
    cancelled: false,
    complete: true,
  };
}

describe("WorkspaceSearchDialog 请求代际", () => {
  it("旧请求 A 晚到时不覆盖新请求 B 的结果", async () => {
    let resolveA: (value: SearchResult) => void = () => {};
    let resolveB: (value: SearchResult) => void = () => {};
    runSearch
      .mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { resolveA = resolve; }))
      .mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { resolveB = resolve; }));

    render(
      <WorkspaceSearchDialog
        open
        sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]}
        onClose={vi.fn()}
        onReveal={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fw.search.start/ }));
    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /fw.search.stop/ }));
    fireEvent.click(screen.getByRole("button", { name: /fw.search.start/ }));
    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(2));

    await act(async () => resolveB(result("new.txt")));
    await waitFor(() => expect(screen.getByText("new.txt")).toBeTruthy());

    await act(async () => resolveA(result("old.txt")));
    await waitFor(() => expect(screen.queryByText("old.txt")).toBeNull());
    expect(screen.getByText("new.txt")).toBeTruthy();
  });

  it("主动停止清除进度，不冒充无结果，也不接受晚到的进度或结果", async () => {
    const report = { dirsVisited: 1, filesScanned: 3, hits: 0, currentDir: "D:\\a" };
    let finish!: (value: SearchResult) => void;
    runSearch.mockImplementationOnce((_sources, _options, onProgress) => {
      onProgress?.(report);
      return new Promise<SearchResult>((resolve) => { finish = resolve; });
    });

    render(
      <WorkspaceSearchDialog
        open
        sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]}
        onClose={vi.fn()}
        onReveal={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /fw.search.start/ }));
    expect(await screen.findByText("fw.search.progress")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /fw.search.stop/ }));

    expect(screen.getByText("fw.search.cancelled")).toBeTruthy();
    expect(screen.queryByText("fw.search.progress")).toBeNull();
    expect(screen.queryByText("fw.search.empty")).toBeNull();
    expect(screen.getByRole("button", { name: /fw.search.start/ })).toBeTruthy();

    await act(async () => {
      runSearch.mock.calls[0][2]?.({ ...report, filesScanned: 10, hits: 1 });
      finish(result("late.txt"));
    });
    expect(screen.getByText("fw.search.cancelled")).toBeTruthy();
    expect(screen.queryByText("fw.search.progress")).toBeNull();
    expect(screen.queryByText("late.txt")).toBeNull();
  });

  it.each(["", "new"])("修改关键词为 %j 后拒收上一代结果", async (nextQuery) => {
    let finishOld!: (value: SearchResult) => void;
    runSearch
      .mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { finishOld = resolve; }))
      .mockResolvedValue(result("new.txt"));

    render(
      <WorkspaceSearchDialog
        open
        sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]}
        onClose={vi.fn()}
        onReveal={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText("fw.search.keywordPlaceholder");
    fireEvent.change(input, { target: { value: "old" } });
    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(1), { timeout: 1500 });

    fireEvent.change(input, { target: { value: nextQuery } });
    await act(async () => finishOld(result("old.txt")));
    expect(screen.queryByText("old.txt")).toBeNull();

    if (!nextQuery) {
      expect(runSearch).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole("button", { name: /fw.search.start/ }));
      await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(2));
      expect(runSearch.mock.calls[1][1].query).toBe("");
    } else {
      await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(2), { timeout: 1500 });
      expect(runSearch.mock.calls[1][1].query).toBe(nextQuery);
    }
  });

  it.each(["extensions", "hidden"])("修改 %s 筛选后，防抖期间拒收旧结果", async (field) => {
    let finish!: (value: SearchResult) => void;
    runSearch
      .mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { finish = resolve; }))
      .mockResolvedValue(result("new.png"));

    render(<WorkspaceSearchDialog open sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]} onClose={vi.fn()} onReveal={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText("fw.search.keywordPlaceholder"), { target: { value: "search" } });
    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(1), { timeout: 1500 });
    if (field === "extensions") {
      fireEvent.change(screen.getByPlaceholderText("png, mp4, tsx"), { target: { value: "png" } });
    } else {
      fireEvent.click(screen.getByRole("checkbox", { name: "fw.search.includeHidden" }));
    }
    await act(async () => finish(result("stale.txt")));
    expect(runSearch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("stale.txt")).toBeNull();

    expect(await screen.findByText("new.png")).toBeTruthy();
    expect(runSearch).toHaveBeenCalledTimes(2);
    const options = runSearch.mock.calls[1][1];
    expect(options.query).toBe("search");
    if (field === "extensions") expect(options.extensions).toEqual(["png"]);
    else expect(options.includeHidden).toBe(true);
  });

  it.each(["enter", "button"])("输入后立即用 %s 搜索，只执行一次", async (mode) => {
    vi.useFakeTimers();
    try {
      let finish!: (value: SearchResult) => void;
      runSearch.mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { finish = resolve; }));
      runSearch.mockResolvedValue(result("duplicate.txt"));
      render(<WorkspaceSearchDialog open sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]} onClose={vi.fn()} onReveal={vi.fn()} />);
      const input = screen.getByPlaceholderText("fw.search.keywordPlaceholder");
      fireEvent.change(input, { target: { value: "manual" } });
      if (mode === "enter") fireEvent.keyDown(input, { key: "Enter" });
      else fireEvent.click(screen.getByRole("button", { name: /fw.search.start/ }));
      expect(runSearch).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(400); });
      expect(runSearch).toHaveBeenCalledTimes(1);
      await act(async () => finish(result("manual.txt")));
      expect(screen.getByText("manual.txt")).toBeTruthy();
      expect(screen.queryByText("duplicate.txt")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([{ isComposing: true }, { keyCode: 229 }])("输入法确认键不触发手动搜索（%j）", async (ime) => {
    runSearch.mockResolvedValue(result("资料.txt"));
    render(<WorkspaceSearchDialog open sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]} onClose={vi.fn()} onReveal={vi.fn()} />);
    const input = screen.getByPlaceholderText("fw.search.keywordPlaceholder");
    fireEvent.change(input, { target: { value: "ziliao" } });
    fireEvent.keyDown(input, { key: "Enter", ...ime });
    expect(runSearch).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "资料" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: false });
    expect(runSearch).toHaveBeenCalledTimes(1);
    expect(runSearch.mock.calls[0][1].query).toBe("资料");
    expect(await screen.findByText("资料.txt")).toBeTruthy();
  });

  it("输入法组词超过防抖时间也只搜索最终上屏的文字", async () => {
    vi.useFakeTimers();
    try {
      runSearch.mockResolvedValue(result("资料.txt"));
      render(<WorkspaceSearchDialog open sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]} onClose={vi.fn()} onReveal={vi.fn()} />);
      const input = screen.getByPlaceholderText("fw.search.keywordPlaceholder");
      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: "ziliao" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(500); });
      expect(runSearch).not.toHaveBeenCalled();

      fireEvent.change(input, { target: { value: "资料" } });
      fireEvent.compositionEnd(input, { data: "资料" });
      await act(async () => { await vi.advanceTimersByTimeAsync(350); });
      expect(runSearch).toHaveBeenCalledTimes(1);
      expect(runSearch.mock.calls[0][1].query).toBe("资料");
      expect(screen.getByText("资料.txt")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("连续输入只保留最后一代：防抖后只发一次，且用最新关键词", async () => {
    runSearch.mockResolvedValue(result("hit.txt"));

    render(
      <WorkspaceSearchDialog
        open
        sources={[{ paneId: "p1", label: "A", path: "D:\\a" }]}
        onClose={vi.fn()}
        onReveal={vi.fn()}
      />,
    );

    const input = screen.getByPlaceholderText("fw.search.keywordPlaceholder");
    fireEvent.change(input, { target: { value: "l" } });
    fireEvent.change(input, { target: { value: "lo" } });
    fireEvent.change(input, { target: { value: "log" } });

    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(1), { timeout: 1500 });
    expect(runSearch.mock.calls[0][1].query).toBe("log");

    fireEvent.change(input, { target: { value: "log2" } });
    await waitFor(() => expect(runSearch).toHaveBeenCalledTimes(2), { timeout: 1500 });
    expect(runSearch.mock.calls[1][1].query).toBe("log2");
  });
});
