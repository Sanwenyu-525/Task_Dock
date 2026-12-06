/**
 * @vitest-environment jsdom
 */
//! 能力配方工作台（E2 · v118）：prepare 阻断即停、逐步确认带授权令牌调 run、
//! 取消入口、运行历史展示步骤输出与 indeterminate 区分。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  recipeRevision: "revision-1",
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
  recipeRevision: "revision-1",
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
  recipeRevision: "revision-1",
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
  recipeRevision: "revision-1",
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
  api.capabilityRecipeRunGet.mockImplementation(async (id: string) => id === "run-2" ? runningRun : indeterminateRun);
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

it("从配方读出检索来源和笔记去向，运行后列表和详情显示同一结果", async () => {
  resetMocks({ ...confirmPlan, steps: [] });
  const completed = { ...runningRun, status: "succeeded", steps: [
    { index: 0, stepType: "knowledge_search", status: "succeeded", detail: "", durationMs: 3,
      output: { query: "回滚", total: 4, hits: [{ title: "上线检查", snippet: "安装后无法启动时回滚。" }] } },
    { index: 1, stepType: "save_note", status: "succeeded", detail: "", durationMs: 1,
      output: { noteId: "note-1", title: "发布核对" } },
  ] };
  api.capabilityRecipeGet.mockResolvedValue({ ...recipeDetail, steps: [
    { type: "knowledge_search", kbIds: ["kb1"], query: "回滚", limit: 1 }, { type: "save_note", title: "发布核对" },
  ] });
  api.capabilityRecipeRuns.mockResolvedValueOnce({ ...runsPage, total: 0, items: [] })
    .mockResolvedValue({ ...runsPage, items: [completed] });
  api.capabilityRecipeRun.mockResolvedValue(completed);
  api.capabilityRecipeRunGet.mockResolvedValue(completed);
  render(<RecipesSection />);
  const row = (await screen.findByText("周报流程")).closest("button")!;
  fireEvent.click(row);
  expect(await screen.findByText(/从产品手册检索.*回滚/)).toBeTruthy();
  expect(screen.getByText(/前面步骤的输出保存为笔记《发布核对》/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "执行" }));
  expect(await screen.findByText("已保存笔记《发布核对》")).toBeTruthy();
  expect(screen.getByText("“回滚”匹配 4 条，返回 1 条")).toBeTruthy();
  expect(screen.getByText("上线检查")).toBeTruthy();
  expect(within(row).getByText("成功")).toBeTruthy();
  expect(screen.getByRole("button", { name: "打开笔记" })).toBeTruthy();
});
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
      ], "revision-1");
    });
  });

  it("启动返回运行身份后可请求取消，并展示后端取消结果", async () => {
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

    const savedVersion = screen.getByLabelText(`已保存版本：${recipeDetail.updatedAt}`);
    expect(savedVersion.textContent).not.toContain(recipeDetail.updatedAt);
    expect(savedVersion.getAttribute("data-tip")).toBe(`已保存版本：${recipeDetail.updatedAt}`);

    await screen.findByText(/2026\/11\/30 10:00/).then((node) => node.closest("button")!.click());

    await waitFor(() => {
      expect(api.capabilityRecipeRunGet).toHaveBeenCalledWith("run-1");
    });
    expect(await screen.findByText(/部分完成，结果未知/)).toBeTruthy();
    expect(screen.getByText(/可能已产生外部副作用/)).toBeTruthy();
    const checker = screen.getByText("本次运行").closest(".rcp-checker") as HTMLElement;
    expect(within(checker).getByText("1. MCP 工具")).toBeTruthy();
    expect(within(checker).queryByText("1. mcp_tool")).toBeNull();
  });

  it("历史未知步骤类型保留后端原文，已保存版本保持完整并支持键盘查看", async () => {
    const revision = "recipe-revision-0123456789abcdef0123456789abcdef";
    api.capabilityRecipeGet.mockResolvedValue({ ...recipeDetail, updatedAt: revision });
    api.capabilityRecipeRunGet.mockResolvedValue({
      ...indeterminateRun,
      steps: [{ ...indeterminateRun.steps[0], stepType: "future_recipe_step" }],
    });
    render(<RecipesSection />);
    await openRecipe();

    const version = screen.getByLabelText(`已保存版本：${revision}`);
    expect(version.textContent).toBe(`已保存版本：${revision}`);
    expect(version.getAttribute("data-tip")).toBe(`已保存版本：${revision}`);
    expect(version.tabIndex).toBe(0);
    version.focus();
    expect(document.activeElement).toBe(version);

    fireEvent.click((await screen.findByText(/2026\/11\/30 10:00/)).closest("button")!);
    expect(await screen.findByText("1. future_recipe_step")).toBeTruthy();
    expect(screen.getByText(/部分完成，结果未知/)).toBeTruthy();
  });
});

describe("配方草稿与异步身份回归", () => {
  it("其他窗口修改已保存配方时不沿用旧计划运行，重新选择可载入最新版本", async () => {
    render(<RecipesSection />);
    await openRecipe();
    api.capabilityRecipeGet.mockResolvedValue({ ...recipeDetail, recipeRevision: "revision-2", updatedAt: "2026-12-06T00:00:00Z", name: "外部修改" });
    api.capabilityRecipePrepareRun.mockResolvedValue({ ...blockedPlan, recipeRevision: "revision-2" });
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByText(/配方已在其他窗口修改/);
    expect(api.capabilityRecipeRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getAllByText("周报流程")[0].closest("button")!);
    await screen.findByDisplayValue("外部修改");
  });

  it("移动后的保存参数按新顺序提交，前端 editorId 不进入后端契约", async () => {
    api.capabilityRecipeGet.mockResolvedValue({ ...recipeDetail, steps: [
      ...recipeDetail.steps, { ...recipeDetail.steps[0], args: { q: "第二步" } },
    ] });
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.change(screen.getAllByLabelText("参数 JSON 编辑器")[0], { target: { value: '{"q":"第一步修改"}' } });
    fireEvent.click(screen.getAllByRole("button", { name: "下移" })[0]);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.capabilityRecipeSave).toHaveBeenCalledWith(expect.objectContaining({ steps: [
      { ...recipeDetail.steps[0], args: { q: "第二步" } },
      { ...recipeDetail.steps[0], args: { q: "第一步修改" } },
    ] })));
  });

  it("隐藏再显示刷新列表和候选时不覆盖脏配方", async () => {
    const view = render(<RecipesSection active />);
    await openRecipe();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "本地草稿" } });
    view.rerender(<RecipesSection active={false} />);
    api.capabilityRecipeList.mockClear();
    api.capabilityPickerOptions.mockClear();
    view.rerender(<RecipesSection active />);
    await waitFor(() => expect(api.capabilityRecipeList).toHaveBeenCalled());
    expect(api.capabilityPickerOptions).toHaveBeenCalled();
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("本地草稿");
  });

  it("移动和删除步骤时参数草稿及校验错误随步骤身份移动", async () => {
    api.capabilityRecipeGet.mockResolvedValue({ ...recipeDetail, steps: [
      ...recipeDetail.steps,
      { ...recipeDetail.steps[0], args: { q: "第二步" } },
    ] });
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.change(screen.getAllByLabelText("参数 JSON 编辑器")[0], { target: { value: "{bad" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText(/参数 JSON 不合法/);
    fireEvent.click(screen.getAllByRole("button", { name: "下移" })[0]);
    const editors = screen.getAllByLabelText("参数 JSON 编辑器") as HTMLTextAreaElement[];
    expect(editors[0].value).toContain("第二步");
    expect(editors[1].value).toBe("{bad");
    expect(within(editors[1].closest(".rcp-step") as HTMLElement).getByRole("alert")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "删除步骤" })[0]);
    expect((screen.getByLabelText("参数 JSON 编辑器") as HTMLTextAreaElement).value).toBe("{bad");
  });

  it("脏草稿切换新建需确认，取消保留原值", async () => {
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "未保存名称" } });
    fireEvent.click(screen.getByRole("button", { name: "新建配方" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("未保存名称");
  });

  it("未保存编辑禁止 prepare；保存后运行使用保存版本并在再次编辑时废弃确认", async () => {
    resetMocks(confirmPlan);
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "新版本" } });
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await act(async () => {});
    expect(api.capabilityRecipePrepareRun).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.capabilityRecipeSave).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByRole("button", { name: /确认并继续/ });
    fireEvent.change(screen.getByLabelText("参数 JSON 编辑器"), { target: { value: '{"q":"再改参数"}' } });
    expect(screen.queryByRole("button", { name: /确认并继续/ })).toBeNull();
    expect(api.capabilityRecipeRun).not.toHaveBeenCalled();
  });

  it("保存后参数使用规范化结果，重开不会恢复旧参数文本", async () => {
    api.capabilityRecipeSave.mockResolvedValue({ ...recipeDetail, steps: [{ ...recipeDetail.steps[0], args: { q: "保存值" } }] });
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.change(screen.getByLabelText("参数 JSON 编辑器"), { target: { value: '{"q":"输入值"}' } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect((screen.getByLabelText("参数 JSON 编辑器") as HTMLTextAreaElement).value).toContain("保存值"));
  });

  it("隐藏页不轮询，重新激活刷新当前运行，终态停止轮询", async () => {
    resetMocks({ ...confirmPlan, steps: [] });
    const view = render(<RecipesSection active />);
    await openRecipe();
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await screen.findByRole("button", { name: /取消运行/ });
    view.rerender(<RecipesSection active={false} />);
    api.capabilityRecipeRunGet.mockClear();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1100)); });
    expect(api.capabilityRecipeRunGet).not.toHaveBeenCalled();
    api.capabilityRecipeRunGet.mockResolvedValue({ ...runningRun, status: "succeeded", steps: [{ ...runningRun.steps[0], status: "succeeded" }] });
    view.rerender(<RecipesSection active />);
    await waitFor(() => expect(api.capabilityRecipeRunGet).toHaveBeenCalledWith("run-2"));
    await waitFor(() => expect(screen.queryByRole("button", { name: /取消运行/ })).toBeNull());
  });

  it("取消状态下仍在执行的步骤继续观察到后端最终落盘输出", async () => {
    resetMocks({ ...confirmPlan, steps: [] });
    api.capabilityRecipeCancel.mockResolvedValue({ ...runningRun, status: "cancelled" });
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    fireEvent.click(await screen.findByRole("button", { name: "取消运行" }));
    await waitFor(() => expect(api.capabilityRecipeCancel).toHaveBeenCalled());
    api.capabilityRecipeRunGet.mockResolvedValue({ ...runningRun, status: "cancelled", steps: [
      { ...runningRun.steps[0], status: "succeeded", output: { text: "取消前已启动步骤最终输出" } },
    ] });
    expect(await screen.findByText(/取消前已启动步骤最终输出/, {}, { timeout: 3000 })).toBeTruthy();
  });

  it("取消前已发出的迟到 running 回包不能覆盖取消结果", async () => {
    resetMocks({ ...confirmPlan, steps: [] });
    let resolveOld!: (value: typeof runningRun) => void;
    api.capabilityRecipeRunGet.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    api.capabilityRecipeCancel.mockResolvedValue({ ...runningRun, status: "cancelled", steps: [{ ...runningRun.steps[0], status: "cancelled" }] });
    render(<RecipesSection />);
    await openRecipe();
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    const cancel = await screen.findByRole("button", { name: "取消运行" });
    await waitFor(() => expect(api.capabilityRecipeRunGet).toHaveBeenCalled());
    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull());
    await act(async () => resolveOld(runningRun));
    expect(screen.queryByRole("button", { name: "取消运行" })).toBeNull();
  });

  it("离开页面后的迟到 prepare 不恢复旧确认计划", async () => {
    let resolvePrepare!: (value: typeof confirmPlan) => void;
    api.capabilityRecipePrepareRun.mockImplementationOnce(() => new Promise((resolve) => { resolvePrepare = resolve; }));
    const view = render(<RecipesSection active />);
    await openRecipe();
    fireEvent.click(screen.getByRole("button", { name: "执行" }));
    await waitFor(() => expect(api.capabilityRecipePrepareRun).toHaveBeenCalled());
    view.rerender(<RecipesSection active={false} />);
    view.rerender(<RecipesSection active />);
    await act(async () => resolvePrepare(confirmPlan));
    expect(screen.queryByRole("button", { name: /确认并继续/ })).toBeNull();
    expect(api.capabilityRecipeRun).not.toHaveBeenCalled();
  });
});
