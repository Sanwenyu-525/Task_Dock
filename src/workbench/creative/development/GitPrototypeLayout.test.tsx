// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function multiRepoProbe(ids: readonly string[]): ReturnType<typeof probePayload> {
  const payload = probePayload();
  const base = payload.risk.repos[0];
  return { risk: { ...payload.risk, risks: [], repos: ids.map((id) => ({
    ...base, devProjectId: `dp-${id}`, name: `仓库-${id}`, rootPath: `D:/repo-${id}`,
    git: { ...base.git, branch: `branch-${id}`, dirtyCount: 1 },
    changedFiles: [{ path: "src/shared.ts", status: id === "B" ? " M" : "A ", group: "src" }], risks: [],
  })) } };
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
  it("刷新删除前序仓库时稳定保留当前仓库与文件，而不是把同名相对路径切换成另一个仓库", async () => {
    api.dwsGitRiskProbe.mockResolvedValueOnce(multiRepoProbe(["A", "B", "C"]))
      .mockResolvedValueOnce(multiRepoProbe(["B", "C"]));
    render(<GitRiskPanel {...baseProps} />);
    fireEvent.click(await screen.findByRole("button", { name: "仓库-B" }));
    const list = screen.getByRole("region", { name: "变更文件列表" });
    fireEvent.click(within(list).getByRole("button", { name: /src\/shared\.ts/ }));
    expect(screen.getByRole("region", { name: "文件详情" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新探测" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "仓库-A" })).toBeNull());
    expect(screen.getByRole("button", { name: "仓库-B" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("region", { name: "文件详情" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开仓库目录" }));
    expect(api.dwsRevealPath).toHaveBeenLastCalledWith("D:/repo-B");
    expect(api.dwsRevealPath).not.toHaveBeenCalledWith("D:/repo-C");
  });

  it("刷新发现所选仓库已移除时清除同相对路径详情并等待明确重新选仓，不能打开错误目录", async () => {
    api.dwsGitRiskProbe.mockResolvedValueOnce(multiRepoProbe(["A", "B", "C"]))
      .mockResolvedValueOnce(multiRepoProbe(["A", "C"]));
    render(<GitRiskPanel {...baseProps} />);
    fireEvent.click(await screen.findByRole("button", { name: "仓库-B" }));
    fireEvent.click(within(screen.getByRole("region", { name: "变更文件列表" })).getByRole("button", { name: /src\/shared\.ts/ }));
    expect(screen.getByRole("region", { name: "文件详情" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新探测" }));
    await screen.findByText(/所选仓库已不在当前关联范围/);
    expect(screen.queryByRole("region", { name: "文件详情" })).toBeNull();
    expect(screen.queryByRole("button", { name: "打开仓库目录" })).toBeNull();
    expect(api.dwsRevealPath).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "仓库-C" }));
    expect(screen.queryByRole("region", { name: "文件详情" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开仓库目录" }));
    expect(api.dwsRevealPath).toHaveBeenCalledWith("D:/repo-C");
  });

  it("台账写入范围未知不应显示没有高危命中的确定性结论", async () => {
    const payload = multiRepoProbe(["A", "B"]);
    payload.risk.risks = [{ code: "ledger_scope_unverified", level: "warn", severity: "unknown",
      message: "显式台账不能唯一归属到已关联仓库（请指定某个仓库自己的台账目录）；本次未核对台账任务写入范围，不能据此判断没有重叠。Git 状态独立读取。", files: [] }];
    api.dwsGitRiskProbe.mockResolvedValue(payload);
    render(<GitRiskPanel {...baseProps} />);
    const metric = within(await screen.findByRole("region", { name: "风险待处理" }));
    expect(metric.getByText(/未知 1/)).toBeTruthy();
    expect(metric.getByText(/部分风险范围未核对/)).toBeTruthy();
    expect(metric.queryByText("没有高危命中")).toBeNull();
    const details = within(screen.getByRole("region", { name: "风险详情" }));
    expect(details.getByText(/本次未核对台账任务写入范围，不能据此判断没有重叠/)).toBeTruthy();
  });

  it("同一项目重新关联仓库，首帧隐藏旧目录与文件详情，迟到探测不能复写新仓库", async () => {
    let finishOld!: (value: ReturnType<typeof probePayload>) => void;
    let finishNew!: (value: ReturnType<typeof probePayload>) => void;
    const oldProbe = new Promise<ReturnType<typeof probePayload>>((resolve) => { finishOld = resolve; });
    const newProbe = new Promise<ReturnType<typeof probePayload>>((resolve) => { finishNew = resolve; });
    api.dwsGitRiskProbe.mockResolvedValueOnce(probePayload())
      .mockReturnValueOnce(oldProbe).mockReturnValueOnce(newProbe);
    const view = render(<GitRiskPanel {...baseProps} />);
    await screen.findByText("改动文件（3）");
    const fileList = screen.getByRole("region", { name: "变更文件列表" });
    fireEvent.click(within(fileList).getByRole("button", { name: /src\/workbench\/OverviewPanel\.tsx/ }));
    expect(screen.getByRole("region", { name: "文件详情" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新探测" }));

    view.rerender(<GitRiskPanel {...baseProps} devProjectId="dp-next" rootPath="D:/next" />);
    expect(screen.queryByRole("region", { name: "文件详情" })).toBeNull();
    expect(screen.queryByText("D:/task_dock")).toBeNull();
    expect(screen.queryByRole("button", { name: "打开仓库目录" })).toBeNull();
    expect(api.dwsGitRiskProbe).toHaveBeenCalledTimes(3);
    const next = probePayload();
    const repo = next.risk.repos[0];
    repo.devProjectId = "dp-next";
    repo.rootPath = "D:/next";
    repo.name = "next-repo";
    repo.git.branch = "next-branch";
    repo.git.dirtyCount = 1;
    repo.changedFiles = [{ path: "next.ts", status: " M", group: "" }];
    next.risk.risks = [];
    finishNew(next);
    await screen.findByText("改动文件（1）");
    expect(screen.getByText("next.ts")).toBeTruthy();
    await act(async () => {
      finishOld(probePayload());
      await oldProbe;
    });
    expect(screen.queryByText("改动文件（3）")).toBeNull();
    expect(screen.getByText("next.ts")).toBeTruthy();
  });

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
