//! 步骤参数摘要纯函数：enter_scene 文案（已集成场景工作区，不再是「未集成」占位）。

import { describe, expect, it } from "vitest";
import { stepParamsSummary } from "./display";

describe("stepParamsSummary / enter_scene", () => {
  it("有 scene_id 时显示场景标识", () => {
    expect(
      stepParamsSummary({ step_type: "enter_scene", params: { scene_id: "abc-1" } }),
    ).toBe("场景 abc-1");
  });

  it("无 scene_id 时提示待选择", () => {
    expect(stepParamsSummary({ step_type: "enter_scene", params: {} })).toBe("（待选择场景）");
    expect(
      stepParamsSummary({ step_type: "enter_scene", params: { scene_id: "" } }),
    ).toBe("（待选择场景）");
  });
});

import { deriveRunDisplay, derivedCompletedSteps, formatLocalTime } from "./display";
import type { WorkflowRunDetail, WorkflowRunStep } from "../../lib/bridge";

function step(status: WorkflowRunStep["status"]): WorkflowRunStep {
  return {
    id: `s-${status}-${Math.random()}`,
    run_id: "run-1",
    step_id: "step-1",
    step_type: "create_task",
    display_order: 0,
    status,
    detail: "",
    result: null,
    started_at: null,
    finished_at: null,
    operation_id: "",
  };
}

function detail(overrides: Partial<WorkflowRunDetail>): WorkflowRunDetail {
  return {
    id: "run-1",
    workflow_id: "wf-1",
    workflow_name: "流程",
    status: "running",
    current_step_index: 0,
    total_steps: 3,
    completed_steps: 0,
    started_at: "2026-11-29T00:00:00Z",
    finished_at: null,
    error: null,
    steps: [],
    ...overrides,
  };
}

describe("deriveRunDisplay（P2 状态派生，不改 DB 枚举）", () => {
  it("暂停请求中 → 已暂停 → 继续请求中 依次收敛", () => {
    // 用户已点暂停，事件还没到（持久态仍 running）
    expect(
      deriveRunDisplay(detail({ status: "running" }), { paused: true, cancel_requested: false }).label,
    ).toBe("暂停请求中");
    // 事件到达：持久态 paused，用户未请求继续
    expect(
      deriveRunDisplay(detail({ status: "paused" }), { paused: true, cancel_requested: false }).label,
    ).toBe("已暂停");
    // 用户点继续，事件还没到（持久态仍 paused）
    expect(
      deriveRunDisplay(detail({ status: "paused" }), { paused: false, cancel_requested: false }).label,
    ).toBe("继续请求中");
  });

  it("取消中 / 完成但含失败步骤 / 已处理步数从回执派生", () => {
    expect(
      deriveRunDisplay(detail({ status: "running" }), { paused: false, cancel_requested: true }).label,
    ).toBe("取消中");
    const completedWithFailures = detail({
      status: "completed",
      finished_at: "2026-11-29T00:05:00Z",
      completed_steps: 99, // 冗余字段错误也不影响展示
      steps: [step("succeeded"), step("failed"), step("skipped")],
    });
    expect(deriveRunDisplay(completedWithFailures).label).toBe("已完成（含 1 步失败）");
    expect(derivedCompletedSteps(completedWithFailures)).toBe(3);
    const running = detail({ steps: [step("succeeded"), step("running"), step("pending")] });
    expect(derivedCompletedSteps(running)).toBe(1);
  });

  it("终态不受 activeRun 残留标志影响", () => {
    expect(
      deriveRunDisplay(
        detail({ status: "cancelled", finished_at: "2026-11-29T00:05:00Z" }),
        { paused: true, cancel_requested: true },
      ).label,
    ).toBe("已取消");
  });
});

describe("formatLocalTime", () => {
  it("UTC ISO 转本地可读，非法输入原样透出", () => {
    expect(formatLocalTime("2026-11-29T00:00:00Z")).toMatch(/^2026-11-2\d \d{2}:\d{2}$/);
    expect(formatLocalTime("not-a-date")).toBe("not-a-date");
    expect(formatLocalTime(null)).toBe("");
  });
});
