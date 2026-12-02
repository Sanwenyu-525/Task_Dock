/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  setScope: vi.fn(),
  grant: vi.fn(),
  revokeProject: vi.fn(),
  revoke: vi.fn(),
  rotateToken: vi.fn(),
  auditList: vi.fn(),
  snippet: vi.fn(),
  hint: vi.fn(),
  capabilities: vi.fn(),
  grantCapability: vi.fn(),
  revokeCapability: vi.fn(),
  workspaceRoots: vi.fn(),
  grantRoot: vi.fn(),
  revokeRoot: vi.fn(),
  diagnostics: vi.fn(),
  projects: vi.fn(),
}));

vi.mock("../../lib/bridge", () => ({
  agentMcpStatus: mocks.status,
  agentMcpList: mocks.list,
  agentMcpCreate: mocks.create,
  agentMcpSetScope: mocks.setScope,
  agentMcpGrantProject: mocks.grant,
  agentMcpRevokeProject: mocks.revokeProject,
  agentMcpRevoke: mocks.revoke,
  agentMcpRotateToken: mocks.rotateToken,
  agentMcpAuditList: mocks.auditList,
  agentMcpConfigSnippet: mocks.snippet,
  agentMcpConfigHint: mocks.hint,
  agentMcpCapabilities: mocks.capabilities,
  agentMcpGrantCapability: mocks.grantCapability,
  agentMcpRevokeCapability: mocks.revokeCapability,
  agentMcpWorkspaceRoots: mocks.workspaceRoots,
  agentMcpGrantWorkspaceRoot: mocks.grantRoot,
  agentMcpRevokeWorkspaceRoot: mocks.revokeRoot,
  agentMcpDiagnostics: mocks.diagnostics,
  workspaceProjectList: mocks.projects,
}));

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    t: (key: string, vars?: Record<string, string | number>) =>
      vars ? `${key}|${JSON.stringify(vars)}` : key,
  }),
}));

import McpAccessSection from "./McpAccessSection";

const STATUS = {
  enabled: false,
  running: true,
  port: 4400,
  agent_count: 1,
  active_agent_count: 1,
  started_at: "now",
  last_call: null,
};
// v91 起授权键是项目根：可授权列表来自 workspaceProjectList（项目工作空间）。
const PROJECT = {
  id: "project-1", name: "Project One", kind: "general", status: "active",
  rootPath: "", rootExists: false, devProjectId: null, devProjectExists: false,
  devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
  createdAt: "now", updatedAt: "now",
};
const AGENT = {
  id: "identity-1", agent_id: "codex", display_name: "Codex", scope: "readonly", created_at: "now",
  updated_at: "now", revoked_at: null, last_seen_at: null, granted_project_ids: [],
};

beforeEach(() => {
  mocks.status.mockReset().mockResolvedValue(STATUS);
  mocks.list.mockReset().mockResolvedValue([AGENT]);
  mocks.create.mockReset().mockResolvedValue({ ...AGENT, id: "new-id", token: "secret-once" });
  mocks.setScope.mockReset().mockImplementation(async (_id, scope) => ({ ...AGENT, scope }));
  mocks.grant.mockReset().mockResolvedValue({ ...AGENT, granted_project_ids: [PROJECT.id] });
  mocks.revokeProject.mockReset().mockResolvedValue(AGENT);
  mocks.revoke.mockReset().mockResolvedValue({ ...AGENT, revoked_at: "now" });
  mocks.rotateToken.mockReset().mockResolvedValue({ ...AGENT, token: "rotated-secret" });
  mocks.auditList.mockReset().mockResolvedValue({ items: [], total: 0, offset: 0, limit: 20 });
  mocks.snippet.mockReset().mockResolvedValue("{\"token\":\"secret-once\"}");
  mocks.hint.mockReset().mockResolvedValue("写入项目根目录的 .mcp.json");
  mocks.capabilities.mockReset().mockResolvedValue([]);
  mocks.grantCapability.mockReset().mockImplementation(async (_id, capability) => [
    { capability, resourceId: "", createdAt: "now" },
  ]);
  mocks.revokeCapability.mockReset().mockResolvedValue([]);
  mocks.workspaceRoots.mockReset().mockResolvedValue([]);
  mocks.grantRoot.mockReset().mockImplementation(async (_id, rootPath) => [
    { id: "root-1", rootPath, createdAt: "now" },
  ]);
  mocks.revokeRoot.mockReset().mockResolvedValue([]);
  mocks.diagnostics.mockReset().mockResolvedValue({
    generatedAt: "now",
    overall: "degraded",
    toolCount: 38,
    originalToolCount: 18,
    steps: [
      { id: "setting_enabled", label: "服务开关", status: "ok", detail: "enabled" },
      { id: "bridge_http", label: "本机通信", status: "failed", detail: "连接被拒绝", hint: "检查端口" },
    ],
  });
  mocks.projects.mockReset().mockResolvedValue({ projects: [PROJECT] });
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
  });
});

afterEach(() => cleanup());

describe("McpAccessSection", () => {
  it("displays actual running status even when the enable setting is false", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("status");
    expect(screen.getByRole("status").textContent).toContain("settings.mcpAccess.status.running");
    expect(screen.getByRole("status").textContent).toContain("settings.mcpAccess.port|{\"port\":4400}");
    expect(mocks.status).toHaveBeenCalled();
  });

  it("creates a one-time token, copies it, and clears it when the create state closes", async () => {
    render(<McpAccessSection />);
    fireEvent.click(await screen.findByRole("button", { name: "settings.mcpAccess.create" }));
    fireEvent.change(screen.getByLabelText("settings.mcpAccess.agentId"), { target: { value: "codex" } });
    fireEvent.change(screen.getByLabelText("settings.mcpAccess.displayName"), { target: { value: "Codex local" } });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.createCredential" }));

    const token = await screen.findByDisplayValue("secret-once");
    expect(mocks.create).toHaveBeenCalledWith("codex", "Codex local");
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.copyToken" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith("secret-once"));
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.generateConfig" }));
    const config = await screen.findByLabelText("settings.mcpAccess.configSnippet");
    expect((config as HTMLTextAreaElement).value).toContain("secret-once");
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.copyConfig" }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalledWith('{"token":"secret-once"}'));
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.closeCreate" }));
    expect(token.isConnected).toBe(false);
    expect(screen.queryByDisplayValue("secret-once")).toBeNull();
    expect(screen.queryByLabelText("settings.mcpAccess.configSnippet")).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it("loads project grants and applies scope changes through the bridge", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.scope.project_rw" }));
    await waitFor(() => expect(mocks.setScope).toHaveBeenCalledWith(AGENT.id, "project_rw"));
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.grantProjectTo|{\"project\":\"Project One\"}" }));
    await waitFor(() => expect(mocks.grant).toHaveBeenCalledWith(AGENT.id, PROJECT.id));
    fireEvent.click(await screen.findByRole("button", { name: "settings.mcpAccess.revokeProject" }));
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.confirmAction" }));
    await waitFor(() => expect(mocks.revokeProject).toHaveBeenCalledWith(AGENT.id, PROJECT.id));
  });

  it("revokes an identity through the bridge", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.revoke" }));
    expect(mocks.revoke).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.confirmAction" }));
    await waitFor(() => expect(mocks.revoke).toHaveBeenCalledWith(AGENT.id));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Codex" })).toBeNull());
  });

  it("内联确认：取消不执行撤销，确认步骤不被绕过；常驻按钮组走可换行容器", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });

    // 作用域切换（分段控件）与授权项目/操作按钮都走可换行容器（窄宽度下不挤成一行溢出）。
    expect(document.querySelectorAll(".mcp-access .settings-segmented").length).toBeGreaterThanOrEqual(1);
    expect(document.querySelectorAll(".mcp-access .settings-actions-row").length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.revoke" }));
    const dialog = await screen.findByRole("alertdialog");
    const confirmBtn = screen.getByRole("button", { name: "settings.mcpAccess.confirmAction" });
    const cancelBtn = screen.getByRole("button", { name: "common.cancel" });
    expect(confirmBtn).toBeTruthy();
    expect(cancelBtn).toBeTruthy();
    // 确认前不调用撤销：确认步骤不能被布局改动弱化或绕过。
    expect(mocks.revoke).not.toHaveBeenCalled();

    fireEvent.click(cancelBtn);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(mocks.revoke).not.toHaveBeenCalled();
    expect(dialog.isConnected).toBe(false);
  });

  it("confirms token rotation and keeps the returned secret only in the open create state", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.rotateToken" }));
    expect(mocks.rotateToken).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.confirmAction" }));
    expect(await screen.findByDisplayValue("rotated-secret")).toBeTruthy();
    expect(mocks.rotateToken).toHaveBeenCalledWith(AGENT.id);
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.closeCreate" }));
    expect(screen.queryByDisplayValue("rotated-secret")).toBeNull();
  });

  it("loads audit metadata in pages without requesting record details", async () => {
    mocks.auditList
      .mockResolvedValueOnce({
        items: [{ agentId: "codex", displayName: "Codex", action: "read_project", entityType: "project", entityId: "p1", createdAt: "2026-11-06T10:00:00Z", success: true, authorized: true, errorCategory: null }],
        total: 21, offset: 0, limit: 20,
      })
      .mockResolvedValueOnce({ items: [], total: 21, offset: 20, limit: 20 });
    render(<McpAccessSection />);
    expect(await screen.findByText(/read_project/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.audit.next" }));
    await waitFor(() => expect(mocks.auditList).toHaveBeenLastCalledWith(20, 20));
  });

  it("shows bridge errors and still offers refresh", async () => {
    mocks.status.mockRejectedValueOnce(new Error("status failure"));
    render(<McpAccessSection />);
    expect((await screen.findByRole("alert")).textContent).toContain("status failure");
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.refresh" }));
    await waitFor(() => expect(mocks.status).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("status").textContent).toContain("settings.mcpAccess.status.running");
  });

  it("runs real diagnostics and shows every step with its own status", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.diagnostics.run" }));
    await waitFor(() => expect(mocks.diagnostics).toHaveBeenCalledWith(AGENT.id));
    expect(
      (await screen.findByText(/settings.mcpAccess.diagnostics.overall.degraded/)).textContent,
    ).toContain("settings.mcpAccess.diagnostics.toolCount");
    expect(screen.getByText("服务开关")).toBeTruthy();
    expect(screen.getByText(/连接被拒绝/)).toBeTruthy();
    expect(screen.getByText("检查端口")).toBeTruthy();
  });

  it("grants and revokes resource capabilities without touching project scope", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.agents.manage" }));
    await waitFor(() => expect(mocks.capabilities).toHaveBeenCalledWith(AGENT.id));

    const tasksRead = await screen.findByLabelText("settings.mcpAccess.capabilities.tasksRead");
    fireEvent.click(tasksRead);
    await waitFor(() => expect(mocks.grantCapability).toHaveBeenCalledWith(AGENT.id, "tasks.read", ""));
    await waitFor(() => expect((tasksRead as HTMLInputElement).checked).toBe(true));

    fireEvent.click(tasksRead);
    await waitFor(() => expect(mocks.revokeCapability).toHaveBeenCalledWith(AGENT.id, "tasks.read", ""));
    expect(mocks.setScope).not.toHaveBeenCalled();
  });

  it("能力加载失败时展示错误而不是全部未勾选的空授权", async () => {
    mocks.capabilities.mockRejectedValueOnce(new Error("db unavailable"));
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.agents.manage" }));
    await waitFor(() => expect(mocks.capabilities).toHaveBeenCalledWith(AGENT.id));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("db unavailable");
    // 不能把失败渲染成「全部未勾选」或「无授权」的空态。
    expect(screen.queryByText("settings.mcpAccess.capabilities.empty")).toBeNull();
    expect(screen.queryByLabelText("settings.mcpAccess.capabilities.tasksRead")).toBeNull();
  });

  it("adds and removes workspace roots with explicit confirmation of the path", async () => {
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Codex" });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.agents.manage" }));
    await waitFor(() => expect(mocks.workspaceRoots).toHaveBeenCalledWith(AGENT.id));

    fireEvent.change(screen.getByPlaceholderText("settings.mcpAccess.workspace.placeholder"), {
      target: { value: "D:\\Projects\\task_dock" },
    });
    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.workspace.add" }));
    await waitFor(() =>
      expect(mocks.grantRoot).toHaveBeenCalledWith(AGENT.id, "D:\\Projects\\task_dock"),
    );
    expect(await screen.findByText("D:\\Projects\\task_dock")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "settings.mcpAccess.workspace.remove" }));
    await waitFor(() => expect(mocks.revokeRoot).toHaveBeenCalledWith(AGENT.id, "root-1"));
  });

  it("后端返回 null 列表时按空集合渲染，不白屏", async () => {
    // 回归：IPC 在服务未启动等分支可能返回 null，`setAgents(null)` 会让渲染期
    // 的 `.filter` 抛错并触发整个设置页错误边界（实测白屏）。
    mocks.list.mockResolvedValueOnce(null as never);
    mocks.projects.mockResolvedValueOnce(null as never);
    render(<McpAccessSection />);
    expect(await screen.findByText("settings.mcpAccess.noIdentities")).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("settings.mcpAccess.status.running");
  });

  it("已授权项目按根 ID 匹配名称显示，未知的根回退显示 ID，且不再出现在可授权列表", async () => {
    // v91：grantedProjectIds 恒为项目根 ID；名称必须用项目根列表匹配。
    mocks.list.mockResolvedValueOnce([
      { ...AGENT, granted_project_ids: [PROJECT.id, "root-unknown"] },
    ]);
    render(<McpAccessSection />);
    expect(await screen.findByText("Project One")).toBeTruthy();
    expect(screen.getByText("root-unknown")).toBeTruthy();
    // 已授权的根不再出现在可授权按钮里（grantable = 根列表 - 已授权根）
    expect(screen.queryByRole("button", { name: /grantProjectTo/ })).toBeNull();
  });

  it("filters identities by name or agent id and reports empty results", async () => {
    mocks.list.mockResolvedValueOnce([
      AGENT,
      { ...AGENT, id: "identity-2", agent_id: "cursor", display_name: "Cursor desktop" },
    ]);
    render(<McpAccessSection />);
    await screen.findByRole("heading", { name: "Cursor desktop" });
    fireEvent.change(screen.getByLabelText("settings.mcpAccess.agents.search"), {
      target: { value: "codex" },
    });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Cursor desktop" })).toBeNull(),
    );
    expect(screen.getByRole("heading", { name: "Codex" })).toBeTruthy();

    fireEvent.change(screen.getByLabelText("settings.mcpAccess.agents.search"), {
      target: { value: "missing" },
    });
    expect(await screen.findByText("settings.mcpAccess.noIdentities")).toBeTruthy();
  });
});
