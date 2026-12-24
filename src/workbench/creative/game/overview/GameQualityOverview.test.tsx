// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatLocalizedNumber } from "../../../../i18n/format";
import type { GameOverviewStats } from "../types";

const api = vi.hoisted(() => ({ gameOverviewStats: vi.fn() }));
vi.mock("../ipc", () => api);

import GameQualityOverview from "./GameQualityOverview";

function stats(overrides: Partial<GameOverviewStats> = {}): GameOverviewStats {
  return {
    projectId: "game-1",
    assetCount: 12345,
    buildCount: 11,
    successfulBuildCount: 5,
    failedBuildCount: 3,
    plannedBuildCount: 2,
    testCount: 17,
    passedTestCount: 9,
    failedTestCount: 1,
    blockedTestCount: 4,
    latestBuildAt: "2026-12-06T09:00:00+08:00",
    latestBuildStatus: "failed",
    updatedAt: "2026-12-06T09:00:00+08:00",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const callbacks = { onOpenBuilds: vi.fn(), onOpenAssets: vi.fn() };

beforeEach(() => {
  vi.clearAllMocks();
  api.gameOverviewStats.mockResolvedValue(stats());
});
afterEach(cleanup);

describe("GameQualityOverview", () => {
  it("按聚合接口展示登记数量与真实状态，两个入口触发导航回调", async () => {
    render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    await screen.findByText("构建失败");

    const builds = screen.getByRole("heading", { name: /构建记录/ }).closest(".gq-tile") as HTMLElement;
    expect(within(builds).getByText("11")).toBeTruthy();
    expect(within(builds).getByText("成功 5")).toBeTruthy();
    expect(within(builds).getByText("失败 3")).toBeTruthy();
    expect(within(builds).getByText("计划中 2")).toBeTruthy();
    expect(within(builds).getByText("其他状态 1 条")).toBeTruthy();
    expect(builds.querySelector("time")?.dateTime).toBe("2026-12-06T09:00:00+08:00");

    const tests = screen.getByRole("heading", { name: /测试记录/ }).closest(".gq-tile") as HTMLElement;
    expect(within(tests).getByText("17")).toBeTruthy();
    expect(within(tests).getByText("53%")).toBeTruthy();
    expect(within(tests).getByText("1 项失败")).toBeTruthy();
    expect(within(tests).getByText("通过 9")).toBeTruthy();
    expect(within(tests).getByText("受阻 4")).toBeTruthy();
    expect(within(tests).getByText("失败 1")).toBeTruthy();
    expect(within(tests).getByText("其他状态 3 条")).toBeTruthy();
    expect(screen.getByText(formatLocalizedNumber(12345))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "构建与测试" }));
    fireEvent.click(screen.getByRole("button", { name: "查看资源" }));
    expect(callbacks.onOpenBuilds).toHaveBeenCalledOnce();
    expect(callbacks.onOpenAssets).toHaveBeenCalledOnce();
    expect(api.gameOverviewStats).toHaveBeenCalledExactlyOnceWith("game-1");
  });

  it("没有记录时显示空态，缺失的最近构建不冒充成功", async () => {
    api.gameOverviewStats.mockResolvedValue(stats({
      assetCount: 0, buildCount: 0, successfulBuildCount: 0, failedBuildCount: 0,
      plannedBuildCount: 0, testCount: 0, passedTestCount: 0, failedTestCount: 0,
      blockedTestCount: 0, latestBuildAt: null, latestBuildStatus: null, updatedAt: null,
    }));
    render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    await screen.findByText("暂无构建记录");
    expect(screen.getByText("暂无测试记录")).toBeTruthy();
    expect(screen.queryByText("构建成功")).toBeNull();
    expect(screen.queryByText("最近构建")).toBeNull();
    expect(screen.getByRole("button", { name: "查看资源" }).hasAttribute("disabled")).toBe(false);
  });

  it("有构建但日期或状态缺失时保留未知语义", async () => {
    api.gameOverviewStats.mockResolvedValue(stats({ latestBuildAt: null, latestBuildStatus: null }));
    render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    await screen.findByText("状态未记录");
    expect(screen.getByText("构建时间未记录")).toBeTruthy();
    expect(screen.queryByText("构建成功")).toBeNull();
  });

  it("请求失败不显示零值或旧统计，只在手动重试后重新读取", async () => {
    api.gameOverviewStats.mockRejectedValueOnce(new Error("数据库忙"));
    render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    expect((await screen.findByRole("alert")).textContent).toContain("数据库忙");
    expect(screen.queryByRole("heading", { name: /构建记录/ })).toBeNull();
    expect(api.gameOverviewStats).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "查看资源" }));
    expect(callbacks.onOpenAssets).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "重试读取" }));
    await screen.findByText("构建失败");
    expect(api.gameOverviewStats).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("父层重渲染和更换回调不会重复请求", async () => {
    const view = render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    await screen.findByText("构建失败");
    view.rerender(<GameQualityOverview projectId="game-1" onOpenBuilds={() => {}} onOpenAssets={() => {}} />);
    await act(async () => {});
    expect(api.gameOverviewStats).toHaveBeenCalledTimes(1);
  });

  it("切项目后隐藏旧统计，迟到的旧响应不能覆盖当前项目", async () => {
    const oldRequest = deferred<GameOverviewStats>();
    const newRequest = deferred<GameOverviewStats>();
    api.gameOverviewStats.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise);
    const view = render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    view.rerender(<GameQualityOverview projectId="game-2" {...callbacks} />);
    expect(screen.getByText("正在读取质量与资源…")).toBeTruthy();
    await act(async () => newRequest.resolve(stats({ projectId: "game-2", assetCount: 42 })));
    expect(screen.getByText("42")).toBeTruthy();
    await act(async () => oldRequest.resolve(stats()));
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.queryByText(formatLocalizedNumber(12345))).toBeNull();
    expect(api.gameOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("拒绝归属其他项目的统计响应", async () => {
    api.gameOverviewStats.mockResolvedValue(stats({ projectId: "wrong-project" }));
    render(<GameQualityOverview projectId="game-1" {...callbacks} />);
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("统计与当前项目不一致"));
    expect(screen.queryByText(formatLocalizedNumber(12345))).toBeNull();
    expect(screen.getByRole("button", { name: "重试读取" })).toBeTruthy();
  });
});
