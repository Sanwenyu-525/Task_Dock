/**
 * @vitest-environment jsdom
 */
//! 项目上下文子页：保存、复制、装配、字符上限与来源。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityContextAssemble: vi.fn(),
  capabilityContextDelete: vi.fn(),
  capabilityContextDuplicate: vi.fn(),
  capabilityContextGet: vi.fn(),
  capabilityContextList: vi.fn(),
  capabilityContextOrphanToGlobal: vi.fn(),
  capabilityContextSave: vi.fn(),
  capabilityKbList: vi.fn(),
  capabilityMcpServersList: vi.fn(),
  capabilitySkillList: vi.fn(),
  workspaceProjectList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);

import ContextSection from "./ContextSection";

const kb = {
  id: "kb1",
  name: "资料库",
  description: "",
  kind: "personal" as const,
  ownership: "global" as const,
  projectId: null,
  workspaceId: null,
  favorite: false,
  docCount: 1,
  indexedCount: 1,
  failedCount: 0,
  createdAt: "",
  updatedAt: "",
};

const skill = {
  id: "s1",
  name: "章节检查",
  description: "检查一致性",
  sourceKind: "discovered" as const,
  sourcePath: "C:\\skills\\check",
  scope: "global" as const,
  projectId: null,
  workspaceId: null,
  agentId: null,
  enabled: true,
  riskLevel: "low" as const,
  riskNotes: [],
  version: "1.0",
  formatOk: true,
  missing: false,
  nameConflict: false,
  updatedAt: "",
};

const profile = {
  id: "ctx1",
  name: "写作上下文",
  description: "说明",
  projectId: null,
  config: {
    kbIds: ["kb1"],
    skillIds: ["s1"],
    mcpTools: [{ serverId: "srv1", toolName: "echo" }],
    taskIds: ["t1"],
    rules: "保持人物一致",
  },
  createdAt: "",
  updatedAt: "",
};

const server = {
  id: "srv1",
  name: "Fixture",
  transport: "stdio" as const,
  command: "node",
  args: [],
  env: [],
  enabled: true,
  allowHighRisk: false,
  status: "ok" as const,
  lastError: "",
  serverInfo: {},
  tools: [
    {
      name: "echo",
      description: "Echo",
      inputSchema: { type: "object", properties: {} },
      highRisk: false,
      riskLevel: "low" as const,
      riskReasons: [],
      annotations: { readOnlyHint: true },
      trusted: false,
    },
  ],
  resources: [],
  prompts: [],
  lastConnectedAt: null,
  createdAt: "",
  updatedAt: "",
};

const bundle = {
  sections: [
    {
      kind: "knowledge",
      title: "相关知识",
      items: [
        {
          id: "d1",
          title: "设定",
          source: "知识库：资料库",
          excerpt: "Alpha 设定",
          chars: 8,
        },
      ],
      chars: 8,
    },
  ],
  totalChars: 8,
  truncated: true,
  sources: [{ kind: "knowledge", id: "d1", label: "设定", path: null }],
};

function resetMocks() {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityContextList.mockResolvedValue([profile]);
  api.capabilityContextGet.mockResolvedValue(profile);
  api.capabilityContextSave.mockImplementation(async (input: Record<string, unknown>) => ({
    ...profile,
    ...input,
  }));
  api.capabilityContextDuplicate.mockResolvedValue({ ...profile, id: "ctx2", name: "写作上下文（副本）" });
  api.capabilityContextDelete.mockResolvedValue(true);
  api.capabilityContextAssemble.mockResolvedValue(bundle);
  api.capabilityKbList.mockResolvedValue([kb]);
  api.capabilitySkillList.mockResolvedValue([skill]);
  api.capabilityMcpServersList.mockResolvedValue([server]);
  api.workspaceProjectList.mockResolvedValue({ projects: [] });
}

beforeEach(resetMocks);
afterEach(cleanup);

describe("ContextSection", () => {
  it("保存上下文时提交绑定的库/Skill/工具与任务", async () => {
    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    fireEvent.click(await screen.findByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityContextSave).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "ctx1",
          config: expect.objectContaining({
            kbIds: ["kb1"],
            skillIds: ["s1"],
            taskIds: ["t1"],
          }),
        }),
      ),
    );
  });

  it("装配时传递 maxChars 并展示截断与来源", async () => {
    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    fireEvent.change(await screen.findByPlaceholderText(/检索关键词/), {
      target: { value: "Alpha" },
    });
    const budget = screen.getByLabelText("字符上限");
    fireEvent.change(budget, { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: "装配" }));
    await waitFor(() =>
      expect(api.capabilityContextAssemble).toHaveBeenCalledWith(
        expect.objectContaining({ id: "ctx1", query: "Alpha", maxChars: 800 }),
      ),
    );
    expect(await screen.findByText("共 8 字符")).toBeTruthy();
    expect(screen.getByText("已按上限截断")).toBeTruthy();
    expect(screen.getByText("Alpha 设定")).toBeTruthy();
    expect(document.querySelector(".cap-sources")?.textContent).toContain("knowledge · 设定");
  });

  it("复制与删除走真实命令", async () => {
    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    fireEvent.click(await screen.findByRole("button", { name: "复制" }));
    await waitFor(() => expect(api.capabilityContextDuplicate).toHaveBeenCalledWith("ctx1"));

    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    const confirm = await screen.findByRole("dialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.capabilityContextDelete).toHaveBeenCalledWith("ctx1"));
  });

  it("按项目作用域展示可绑定知识库并显示归属，装配传递 projectId", async () => {
    const globalKb = { ...kb, id: "g1", name: "全局库", ownership: "global" as const };
    const kbA = {
      ...kb,
      id: "ka",
      name: "A 库",
      kind: "project" as const,
      ownership: "project" as const,
      projectId: "p1",
    };
    const kbB = {
      ...kb,
      id: "kbb",
      name: "B 库",
      kind: "project" as const,
      ownership: "project" as const,
      projectId: "p2",
    };
    const emptyProfile = {
      ...profile,
      projectId: null,
      config: { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" },
    };
    api.capabilityKbList.mockResolvedValue([globalKb, kbA, kbB]);
    api.capabilityContextList.mockResolvedValue([emptyProfile]);
    api.capabilityContextGet.mockResolvedValue(emptyProfile);
    api.workspaceProjectList.mockResolvedValue({
      projects: [
        { id: "p1", name: "项目A", kind: "general", rootPath: "", status: "active" },
        { id: "p2", name: "项目B", kind: "general", rootPath: "", status: "active" },
      ],
    });

    render(<ContextSection />);
    await screen.findByText(/全局库（全局/);
    // 全局 Context 不展示项目私有知识库作为可选项。
    expect(screen.queryByText(/A 库/)).toBeNull();
    expect(screen.queryByText(/B 库/)).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目A" }));
    expect(await screen.findByText(/A 库（项目 · 项目A · 1）/)).toBeTruthy();
    expect(screen.queryByText(/B 库/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "装配" }));
    await waitFor(() =>
      expect(api.capabilityContextAssemble).toHaveBeenCalledWith(
        expect.objectContaining({ projectId: "p1" }),
      ),
    );
  });

  it("草稿修改后装配提交当前草稿配置，而不是已保存配置", async () => {
    api.workspaceProjectList.mockResolvedValue({
      projects: [{ id: "p1", name: "项目A", kind: "general", rootPath: "", status: "active" }],
    });
    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));

    // 草稿里改规则 + 改项目归属，然后立即装配。
    fireEvent.change(await screen.findByLabelText("规则与角色说明"), {
      target: { value: "新的角色规则" },
    });
    fireEvent.click(screen.getByRole("combobox", { name: "项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目A" }));
    fireEvent.click(screen.getByRole("button", { name: "装配" }));

    await waitFor(() =>
      expect(api.capabilityContextAssemble).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "ctx1",
          projectId: "p1",
          config: expect.objectContaining({ rules: "新的角色规则" }),
        }),
      ),
    );
    // 装配参数必须带草稿配置：不能只传 id 让后端读旧配置。
    const payload = api.capabilityContextAssemble.mock.calls.at(-1)?.[0] as {
      config?: { rules?: string };
    };
    expect(payload.config?.rules).toBe("新的角色规则");
  });

  it("原项目已删除的 Profile 提示重新绑定，而不是当成全局上下文", async () => {
    const orphan = {
      ...profile,
      projectId: null,
      scopeKind: "orphaned" as const,
      orphanProjectId: "p1",
    };
    api.capabilityContextList.mockResolvedValue([orphan]);
    api.capabilityContextGet.mockResolvedValue(orphan);
    api.workspaceProjectList.mockResolvedValue({
      projects: [{ id: "p1", name: "项目A", kind: "general", rootPath: "", status: "active" }],
    });

    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    expect(await screen.findByText(/原项目已删除（p1）/)).toBeTruthy();

    // 重新选择项目后提示消失，装配按新项目传递。
    fireEvent.click(screen.getByRole("combobox", { name: "项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目A" }));
    await waitFor(() => expect(screen.queryByText(/原项目已删除/)).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "装配" }));
    await waitFor(() =>
      expect(api.capabilityContextAssemble).toHaveBeenCalledWith(
        expect.objectContaining({ id: "ctx1", projectId: "p1" }),
      ),
    );
  });

  it("孤儿上下文只能通过显式操作转为全局", async () => {
    const orphan = {
      ...profile,
      projectId: null,
      scopeKind: "orphaned" as const,
      orphanProjectId: "p1",
    };
    const converted = {
      ...orphan,
      scopeKind: "global" as const,
      orphanProjectId: null,
    };
    api.capabilityContextList.mockResolvedValue([orphan]);
    api.capabilityContextGet.mockResolvedValue(orphan);
    api.capabilityContextOrphanToGlobal.mockResolvedValue(converted);
    api.workspaceProjectList.mockResolvedValue({ projects: [] });

    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    expect(await screen.findByText(/原项目已删除（p1）/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "转为全局" }));
    await waitFor(() => expect(api.capabilityContextOrphanToGlobal).toHaveBeenCalledWith("ctx1"));
    await waitFor(() => expect(screen.queryByText(/原项目已删除/)).toBeNull());
    expect(await screen.findByText("上下文已转为全局")).toBeTruthy();
  });

  it("未保存的新草稿可以直接装配", async () => {
    render(<ContextSection />);
    await waitFor(() => expect(api.capabilityContextGet).toHaveBeenCalledWith("ctx1"));
    fireEvent.click(screen.getByRole("button", { name: "新建上下文" }));
    fireEvent.click(await screen.findByRole("button", { name: "装配" }));
    await waitFor(() => expect(api.capabilityContextAssemble).toHaveBeenCalled());
    const payload = api.capabilityContextAssemble.mock.calls.at(-1)?.[0] as {
      id?: string;
      projectId?: string | null;
      config?: Record<string, unknown>;
    };
    expect(payload.id).toBeUndefined();
    expect(payload.projectId).toBeNull();
    expect(payload.config).toBeTruthy();
  });
});
