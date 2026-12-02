import { describe, expect, it } from "vitest";
import { toProjectCreateCommandInput } from "./bridge";

describe("toProjectCreateCommandInput", () => {
  it("把平铺初始计划收口到 initialPlan，避免 draft 字段被后端忽略", () => {
    const input = toProjectCreateCommandInput({
      name: "草案项目",
      kind: "general",
      goal: "目标",
      clientRequestId: "req-1",
      goals: [{ title: "目标" }],
      phases: [{ name: "准备", milestones: [{ name: "准备完成" }] }],
      features: [{ title: "范围", phaseIndex: 0 }],
      tasks: [{ title: "任务", phaseIndex: 0 }],
      capabilities: [{ name: "能力", category: "tool", phaseIndex: 0 }],
    });

    expect(input).not.toHaveProperty("phases");
    expect(input).not.toHaveProperty("goals");
    expect(input.initialPlan).toEqual({
      goals: [{ title: "目标" }],
      phases: [{ name: "准备", milestones: [{ name: "准备完成" }] }],
      features: [{ title: "范围", phaseIndex: 0 }],
      tasks: [{ title: "任务", phaseIndex: 0 }],
      capabilities: [{ name: "能力", category: "tool", phaseIndex: 0 }],
    });
    expect(input.name).toBe("草案项目");
    expect(input.clientRequestId).toBe("req-1");
  });

  it("空计划字段也输出完整 initialPlan 包", () => {
    const input = toProjectCreateCommandInput({ name: "空白项目", kind: "general" });
    expect(input.initialPlan).toEqual({
      goals: [],
      phases: [],
      features: [],
      tasks: [],
      capabilities: [],
    });
  });
});
