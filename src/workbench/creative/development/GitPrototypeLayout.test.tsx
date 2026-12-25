// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeModuleProps } from "../types";
import GitRiskPanel from "./GitRiskPanel";
import gitRiskCss from "./gitRisk.css?raw";

const api = vi.hoisted(() => ({
  dwsGitRiskProbe: vi.fn(),
  dwsRevealPath: vi.fn(),
}));

vi.mock("./ipc", () => api);

const baseProps = {
  projectId: "p-git",
  projectName: "原型对齐仓库",
  kind: "development" as const,
  archived: false,
  rootPath: null,
  rootExists: false,
  devProjectId: "dp-git",
  onNotice: vi.fn(),
  switchModule: vi.fn(),
} as unknown as CreativeModuleProps;

function probePayload() {
  return {
    risk: {
      repos: [
        {
          devProjectId: "dp-git",
          name: "task_dock",
          rootPath: "D:/task_dock",
          exists: true,
          git: {
            status: "ok",
            branch: "main",
            detached: false,
            isWorktree: false,
            mainRepoPath: null,
            headSha: "abc1234567890",
            dirtyCount: 3,
            probedAt: "2026-12-21T14:22:05Z",
          },
          changedFiles: [
            { path: "src/workbench/OverviewPanel.tsx", status: " M", group: "src" },
            { path: "src/workbench/NewPanel.tsx", status: "A ", group: "src" },
            { path: "docs/notes.md", status: "??", group: "docs" },
          ],
          truncated: false,
          changedFilesKnown: true,
          risks: [],
        },
      ],
      risks: [
        { level: "warn", severity: "medium", code: "SHARED_FILE_TOUCH", message: "公共契约文件同时被两个并行任务修改", files: ["src/workbench/OverviewPanel.tsx"] },
        { level: "info", severity: "info", code: "UPSTREAM_UNREAD", message: "未比较远程分支：不读取领先 / 落后数量", files: [] },
      ],
      advice: "",
      persisted: true,
      history: [
        {
          id: "snap-1",
          probedAt: "2026-12-21T14:22:05Z",
          gitStatus: "ok",
          branch: "main",
          headSha: "abc1234567890",
          dirtyCount: 3,
          repoCount: 1,
          truncated: false,
        },
      ],
    },
  };
}

beforeEach(() => {
  api.dwsGitRiskProbe.mockResolvedValue(probePayload());
  api.dwsRevealPath.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("仓库与风险原型布局契约", () => {
  it("主体 1.7fr:1fr 两列在语义 DOM 前段，快照全宽卡与安全说明在后段，文件行平铺", async () => {
    const { container } = render(<GitRiskPanel {...baseProps} />);

    await screen.findByText("改动文件（3）");

    const layout = container.querySelector(".d1-git-layout");
    expect(layout).not.toBeNull();
    const mainGrid = layout!.querySelector(".d1-git-layout-grid > .d1-git-main-grid");
    expect(mainGrid).not.toBeNull();

    const leftColumn = mainGrid!.querySelector(".d1-git-main-left");
    const sideColumn = mainGrid!.querySelector(".d1-git-main-side");
    expect(leftColumn).not.toBeNull();
    expect(sideColumn).not.toBeNull();
    expect(leftColumn!.compareDocumentPosition(sideColumn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(leftColumn!.contains(screen.getByRole("region", { name: "Git 工作区变更" }))).toBe(true);

    const snapshotCard = screen.getByRole("region", { name: "本机探测快照" });
    expect(within(snapshotCard).getByText("本机探测快照（1）")).toBeTruthy();
    expect(mainGrid!.compareDocumentPosition(snapshotCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(snapshotCard).getByRole("list", { name: "探测快照列表" })).toBeTruthy();

    const safetyNote = screen.getByText(/安全检查需使用独立工具/);
    expect(snapshotCard.compareDocumentPosition(safetyNote) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 平铺文件行：无分组小标题块，行内保留状态方块、mono 路径与状态 chip。
    const fileList = screen.getByRole("region", { name: "变更文件列表" });
    expect(fileList.querySelectorAll(".d1-filegroup-head")).toHaveLength(0);
    expect(within(fileList).getAllByRole("button")).toHaveLength(3);
    expect(within(fileList).getByText("修改")).toBeTruthy();
    expect(screen.queryByText("porcelain 状态推导")).toBeNull();

    // 工具条 DOM 顺序：分组筛选按钮组在搜索框之前（视觉由 CSS 对齐左右）。
    const filterGroup = screen.getByRole("group", { name: "变更文件状态" });
    const searchInput = screen.getByRole("searchbox", { name: "搜索变更文件" });
    expect(filterGroup.compareDocumentPosition(searchInput) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    // 宽/窄容器规则写入 CSS，不依赖窗口级媒体查询。
    expect(gitRiskCss).toContain("container: d1-git-layout / inline-size");
    expect(gitRiskCss).toContain("grid-template-columns: minmax(0, 1.7fr) minmax(0, 1fr)");
    expect(gitRiskCss).toContain("@container d1-git-layout (max-width: 52rem)");
    expect(gitRiskCss).toContain("@container d1-git-page (max-width: 56rem)");
  });

  it("选中文件时右栏显示 aria-label=文件详情 卡，左列不叠卡；唯一关闭入口回到风险提示", async () => {
    const { container } = render(<GitRiskPanel {...baseProps} />);

    await screen.findByText("改动文件（3）");
    const riskRegion = screen.getByRole("region", { name: "风险清单" });
    expect(riskRegion).toBeTruthy();
    expect(within(riskRegion).getByRole("heading", { name: /风险提示/ })).toBeTruthy();

    const fileList = screen.getByRole("region", { name: "变更文件列表" });
    const fileButton = within(fileList).getByRole("button", { name: /src\/workbench\/OverviewPanel\.tsx/ });
    fireEvent.click(fileButton);
    expect(fileButton.getAttribute("aria-pressed")).toBe("true");

    const fileCard = await screen.findByRole("region", { name: "文件详情" });
    expect(within(fileCard).getByRole("heading", { name: "文件改动" })).toBeTruthy();
    expect(within(fileCard).getByText("请在 Git 客户端查看文件内容差异和增删行数。")).toBeTruthy();
    // 真实能力边界：无 git diff IPC，不渲染伪造 diff 行或增删行数。
    expect(fileCard.querySelector(".d1-diff")).toBeNull();

    const leftColumn = container.querySelector(".d1-git-main-left") as HTMLElement;
    const sideColumn = container.querySelector(".d1-git-main-side") as HTMLElement;
    expect(leftColumn).not.toBeNull();
    expect(sideColumn).not.toBeNull();
    expect(sideColumn.contains(fileCard)).toBe(true);
    expect(leftColumn.contains(fileCard)).toBe(false);
    expect(within(leftColumn).queryByRole("region", { name: "文件详情" })).toBeNull();
    expect(screen.queryByRole("region", { name: "风险清单" })).toBeNull();
    expect(screen.queryByRole("heading", { name: /风险提示/ })).toBeNull();

    // 唯一关闭入口：aria-label 兼容原测试，可见文案对齐原型「‹ 风险提示」。
    const closeButtons = screen.getAllByRole("button", { name: "关闭文件详情" });
    expect(closeButtons).toHaveLength(1);
    expect(within(fileCard).getByText("风险提示")).toBe(closeButtons[0]);
    expect(within(fileCard).queryByRole("button", { name: "打开仓库目录" })).toBeNull();

    fireEvent.click(closeButtons[0]);

    expect(screen.queryByRole("region", { name: "文件详情" })).toBeNull();
    expect(screen.getByRole("region", { name: "风险清单" })).toBeTruthy();
    expect(fileButton.getAttribute("aria-pressed")).toBe("false");
  });
});
