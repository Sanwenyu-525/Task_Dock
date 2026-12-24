/**
 * @vitest-environment jsdom
 */
//! 阶段二：胶囊文件列表实时性回归。
//!
//! 覆盖：
//! 1. 外部 `fs-dir-changed` 事件到达后新行自动出现，无需点刷新；
//! 2. 签名 modifiedMs 变化后，窗口重新获得焦点自动重载；
//! 3. 自动刷新后保留：已展开的行操作条、筛选词、列表滚动位置；
//! 4. 刷新失败保留旧行，显示「读取失败，显示的是上次结果」+ 重试入口，不冒充空目录。
//!
//! 未决预演 / 冲突冻结期不覆盖列表的闸门，由内核测试
//! `useDirListing.test.tsx` 的「冻结闸门」用例覆盖（kernel 级 renderHook 传 frozen）。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsDirListing, FsEntry } from "../../lib/contracts/models";

const fsListDir = vi.fn();
const fsPlaces = vi.fn();
const fsKnownFoldersList = vi.fn();
const fsDirSignature = vi.fn();
const fsStat = vi.fn();
const fsJobs = vi.fn();
const fsJobReport = vi.fn();
const fsCopyJobStart = vi.fn();
const onRecycleJobProgress = vi.fn();
const dragPayloadDiscard = vi.fn();

const eventHandlers = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: (name: string, handler: (event: { payload: unknown }) => void) => {
    eventHandlers.set(name, handler);
    return Promise.resolve(() => undefined);
  },
}));
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fsListDir: (...a: unknown[]) => fsListDir(...a),
    fsPlaces: (...a: unknown[]) => fsPlaces(...a),
    fsKnownFoldersList: (...a: unknown[]) => fsKnownFoldersList(...a),
    fsDirSignature: (...a: unknown[]) => fsDirSignature(...a),
    fsStat: (...a: unknown[]) => fsStat(...a),
    fsJobs: (...a: unknown[]) => fsJobs(...a),
    fsJobReport: (...a: unknown[]) => fsJobReport(...a),
    fsCopyJobStart: (...a: unknown[]) => fsCopyJobStart(...a),
    onRecycleJobProgress: (...a: unknown[]) => onRecycleJobProgress(...a),
    dragPayloadDiscard: (...a: unknown[]) => dragPayloadDiscard(...a),
  };
});

import FilesLite from "./FilesLite";
import {
  DIR_CHANGED_EVENT,
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";

const WORK = "D:\\Work\\TaskDock";

function entry(name: string, kind: "dir" | "file" = "file"): FsEntry {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : (name.split(".").pop() ?? ""),
    size: kind === "dir" ? null : 2048,
    modifiedMs: 1,
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
  };
}

function listing(path: string, entries: FsEntry[], over: Partial<FsDirListing> = {}): FsDirListing {
  return {
    path,
    entries,
    scanned: entries.length,
    nextOffset: entries.length,
    hasMore: false,
    ...over,
  };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve(); });
}

function fireDirChanged(): void {
  const handler = eventHandlers.get(DIR_CHANGED_EVENT);
  expect(handler).toBeTruthy();
  act(() => handler!({ payload: { path: WORK } }));
}

async function openDir(entries: FsEntry[]): Promise<void> {
  useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
  fsListDir.mockResolvedValue(listing(WORK, entries));
  render(<FilesLite />);
  fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
  await screen.findByText(entries[0].name);
}

function listElement(): HTMLElement {
  const el = document.querySelector(".cap-fs-list");
  if (!el) throw new Error("missing .cap-fs-list");
  return el as HTMLElement;
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  eventHandlers.clear();
  fsListDir.mockReset();
  fsPlaces.mockReset();
  fsKnownFoldersList.mockReset();
  fsDirSignature.mockReset();
  fsStat.mockReset();
  fsJobs.mockReset();
  fsJobReport.mockReset();
  fsCopyJobStart.mockReset();
  onRecycleJobProgress.mockReset();
  dragPayloadDiscard.mockReset();

  fsPlaces.mockResolvedValue([]);
  fsKnownFoldersList.mockResolvedValue([]);
  fsJobs.mockResolvedValue([]);
  fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [] });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
});

afterEach(async () => {
  cleanup();
  await flush();
});

describe("外部变更自动更新", () => {
  it("fs-dir-changed 事件到达后新行出现，未点手动刷新", async () => {
    await openDir([entry("a.txt")]);

    fsListDir.mockResolvedValue(listing(WORK, [entry("a.txt"), entry("b.txt")]));
    fireDirChanged();
    await screen.findByText("b.txt");
    expect(screen.getByText("a.txt")).toBeTruthy();
  });

  it("签名 modifiedMs 变化后窗口重新获得焦点自动重载", async () => {
    await openDir([entry("a.txt")]);

    fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 2 });
    fsListDir.mockResolvedValue(listing(WORK, [entry("a.txt"), entry("c.txt")]));
    act(() => window.dispatchEvent(new Event("focus")));
    await screen.findByText("c.txt");
  });
});

describe("自动刷新保留视图状态", () => {
  it("刷新后保留已展开的操作条、筛选词与滚动位置", async () => {
    await openDir([entry("a.txt"), entry("beta.md"), entry("gamma.md")]);

    // 展开 a.txt 的行操作条。
    const more = screen.getByRole("button", { name: "「a.txt」的更多操作" });
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();

    // 筛选词 + 滚动位置。
    const filter = screen.getByLabelText("筛选当前目录条目");
    fireEvent.change(filter, { target: { value: "a" } });
    const list = listElement();
    Object.defineProperty(list, "scrollTop", { value: 120, configurable: true, writable: true });

    fsListDir.mockResolvedValue(
      listing(WORK, [entry("a.txt"), entry("apple.txt"), entry("beta.md"), entry("gamma.md")]),
    );
    fireDirChanged();
    await screen.findByText("apple.txt");

    // 操作条仍展开、筛选词未被清空、滚动位置未回零。
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();
    expect((filter as HTMLInputElement).value).toBe("a");
    expect(list.scrollTop).toBe(120);
  });
});

describe("刷新失败保留旧列表", () => {
  it("外部重载失败保留旧行并显示旧结果提示与重试入口，不出现空目录空态", async () => {
    await openDir([entry("a.txt"), entry("b.txt")]);

    fsListDir.mockRejectedValueOnce(new Error("permission denied"));
    fireDirChanged();
    await screen.findByText("读取失败，显示的是上次结果");
    // 旧行保留。
    expect(screen.getByText("a.txt")).toBeTruthy();
    expect(screen.getByText("b.txt")).toBeTruthy();
    // 不伪装成空目录。
    expect(screen.queryByText("此文件夹为空")).toBeNull();

    // 重试成功后旧提示消失，新行落地。
    fsListDir.mockResolvedValue(listing(WORK, [entry("a.txt"), entry("b.txt"), entry("c.txt")]));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("c.txt");
    await waitFor(() => expect(screen.queryByText("读取失败，显示的是上次结果")).toBeNull());
  });
});
