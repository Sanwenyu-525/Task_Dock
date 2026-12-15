/**
 * @vitest-environment jsdom
 */
//! 手机互传 / 工作空间面板（胶囊内）的真实性约束：
//! 1. 只读摘要：设备、最近接收、项目列表都来自后端桥，不自己编；
//! 2. 读取失败是「失败态 + 重试」，不是「还没有设备 / 还没有项目」；
//! 3. 工作空间的项目行直接用 `openProjectWorkspaceWindow({ projectId })` 开窗，
//!    后端回执没打开时如实提示，不假装成功。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mobileSyncStatus = vi.fn();
const mobileFileList = vi.fn();
const projectHubListProjects = vi.fn();
const openProjectWorkspaceWindow = vi.fn();
const openWorkbench = vi.fn();

vi.mock("../../lib/bridge", () => ({
  mobileSyncStatus: () => mobileSyncStatus(),
  mobileFileList: () => mobileFileList(),
  projectHubListProjects: () => projectHubListProjects(),
  openProjectWorkspaceWindow: (input?: { projectId?: string | null }) =>
    openProjectWorkspaceWindow(input),
}));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...a: unknown[]) => openWorkbench(...a),
}));

import MobileLite from "./MobileLite";
import WorkspaceLite from "./WorkspaceLite";

const STATUS = {
  enabled: true,
  running: true,
  port: 4200,
  lan_ip: "192.168.1.5",
  base_url: "http://192.168.1.5:4200",
  server_name: "TaskDock",
  instance_id: "i-1",
  fingerprint: "fp",
  error: null,
  pairing: null,
  paired_device: null,
  devices: [
    {
      id: "d1",
      name: "Pixel 8",
      platform: "android",
      created_at: "2026-12-01T10:00:00Z",
      last_seen_at: "2026-12-14T09:00:00Z",
      last_ip: "192.168.1.9",
      revoked_at: null,
    },
  ],
};

const FILES = [
  {
    id: "f1",
    direction: "to_desktop" as const,
    name: "screenshot.png",
    size: 2048,
    sha256: "x",
    status: "ready" as const,
    chunk_size: 1024,
    chunks: 2,
    received_chunks: 2,
    created_at: "2026-12-14T08:00:00Z",
    updated_at: "2026-12-14T08:01:00Z",
    completed_at: "2026-12-14T08:01:00Z",
  },
  {
    id: "f2",
    direction: "to_desktop" as const,
    name: "pending.zip",
    size: 1024,
    sha256: "y",
    status: "pending" as const,
    chunk_size: 1024,
    chunks: 1,
    received_chunks: 0,
    created_at: "2026-12-14T08:05:00Z",
    updated_at: "2026-12-14T08:05:00Z",
    completed_at: null,
  },
];

const PROJECTS = [
  {
    id: "p1",
    name: "群生纪",
    kind: "novel",
    status: "active",
    description: "长篇小说",
    goal: "",
    targetDate: null,
    activePlanId: null,
    createdAt: "2026-11-01T00:00:00Z",
    updatedAt: "2026-12-10T00:00:00Z",
    revision: 1,
  },
  {
    id: "p2",
    name: "Everrealm",
    kind: "game",
    status: "active",
    description: "游戏",
    goal: "",
    targetDate: null,
    activePlanId: null,
    createdAt: "2026-11-02T00:00:00Z",
    updatedAt: "2026-12-13T00:00:00Z",
    revision: 1,
    phaseCount: 2,
    taskCount: 10,
    completedTaskCount: 3,
    capabilityCount: 4,
    capabilityGapCount: 1,
    deliverableCount: 1,
  },
];

beforeEach(() => {
  cleanup();
  mobileSyncStatus.mockReset().mockResolvedValue(STATUS);
  mobileFileList.mockReset().mockResolvedValue(FILES);
  projectHubListProjects.mockReset().mockResolvedValue(PROJECTS);
  openProjectWorkspaceWindow.mockReset().mockResolvedValue({ opened: true, projectId: "p1", requestId: 1 });
  openWorkbench.mockReset().mockResolvedValue({ ok: true, status: "succeeded", error: null });
});

describe("MobileLite（胶囊内的手机互传面板）", () => {
  it("只把「已就绪的接收文件」算进最近接收，并显示已配对设备", async () => {
    render(<MobileLite />);
    await waitFor(() => expect(screen.getByText("screenshot.png")).toBeTruthy());
    // pending 的传输不是「最近收到」
    expect(screen.queryByText("pending.zip")).toBeNull();
    expect(screen.getByText("Pixel 8")).toBeTruthy();
    expect(screen.getByText("运行中 · 设备 1")).toBeTruthy();
  });

  it("读取失败显示失败态与重试，不伪装成「还没有配对的手机」", async () => {
    mobileSyncStatus.mockRejectedValueOnce(new Error("boom"));
    render(<MobileLite />);
    await waitFor(() => expect(screen.getByText("手机互传状态读取失败")).toBeTruthy());
    expect(screen.queryByText("还没有配对的手机")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });
});

describe("WorkspaceLite（胶囊内的工作空间面板）", () => {
  it("按更新时间倒序列出项目，点项目直接开它的工作空间窗口", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    const rows = screen.getAllByRole("button").filter((b) => /的工作空间窗口/.test(b.getAttribute("aria-label") ?? ""));
    expect(rows.map((b) => b.textContent)).toEqual([
      expect.stringContaining("Everrealm"),
      expect.stringContaining("群生纪"),
    ]);

    await act(async () => {
      fireEvent.click(rows[1]);
    });
    expect(openProjectWorkspaceWindow).toHaveBeenCalledWith({ projectId: "p1" });
  });

  it("后端回执没打开时如实提示", async () => {
    openProjectWorkspaceWindow.mockResolvedValueOnce({ opened: false, projectId: "p2", requestId: 2 });
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开「Everrealm」的工作空间窗口" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("工作空间窗口没有打开"));
  });

  it("读取失败显示失败态与重试，不伪装成「还没有项目」", async () => {
    projectHubListProjects.mockRejectedValueOnce(new Error("boom"));
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("项目列表读取失败")).toBeTruthy());
    expect(screen.queryByText("还没有项目")).toBeNull();
  });
});

describe("WorkspaceLite 摘要与新建项目入口", () => {
  it("摘要只展示真实任务/阶段/能力缺口计数，不出现百分比或当前阶段", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    expect(screen.getByText("任务 3/10 · 阶段 2 · 能力缺口 1")).toBeTruthy();
    // p1 没有任务/阶段字段 → 回落原有「类型 · 日期」，不写假 0
    expect(screen.getByText("novel · 2026-12-10")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.queryByText(/当前阶段/)).toBeNull();
  });

  it("刷新失败保留旧项目行并顶部提示过期，不再同时显示错误空态", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    projectHubListProjects.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "刷新项目列表" }));
    });
    expect(await screen.findByText("刷新失败，显示的是上次结果")).toBeTruthy();
    expect(screen.getByText("Everrealm")).toBeTruthy();
    expect(screen.queryByText("项目列表读取失败")).toBeNull();
  });

  it("新建项目入口只发 workspace + new-project 导航意图，不调项目创建接口", async () => {
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    });
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workspace", sub: "new-project" });
    expect(projectHubListProjects).toHaveBeenCalledTimes(1);
  });

  it("空列表：空态主操作与页头都提供新建项目入口", async () => {
    projectHubListProjects.mockResolvedValueOnce([]);
    render(<WorkspaceLite />);
    await screen.findByText("还没有项目");
    const buttons = screen.getAllByRole("button", { name: "新建项目" });
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      fireEvent.click(buttons[buttons.length - 1]);
    });
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workspace", sub: "new-project" });
  });

  it("导航失败如实提示，不宣称已打开新建框", async () => {
    openWorkbench.mockResolvedValueOnce({ ok: false, status: "failed", error: "草稿未保存" });
    render(<WorkspaceLite />);
    await waitFor(() => expect(screen.getByText("Everrealm")).toBeTruthy());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新建项目" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("草稿未保存"));
  });
});
