/**
 * @vitest-environment jsdom
 */
//! 能力配方工作台（E2 · v118）：prepare 阻断即停、逐步确认带授权令牌调 run、
//! 取消入口、运行历史展示步骤输出与 indeterminate 区分。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityRecipeList: vi.fn(),
  capabilityRecipeGet: vi.fn(),
  capabilityRecipeSave: vi.fn(),
  capabilityRecipeDelete: vi.fn(),
  capabilityRecipeDuplicate: vi.fn(),
  capabilityRecipeExport: vi.fn(),
  capabilityRecipeImport: vi.fn(),
  capabilityRecipePrepareRun: vi.fn(),
  capabilityRecipeRun: vi.fn(),
  capabilityRecipeCancel: vi.fn(),
  capabilityRecipeRuns: vi.fn(),
  capabilityRecipeRunGet: vi.fn(),
  capabilityPickerOptions: vi.fn(),
  workspaceProjectList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);

import type { CapabilityRecipeRunPlan } from "../../lib/bridge";
import RecipesSection from "./RecipesSection";

const summary = {
  id: "r1",
  name: "周报流程",
  description: "检索上周进展并汇总",
  projectId: null,
  enabled: true,
  stepCount: 1,
  lastRunStatus: null,
  lastRunAt: null,
  updatedAt: "2026-11-30T00:00:00Z",
};

const recipeDetail = {
  id: "r1",
  name: "周报流程",
  description: "检索上周进展并汇总",
  projectId: null,
  enabled: true,
  createdAt: "2026-11-29T00:00:00Z",
  updatedAt: "2026-11-30T00:00:00Z",
  steps: [
    { type: "mcp_tool" as const, serverId: "srv1", toolName: "search", args: { q: "周报" }, highRisk: false },
  ],
};

const blockedPlan = {
  recipeId: "r1",
  projectId: null,
  scopeKind: "global" as const,
  blocked: true,
  blockReasons: ["全局模板读取私有资源未选择项目"],
  steps: [
    { index: 0, type: "mcp_tool", label: "调用搜索", requiresConfirmation: false, riskLevel: "medium", warnings: [] },
  ],
};

const confirmPlan = {
  recipeId: "r1",
  projectId: null,
  scopeKind: "global" as const,
  blocked: false,
  blockReasons: [],
  steps: [
    {
      index: 0,
      type: "mcp_tool",
      label: "调用搜索",
      requiresConfirmation: true,
      riskLevel: "high",
      warnings: ["会读取仓库记录"],
      authorizationId: "auth-1",
    },
  ],
};

const runsPage = {
  items: [
    {
      id: "run-1",
      recipeId: "r1",
      recipeName: "周报流程",
      status: "indeterminate",
      startedAt: "2026-11-30 10:00",
      finishedAt: null,
      error: "",
    },
  ],
  total: 1,
  offset: 0,
  limit: 20,
  hasMore: false,
};

const indeterminateRun = {
  id: "run-1",
  recipeId: "r1",
  recipeName: "周报流程",
  status: "indeterminate",
  startedAt: "2026-11-30 10:00",
  finishedAt: null,
  error: "",
  steps: [
    {
      index: 0,
      stepType: "mcp_tool",
      status: "indeterminate",
      detail: "",
      output: { summary: "部分完成，结果未知" },
      durationMs: 12,
    },
  ],
};

const runningRun = {
  id: "run-2",
  recipeId: "r1",
  recipeName: "周报流程",
  status: "running",
  startedAt: "2026-11-30 10:05",
  finishedAt: null,
  error: "",
  steps: [
    { index: 0, stepType: "mcp_tool", status: "running", detail: "", output: null, durationMs: 0 },
  ],
};

function resetMocks(plan: unknown) {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityRecipeList.mockResolvedValue([summary]);
  api.capabilityRecipeGet.mockResolvedValue(recipeDetail);
  api.capabilityRecipeSave.mockResolvedValue(recipeDetail);
  api.capabilityRecipeDelete.mockResolvedValue(undefined);
  api.capabilityRecipeDuplicate.mockResolvedValue({ ...recipeDetail, id: "r-copy" });
  api.capabilityRecipeExport.mockResolvedValue("{}");
  api.capabilityRecipeImport.mockResolvedValue(recipeDetail);
  api.capabilityRecipePrepareRun.mockResolvedValue(plan as CapabilityRecipeRunPlan);
  api.capabilityRecipeRun.mockResolvedValue(runningRun);
  api.capabilityRecipeCancel.mockResolvedValue({ ...runningRun, status: "cancelled" });
  api.capabilityRecipeRuns.mockResolvedValue(runsPage);
  api.capabilityRecipeRunGet.mockResolvedValue(indeterminateRun);
  api.capabilityPickerOptions.mockResolvedValue({
    knowledgeBases: [{ id: "kb1", name: "产品手册", scope: "project" }],
    skills: [],
    mcpTools: [{ serverId: "srv1", serverName: "GitHub", toolName: "search", riskLevel: "medium" }],
    tasks: [],
  });
  api.workspaceProjectList.mockResolvedValue({ projects: [] });
}

async function openRecipe() {
  await screen.findByText("周报流程").then((node) => node.closest("button")!.click());
  await screen.findByText(/1\. MCP 工具/);
}

beforeEach(() => resetMocks(blockedPlan));
afterEach(cleanup);

describe("RecipesSection v118", () => {
  it("prepare 存在阻断时禁止运行，recipeRun 不被调用", async () => {
    render(<RecipesSection />);
    await openRecipe();

    (await screen.findByRole("button", { name: /执行/ })).click();

    await waitFor(() => {
      expect(api.capabilityRecipePrepareRun).toHaveBeenCalledWith("r1", null);
    });
    expect(await screen.findByText(/全局模板读取私有资源未选择项目/)).toBeTruthy();
    expect(api.capabilityRecipeRun).not.toHaveBeenCalled();
  });

  it("逐个确认步骤后，带 authorizationId 调用 recipeRun", async () => {
    resetMocks(confirmPlan);
    render(<RecipesSection />);
    await openRecipe();

    (await screen.findByRole("button", { name: /执行/ })).click();
    await waitFor(() => {
      expect(api.capabilityRecipePrepareRun).toHaveBeenCalledWith("r1", null);
    });

    const confirmButton = await screen.findByRole("button", { name: /确认并继续/ });
    confirmButton.click();

    await waitFor(() => {
      expect(api.capabilityRecipeRun).toHaveBeenCalledWith("r1", null, [
        { index: 0, authorizationId: "auth-1" },
      ]);
    });
  });

  it("运行中可取消，取消后不继续启动后续步骤", async () => {
    resetMocks(confirmPlan);
    render(<RecipesSection />);
    await openRecipe();

    (await screen.findByRole("button", { name: /执行/ })).click();
    const confirmButton = await screen.findByRole("button", { name: /确认并继续/ });
    confirmButton.click();
    await waitFor(() => expect(api.capabilityRecipeRun).toHaveBeenCalled());

    const cancelButton = await screen.findByRole("button", { name: /取消运行/ });
    const runCallCount = api.capabilityRecipeRun.mock.calls.length;
    cancelButton.click();

    await waitFor(() => {
      expect(api.capabilityRecipeCancel).toHaveBeenCalledWith("run-2");
    });
    expect(api.capabilityRecipeRun.mock.calls.length).toBe(runCallCount);
  });

  it("运行历史展示步骤输出；indeterminate 与失败区分显示结果未知提示", async () => {
    render(<RecipesSection />);
    await openRecipe();

    await screen.findByText(/2026\/11\/30 10:00/).then((node) => node.closest("button")!.click());

    await waitFor(() => {
      expect(api.capabilityRecipeRunGet).toHaveBeenCalledWith("run-1");
    });
    expect(await screen.findByText(/部分完成，结果未知/)).toBeTruthy();
    expect(screen.getByText(/可能已产生外部副作用/)).toBeTruthy();
  });
});
