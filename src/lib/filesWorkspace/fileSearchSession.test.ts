import { describe, expect, it, vi } from "vitest";

vi.mock("./workspaceSearch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspaceSearch")>();
  return { ...actual, searchWorkspace: vi.fn() };
});

import { searchWorkspace, type SearchResult } from "./workspaceSearch";
import { FileSearchSessionController } from "./fileSearchSession";

const runSearch = vi.mocked(searchWorkspace);

function result(name: string, overrides: Partial<SearchResult> = {}): SearchResult {
  return {
    hits: [
      {
        paneId: "p1",
        paneLabel: "A",
        dirPath: "D:\\a",
        path: `D:\\a\\${name}`,
        entry: {
          name,
          kind: "file",
          ext: "txt",
          size: 1,
          modifiedMs: 1,
          hidden: false,
          category: "text",
        },
      },
    ],
    dirsVisited: 1,
    filesScanned: 1,
    truncated: false,
    failedDirs: 0,
    cancelled: false,
    complete: true,
    ...overrides,
  };
}

const input = {
  sources: [{ paneId: "p1", label: "A", path: "D:\\a" }],
  options: {
    query: "log",
    extensions: [],
    category: null,
    modifiedWithinDays: null,
    maxDepth: 2,
    maxResults: 500,
    maxDirs: 200,
  },
};

describe("FileSearchSessionController", () => {
  it("后一代开始后，前一代晚到结果被丢弃且不再推送进度", async () => {
    let resolveA: (value: SearchResult) => void = () => {};
    let resolveB: (value: SearchResult) => void = () => {};
    runSearch
      .mockImplementationOnce(
        (_sources, _options, onProgress) =>
          new Promise<SearchResult>((resolve) => {
            resolveA = (value) => {
              onProgress?.({ dirsVisited: 1, filesScanned: 1, hits: 1, currentDir: "D:\\a" });
              resolve(value);
            };
          }),
      )
      .mockImplementationOnce(() => new Promise<SearchResult>((resolve) => { resolveB = resolve; }));

    const firstProgress = vi.fn();
    const secondProgress = vi.fn();
    const session = new FileSearchSessionController();
    const first = session.start({ ...input, onProgress: firstProgress });
    const second = session.start({ ...input, onProgress: secondProgress });

    await Promise.resolve();
    resolveA(result("old.txt"));
    await expect(first).resolves.toBeNull();
    expect(firstProgress).not.toHaveBeenCalled();
    expect(session.currentStatus).toBe("running");

    resolveB(result("new.txt"));
    await expect(second).resolves.toMatchObject({ hits: [{ path: "D:\\a\\new.txt" }] });
    expect(session.currentStatus).toBe("completed");
  });

  it("cancel 后当前代结果被丢弃，状态为 cancelled", async () => {
    let resolveA: (value: SearchResult) => void = () => {};
    runSearch.mockImplementationOnce(
      () => new Promise<SearchResult>((resolve) => { resolveA = resolve; }),
    );
    const session = new FileSearchSessionController();
    const pending = session.start(input);
    await Promise.resolve();
    session.cancel();
    expect(session.currentStatus).toBe("cancelled");
    resolveA(result("late.txt"));
    await expect(pending).resolves.toBeNull();
  });

  it("有失败目录或结果被截断时标记 incomplete，不冒充 completed", async () => {
    runSearch.mockResolvedValueOnce(result("partial.txt", { truncated: true, failedDirs: 1 }));
    const session = new FileSearchSessionController();
    await expect(session.start(input)).resolves.toBeTruthy();
    expect(session.currentStatus).toBe("incomplete");
  });
});
