// @vitest-environment jsdom
//! 胶囊动作层导航契约（三层形态收敛 P0/P1，2026-11-14）。
//!
//! 锁定三件事：
//! 1. `openFullApp` 的改道分支不得谎报 switched——请求已发出 ≠ 主窗已切页，
//!    工作台导航的真实结果只能通过回执/toast 体现（P0-1）；
//! 2. `openPanelOrWorkbench` 分流：快捷页就地打开，完整功能页直达工作台
//!    （P0-2 / P1-3：不允许经旧完整面板交接页中转）；
//! 3. 动作级/对象级意图经协议下发：apps+objectId="add"、workbench+taskId
//!    （P1-1 / P1-2），不支持的动作值由工作台外壳明确拒绝。

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkbenchNavOutcome } from "../../lib/workbenchNav";

const openWorkbench = vi.fn();

vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: (...a: unknown[]) => openWorkbench(...a),
}));

// openFullApp 快捷页路径解除吸附时会 applyMode("full")：给真实回值，不碰 Tauri。
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, applyMode: vi.fn(async () => true) };
});

import { useUiStore } from "../../store/useUiStore";
import {
  openAppsAdd,
  openFullApp,
  openPanelOrWorkbench,
  openRoadmapFocus,
  openWorkbenchTaskFocus,
} from "./actions";

function okOutcome(): WorkbenchNavOutcome {
  const outcome = {
    ok: true,
    pending: false,
    status: "succeeded",
    error: null,
    requestId: 1,
    created: false,
  } as unknown as WorkbenchNavOutcome;
  outcome.settled = Promise.resolve(outcome);
  return outcome;
}

beforeEach(() => {
  openWorkbench.mockReset();
  openWorkbench.mockResolvedValue(okOutcome());
  useUiStore.setState({ tab: "agents", pendingTab: null });
});

describe("openFullApp 改道语义（P0-1）", () => {
  it("非快捷页改道工作台时返回 workbench-rerouted，不谎报 switched", () => {
    const result = openFullApp("workflows");
    expect(result).toBe("workbench-rerouted");
    expect(openWorkbench).toHaveBeenCalledTimes(1);
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workflows", projectId: null });
  });

  it("原快捷页同样直达工作台，不修改主窗标签", () => {
    const result = openFullApp("tasks");
    expect(result).toBe("workbench-rerouted");
    expect(useUiStore.getState().tab).toBe("agents");
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "tasks", projectId: null });
  });
});

describe("openPanelOrWorkbench 分流（P0-2 / P1-3）", () => {
  it("原快捷页转发直接进入工作台协议", () => {
    openPanelOrWorkbench("clipboard");
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "clipboard", projectId: null });
    expect(useUiStore.getState().tab).toBe("agents");
  });

  it("完整功能页直达工作台对应路由（失败经统一 toast 通道）", () => {
    openPanelOrWorkbench("workflows");
    expect(openWorkbench).toHaveBeenCalledTimes(1);
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workflows", projectId: null });
  });
});

describe("动作级/对象级意图经协议下发（P1-1 / P1-2）", () => {
  it("openAppsAdd = apps 页 + objectId=add（工作台真实切换成功后才写添加意图）", async () => {
    void openAppsAdd();
    await vi.waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "apps", objectId: "add" });
  });

  it("openWorkbenchTaskFocus 携带 taskId 精确定位（不是页面级落点）", async () => {
    void openWorkbenchTaskFocus("t-9");
    await vi.waitFor(() => expect(openWorkbench).toHaveBeenCalledTimes(1));
    expect(openWorkbench).toHaveBeenCalledWith({ tab: "workbench", taskId: "t-9" });
  });

  it("计划定位独立传递项目根与 plan sub，不伪造功能 ID", async () => {
    await openRoadmapFocus({ projectId: "root-1", planId: "plan-2" });
    expect(openWorkbench).toHaveBeenCalledWith({
      tab: "roadmap", projectId: "root-1", objectId: null, sub: "plan:plan-2",
    });
  });

  it("功能定位保留所属计划，兼容不带计划的旧调用", async () => {
    await openRoadmapFocus({ projectId: "root-1", planId: "plan-2", featureId: "feature-3" });
    expect(openWorkbench).toHaveBeenLastCalledWith({
      tab: "roadmap", projectId: "root-1", objectId: "feature-3", sub: "plan:plan-2",
    });
    await openRoadmapFocus({ projectId: "root-1", featureId: "feature-3" });
    expect(openWorkbench).toHaveBeenLastCalledWith({
      tab: "roadmap", projectId: "root-1", objectId: "feature-3",
    });
  });
});
