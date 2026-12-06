/**
 * @vitest-environment jsdom
 */
//! 外部 MCP 工作台（Client 端）：双栏布局、分区切换、Schema 表单校验、统一授权确认、
//! 禁用拦截、Resources/Prompts 未实现标注、调用历史渲染。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  agentMcpStatus: vi.fn(),
  capabilityMcpCalls: vi.fn(),
  capabilityMcpServerCall: vi.fn(),
  capabilityMcpServerDelete: vi.fn(),
  capabilityMcpServerSave: vi.fn(),
  capabilityMcpServerSetAllowHighRisk: vi.fn(),
  capabilityMcpServerSetEnabled: vi.fn(),
  capabilityMcpServerTest: vi.fn(),
  capabilityMcpServersList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);

import McpServersSection from "./McpServersSection";

const tools = [
  {
    name: "echo",
    description: "Echo",
    inputSchema: {
      type: "object",
      properties: { text: { type: "string", description: "Echo text" } },
      required: ["text"],
    },
    highRisk: false,
    riskLevel: "low" as const,
    riskReasons: [],
    annotations: { readOnlyHint: true },
    trusted: false,
  },
  {
    name: "search",
    description: "Find",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string", enum: ["a", "b"] } },
    },
    highRisk: false,
    riskLevel: "unknown" as const,
    riskReasons: [],
    annotations: null,
    trusted: false,
  },
  {
    name: "write_file",
    description: "Write a file",
    inputSchema: { type: "object", properties: {} },
    highRisk: true,
    riskLevel: "high" as const,
    riskReasons: ["annotations.destructiveHint=true", "名称/描述包含 write"],
    annotations: { destructiveHint: true },
    trusted: false,
  },
];

const resources = [
  {
    uri: "file:///fixture/readme.md",
    name: "readme",
    description: "Fixture readme",
    mimeType: "text/markdown",
  },
];

const prompts = [
  {
    name: "summarize",
    description: "Summarize",
    arguments: [{ name: "text", required: true }],
  },
];

const server = {
  id: "srv1",
  name: "Fixture Server",
  transport: "stdio" as const,
  command: "node",
  args: ["--token", "secret-value", "--verbose"],
  env: [{ key: "API_KEY", hasValue: true }],
  enabled: true,
  allowHighRisk: false,
  status: "ok" as const,
  lastError: "",
  serverInfo: { name: "fixture-mcp", version: "1.0.0" },
  tools,
  resources,
  prompts,
  lastConnectedAt: "2026-11-18T00:00:00Z",
  createdAt: "2026-11-18T00:00:00Z",
  updatedAt: "2026-11-18T00:00:00Z",
};

const disabledServer = {
  ...server,
  id: "srv-disabled",
  name: "Disabled Server",
  enabled: false,
  status: "disabled" as const,
};

const historyPage = {
  items: [
    {
      id: "c1",
      serverId: "srv1",
      toolName: "echo",
      success: true,
      durationMs: 12,
      error: "",
      createdAt: "2026-11-30T10:00:00Z",
    },
    {
      id: "c2",
      serverId: "srv1",
      toolName: "write_file",
      success: false,
      durationMs: 340,
      error: "permission denied",
      createdAt: "2026-11-30T10:01:00Z",
    },
  ],
  total: 2,
  offset: 0,
  limit: 20,
  hasMore: false,
};

const okOutcome = {
  status: "ok" as const,
  riskLevel: "low" as const,
  requiresConfirmation: false,
  authorizationId: null,
  confirmationReason: "",
  report: { ok: true, durationMs: 5, isError: false, content: [{ type: "text", text: "ok" }], error: null },
  error: null,
};

function resetMocks() {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityMcpServersList.mockResolvedValue([server]);
  api.capabilityMcpCalls.mockResolvedValue(historyPage);
  api.agentMcpStatus.mockResolvedValue({
    enabled: true,
    running: true,
    port: 43123,
    agent_count: 1,
    active_agent_count: 1,
    last_call: null,
  });
  api.capabilityMcpServerTest.mockResolvedValue({
    ok: true,
    durationMs: 42,
    protocolVersion: "2026-07-28",
    serverInfo: {},
    tools,
    resources,
    prompts,
    error: null,
  });
  api.capabilityMcpServerCall.mockResolvedValue(okOutcome);
  api.capabilityMcpServerSave.mockImplementation(async (input: Record<string, unknown>) => ({
    ...server,
    ...input,
    id: (input.id as string) ?? "srv2",
  }));
  api.capabilityMcpServerSetEnabled.mockResolvedValue(server);
  api.capabilityMcpServerSetAllowHighRisk.mockResolvedValue(server);
}

beforeEach(resetMocks);
afterEach(cleanup);

async function renderSection() {
  render(<McpServersSection />);
  await screen.findAllByText("Fixture Server");
}

describe("McpServersSection 双栏工作台", () => {
  it("切换服务后丢弃旧服务的迟到测试及历史", async () => {
    const other = { ...server, id: "other", name: "第二服务" };
    api.capabilityMcpServersList.mockResolvedValue([server, other]);
    let completeTest!: (v: unknown) => void;
    let completeHistory!: (v: unknown) => void;
    api.capabilityMcpServerTest.mockReturnValue(new Promise(r => { completeTest = r; }));
    api.capabilityMcpCalls.mockImplementation((id: string) => id === "srv1"
      ? new Promise(r => { completeHistory = r; })
      : Promise.resolve({ ...historyPage, items: [] }));
    await renderSection();
    fireEvent.click(screen.getByRole("button", { name: /测试连接/ }));
    fireEvent.click(screen.getByRole("tab", { name: /调用历史/ }));
    fireEvent.click(screen.getByText("第二服务"));
    fireEvent.click(screen.getByRole("tab", { name: /调用历史/ }));
    await waitFor(() => expect(api.capabilityMcpCalls).toHaveBeenCalledWith("other", 0, 20));
    await act(async () => {
      completeHistory(historyPage);
      completeTest({ ok: true, tools: [{ ...tools[0], name: "过时工具" }], durationMs: 12, resources: [], prompts: [] });
    });
    expect(screen.queryByText("permission denied")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
    expect(screen.queryByText("过时工具")).toBeNull();
  });

  it("渲染双栏布局，不再出现中间空列", async () => {
    await renderSection();
    const split = document.querySelector(".cap-split.two");
    expect(split).toBeTruthy();
    const columns = split?.querySelectorAll(":scope > .cap-col") ?? [];
    expect(columns.length).toBe(2);
  });

  it("详情分区可在概览/Tools/Resources/Prompts/历史之间切换", async () => {
    await renderSection();
    const tabs = screen.getAllByRole("tab");
    expect(tabs.length).toBe(5);

    fireEvent.click(screen.getByRole("tab", { name: /Resources/ }));
    expect(await screen.findByText("当前版本不支持读取 Resource")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Prompts/ }));
    expect(await screen.findByText("当前版本不支持获取 Prompt 详情")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));
    expect(await screen.findByText("Echo")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /调试与调用历史/ }));
    expect(await screen.findByText("write_file")).toBeTruthy();
  });

  it("Schema 表单按声明生成字段；必填缺失时阻止提交且不调用后端", async () => {
    await renderSection();
    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));

    // echo 工具声明了必填的 text 字段，表单应渲染对应输入框。
    const textInput = await screen.findByLabelText(/text/);
    expect(textInput).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "调用" }));
    await waitFor(() => {
      expect(screen.getByText(/「text」为必填项/)).toBeTruthy();
    });
    expect(api.capabilityMcpServerCall).not.toHaveBeenCalled();

    // 补齐必填项后才允许提交。
    fireEvent.change(textInput, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "调用" }));
    await waitFor(() => {
      expect(api.capabilityMcpServerCall).toHaveBeenCalledWith(
        "srv1",
        "echo",
        JSON.stringify({ text: "hello" }),
        null,
      );
    });
  });

  it("JSON 模式下非法 JSON 就地报错，不提交无效请求", async () => {
    await renderSection();
    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));
    await screen.findByLabelText(/text/);

    fireEvent.click(screen.getByRole("tab", { name: "JSON 模式" }));
    const editor = screen.getByLabelText("参数 JSON");
    fireEvent.change(editor, { target: { value: "{ not-json" } });
    fireEvent.click(screen.getByRole("button", { name: "调用" }));
    await waitFor(() => {
      expect(screen.getByText(/不是合法 JSON/)).toBeTruthy();
    });
    expect(api.capabilityMcpServerCall).not.toHaveBeenCalled();
  });

  it("confirmation_required：展示确认面板，确认后用 authorizationId 再次调用", async () => {
    api.capabilityMcpServerCall
      .mockResolvedValueOnce({
        status: "confirmation_required" as const,
        riskLevel: "medium" as const,
        requiresConfirmation: true,
        authorizationId: "auth-1",
        confirmationReason: "首次调用中风险工具需要确认",
        report: null,
        error: null,
      })
      .mockResolvedValueOnce(okOutcome);

    await renderSection();
    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));
    const textInput = await screen.findByLabelText(/text/);
    fireEvent.change(textInput, { target: { value: "hello" } });
    fireEvent.click(screen.getByRole("button", { name: "调用" }));

    // 第一次不带令牌；后端要求确认。
    await waitFor(() => {
      expect(api.capabilityMcpServerCall).toHaveBeenCalledWith(
        "srv1",
        "echo",
        JSON.stringify({ text: "hello" }),
        null,
      );
    });

    const confirmPanel = await screen.findByRole("alertdialog");
    expect(within(confirmPanel).getByText(/echo/)).toBeTruthy();
    fireEvent.click(within(confirmPanel).getByRole("button", { name: /确认并执行/ }));

    await waitFor(() => {
      expect(api.capabilityMcpServerCall).toHaveBeenLastCalledWith(
        "srv1",
        "echo",
        JSON.stringify({ text: "hello" }),
        "auth-1",
      );
    });
  });

  it("High 风险工具展示「每次调用都需要后端确认」提示", async () => {
    await renderSection();
    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));

    fireEvent.click(screen.getByText("write_file"));
    await waitFor(() => {
      expect(screen.getByText(/高风险：每次调用都需要后端确认令牌/)).toBeTruthy();
    });
    // allowHighRisk 只是偏好，不构成授权的说明也应展示。
    expect(screen.getByText(/只是偏好设置，不构成执行授权/)).toBeTruthy();
  });

  it("禁用 Server：显式提示后端拒绝，调用按钮不可用且不发起调用", async () => {
    api.capabilityMcpServersList.mockResolvedValue([disabledServer]);
    render(<McpServersSection />);
    await screen.findAllByText("Disabled Server");

    expect(screen.getByText(/已禁用：所有执行入口将被后端拒绝/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Tools/ }));

    const callButtons = screen.getAllByRole("button", { name: "调用" });
    expect(callButtons.length).toBeGreaterThan(0);
    for (const button of callButtons) expect(button.hasAttribute("disabled")).toBe(true);
    expect(api.capabilityMcpServerCall).not.toHaveBeenCalled();
  });

  it("Resources/Prompts 明确标注未实现读取/获取，并提供复制入口", async () => {
    await renderSection();

    fireEvent.click(screen.getByRole("tab", { name: /Resources/ }));
    expect(await screen.findByText("当前版本不支持读取 Resource")).toBeTruthy();
    expect(screen.getByText("file:///fixture/readme.md")).toBeTruthy();
    expect(screen.getByRole("button", { name: /复制 URI/ })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /Prompts/ }));
    expect(await screen.findByText("当前版本不支持获取 Prompt 详情")).toBeTruthy();
    expect(screen.getByText("summarize")).toBeTruthy();
    expect(screen.getByRole("button", { name: /复制名称/ })).toBeTruthy();
  });

  it("调用历史渲染成功/失败与耗时，展开只看元数据", async () => {
    await renderSection();
    fireEvent.click(screen.getByRole("tab", { name: /调试与调用历史/ }));

    expect(await screen.findByText("echo")).toBeTruthy();
    expect(screen.getByText("write_file")).toBeTruthy();
    expect(screen.getByText(/12 ms/)).toBeTruthy();
    expect(screen.getByText(/340 ms/)).toBeTruthy();
    expect(screen.getByText("permission denied")).toBeTruthy();

    fireEvent.click(screen.getByText("write_file").closest(".mcp-history-row")!);
    await waitFor(() => {
      expect(screen.getByText("记录 ID")).toBeTruthy();
    });
  });

  it("敏感启动参数脱敏展示，导出默认剔除", async () => {
    await renderSection();
    expect(screen.queryByText(/secret-value/)).toBeNull();
    expect(screen.getAllByText(/••••••••/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "导出" }));
    const dialog = await screen.findByRole("dialog");
    const pre = within(dialog).getByText((_, element) => element?.tagName === "PRE");
    expect(pre.textContent).not.toContain("secret-value");
    fireEvent.click(within(dialog).getByRole("switch"));
    await waitFor(() => expect(pre.textContent).toContain("secret-value"));
  });

  it("新增 Server 保存真实参数；编辑未改参数时保留原值", async () => {
    await renderSection();
    fireEvent.click(screen.getByRole("button", { name: /添加 Server/ }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新 Server" } });
    fireEvent.change(within(dialog).getByLabelText("启动命令"), { target: { value: "node" } });
    fireEvent.change(within(dialog).getByPlaceholderText("每行一个参数"), {
      target: { value: "server.mjs\n--verbose" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityMcpServerSave).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "新 Server",
          command: "node",
          args: ["server.mjs", "--verbose"],
        }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityMcpServerSave).toHaveBeenLastCalledWith(
        expect.objectContaining({ id: "srv1", args: server.args }),
      ),
    );
  });
});
