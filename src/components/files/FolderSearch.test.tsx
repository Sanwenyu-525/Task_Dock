/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { FsDirListing, FsEntry } from "../../lib/contracts/models";

const bridge = vi.hoisted(() => ({ fsListDir: vi.fn() }));
vi.mock("../../lib/bridge", () => bridge);
vi.mock("../../hooks/useLocale", async () => {
  const { translate } = await import("../../i18n");
  return {
    useLocale: () => ({
      locale: "en-US",
      t: (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
        translate("en-US", key, params),
    }),
  };
});

import FolderSearch from "./FolderSearch";
import { scanFolders } from "./useFolderDeepSearch";

const desktopPath = "D:\\OneDrive\\桌面";

function dir(name: string): FsEntry {
  return { name, kind: "dir", ext: "", size: null, modifiedMs: 1000, hidden: false, category: "folder" };
}

function file(name: string): FsEntry {
  return { name, kind: "file", ext: "md", size: 12, modifiedMs: 1000, hidden: false, category: "text" };
}

function listing(path: string, entries: FsEntry[], hasMore = false): FsDirListing {
  return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore, skippedUnreadable: 0 };
}

function setup() {
  const onOpen = vi.fn();
  render(
    <FolderSearch
      knownFolders={[{ path: desktopPath, name: "Desktop", kind: "desktop" }]}
      volumes={["C:\\"]}
      extraDirs={["D:\\Novel"]}
      currentPath="D:\\Novel"
      onOpen={onOpen}
    />,
  );
  return { onOpen, input: screen.getByRole("combobox") };
}

beforeEach(() => {
  bridge.fsListDir.mockImplementation(async (path: string) =>
    path.toLowerCase() === "d:\\novel"
      ? listing(path, [dir("第二卷"), dir("第一卷"), file("readme.md")])
      : listing(path, []),
  );
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("打开文件夹对话框的目录语义检索", () => {
  it("中文关键词直接命中常用位置，并说明是同义词命中", async () => {
    const { input, onOpen } = setup();
    fireEvent.change(input, { target: { value: "桌面" } });
    const option = await screen.findByRole("option");
    expect(option.getAttribute("title")).toBe(desktopPath);
    expect(screen.getByText("Bilingual match")).toBeTruthy();
    fireEvent.click(option);
    expect(onOpen).toHaveBeenCalledWith(desktopPath);
  });

  it("英文关键词 desktop 命中同一个中文目录", async () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "desktop" } });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.getAttribute("title"))).toContain(desktopPath);
  });

  it("深度检索在最近目录下找到叶子目录，并展示完整路径", async () => {
    const { input, onOpen } = setup();
    fireEvent.change(input, { target: { value: "第二卷" } });
    await waitFor(
      () => expect(screen.getAllByRole("option").map((option) => option.getAttribute("title")))
        .toContain("D:\\Novel\\第二卷"),
      { timeout: 3000 },
    );
    expect(screen.getByText("D:\\Novel\\第二卷")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("option")[0]);
    expect(onOpen).toHaveBeenCalledWith("D:\\Novel\\第二卷");
  });

  it("方向键选择 + 回车打开首个命中", async () => {
    const { input, onOpen } = setup();
    fireEvent.change(input, { target: { value: "桌面" } });
    await screen.findByRole("option");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(desktopPath);
  });

  it("没有匹配时给出空状态与下一步提示", async () => {
    const { input } = setup();
    fireEvent.change(input, { target: { value: "zzz" } });
    expect(await screen.findByText("No matching folder")).toBeTruthy();
    expect(screen.getByText("Try another keyword, or pick a folder level by level below")).toBeTruthy();
  });

  it("命中上限触发时如实说明结果可能不完整", async () => {
    bridge.fsListDir.mockImplementation(async (path: string) =>
      path.toLowerCase() === "d:\\novel"
        ? listing(path, Array.from({ length: 70 }, (_, index) => dir(`第二卷-${index}`)))
        : listing(path, []),
    );
    const { input } = setup();
    fireEvent.change(input, { target: { value: "第二卷" } });
    expect(await screen.findByText(/Results may be incomplete/, undefined, { timeout: 3000 })).toBeTruthy();
  });

  it("时间预算到点即收工，已读到的命中保留并标注可能不完整", async () => {
    // 根目录立刻给出命中，子目录慢 300ms；预算 60ms：命中要留下，且如实标注不完整。
    bridge.fsListDir.mockImplementation((path: string) => {
      if (path.toLowerCase() === "d:\\novel") {
        return Promise.resolve(listing(path, [dir("第二卷"), dir("slow-child")]));
      }
      return new Promise((resolve) => setTimeout(() => resolve(listing(path, [])), 300));
    });
    const result = await scanFolders("第二卷", ["D:\\Novel"], { deadlineMs: 60 });
    expect(result.status).toBe("done");
    expect(result.hits.map((hit) => hit.path)).toContain("D:\\Novel\\第二卷");
    expect(result.truncated).toBe(true);
  });

  it("预算内读完时不算截断", async () => {
    bridge.fsListDir.mockImplementation(async (path: string) =>
      path.toLowerCase() === "d:\\novel" ? listing(path, [dir("第二卷")]) : listing(path, []),
    );
    const result = await scanFolders("第二卷", ["D:\\Novel"], { deadlineMs: 2000 });
    expect(result.hits.map((hit) => hit.path)).toEqual(["D:\\Novel\\第二卷"]);
    expect(result.truncated).toBe(false);
  });
});