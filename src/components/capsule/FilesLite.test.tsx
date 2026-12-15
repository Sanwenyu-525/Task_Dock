/**
 * @vitest-environment jsdom
 */
//! 文件工作区面板（胶囊内）的真实性约束：
//! 1. 只列真实存在的 `pinnedDirs` / `recentDirs`，收藏项不在「最近」里重复出现；
//! 2. 点目录 = 复制路径（不做假的「定位到该目录」——胶囊与工作台是两个窗口）；
//! 3. 没有目录时是空态 + 完整页出口，不伪装成「加载中」；
//! 4. 完整页出口走既有导航事务（`openWorkbench({tab:"files"})`）。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const copyText = vi.fn(async (_text: string) => true);
vi.mock("../../lib/clipboard", () => ({ copyText: (text: string) => copyText(text) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));

import FilesLite from "./FilesLite";
import { openWorkbench } from "../../lib/workbenchNav";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { FILE_WORKSPACE_SETTING_KEY, GLOBAL_STATE_KEY } from "../../lib/filesWorkspace/persist";

const PINNED = ["D:\\Work\\TaskDock"];
const RECENT = ["D:\\Work\\TaskDock", "C:\\Users\\ASUS\\Downloads"];

beforeEach(() => {
  cleanup();
  copyText.mockClear();
  vi.mocked(openWorkbench).mockClear();
  useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [] });
  // 设置快照默认清空：胶囊窗口不挂载文件页，目录真值来自这里。
  useSettingsStore.setState({ settings: null });
});

describe("FilesLite（胶囊内的文件工作区面板）", () => {
  it("收藏目录不会在最近目录里重复出现", () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: PINNED, recentDirs: RECENT });
    render(<FilesLite />);
    expect(screen.getAllByText("TaskDock")).toHaveLength(1);
    expect(screen.getByText("Downloads")).toBeTruthy();
    expect(screen.getByText("收藏 1 · 最近 1")).toBeTruthy();
  });

  it("点目录复制路径并给出提示", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [RECENT[1]] });
    render(<FilesLite />);
    const row = screen.getByRole("button", { name: "复制「Downloads」的路径" });
    await act(async () => {
      fireEvent.click(row);
    });
    expect(copyText).toHaveBeenCalledWith("C:\\Users\\ASUS\\Downloads");
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制路径"));
  });

  it("复制失败如实提示，不假装成功", async () => {
    copyText.mockResolvedValueOnce(false);
    useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [RECENT[1]] });
    render(<FilesLite />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制「Downloads」的路径" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("复制失败，请重试"));
  });

  it("没有任何目录时是空态 + 完整页出口（不是一直转圈）", async () => {
    render(<FilesLite />);
    expect(screen.getByText("还没有收藏或打开过目录")).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开文件工作区" }));
    });
    expect(vi.mocked(openWorkbench)).toHaveBeenCalledWith({ tab: "files" });
  });

  // 胶囊窗口从不挂载文件页，store 永远是空数组；目录真值在设置键里。
  // 这条锁住「面板不该因为 store 没 hydrate 就显示空态」。
  it("store 为空时，用设置快照里的最近目录渲染", () => {
    useSettingsStore.setState({
      settings: {
        [FILE_WORKSPACE_SETTING_KEY]: {
          version: 1,
          templates: [],
          recentTemplates: [],
          states: {
            [GLOBAL_STATE_KEY]: {
              tree: { kind: "pane", paneId: "p1" },
              panes: [],
              activePaneId: "p1",
              pinnedDirs: [],
              recentDirs: ["D:\\Develop\\task_dock", "C:\\Users\\ASUS\\Desktop"],
            },
          },
        },
      } as never,
    });
    render(<FilesLite />);
    expect(screen.getByText("task_dock")).toBeTruthy();
    expect(screen.getByText("Desktop")).toBeTruthy();
    expect(screen.queryByText("还没有收藏或打开过目录")).toBeNull();
  });
});