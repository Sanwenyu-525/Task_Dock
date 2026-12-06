/**
 * @vitest-environment jsdom
 */
//! 项目上下文工作台（E2 · v118）：默认身份只认 isDefault、选择器不手输 ID、
//! 真实装配预览展示 sources/budget/excluded 原因与截断。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityContextList: vi.fn(),
  capabilityContextGet: vi.fn(),
  capabilityContextSave: vi.fn(),
  capabilityContextDelete: vi.fn(),
  capabilityContextOrphanToGlobal: vi.fn(),
  capabilityContextDuplicate: vi.fn(),
  capabilityContextSetDefault: vi.fn(),
  capabilityContextTaskBindingGet: vi.fn(),
  capabilityContextTaskBindingSet: vi.fn(),
  capabilityPickerOptions: vi.fn(),
  capabilityContextPreview: vi.fn(),
  workspaceProjectList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);

import ContextSection from "./ContextSection";

const configDefault = {
  kbIds: ["kb1"],
  skillIds: ["sk1"],
  mcpTools: [{ serverId: "srv1", toolName: "search" }],
  taskIds: ["t1"],
  rules: "只检索项目内资料",
};

const profileDefault = {
  id: "p-default",
  name: "项目默认 Profile",
  description: "项目内默认装配",
  projectId: "prj-a",
  scopeKind: "project" as const,
  orphanProjectId: null,
  isDefault: true,
  updatedAt: "2026-11-30T00:00:00Z",
  config: { ...configDefault },
};

const profileOther = {
  id: "p-global",
  name: "全局模板",
  description: "跨项目通用",
  projectId: null,
  scopeKind: "global" as const,
  orphanProjectId: null,
  isDefault: false,
  updatedAt: "2026-11-29T00:00:00Z",
  config: { kbIds: [], skillIds: [], mcpTools: [], taskIds: [], rules: "" },
};

const preview = {
  profileId: "p-default",
  profileName: "项目默认 Profile",
  projectId: "prj-a",
  sections: [
    {
      kind: "knowledge",
      title: "知识库",
      chars: 120,
      items: [{ id: "kb1", title: "产品手册", source: "file://docs/manual.md", excerpt: "手册正文…", chars: 80 }],
    },
  ],
  sources: [{ kind: "knowledge", id: "kb1", label: "产品手册", path: "docs/manual.md" }],
  budget: {
    maxChars: 4000,
    usedChars: 3200,
    truncated: true,
    sections: [{ kind: "knowledge", chars: 120 }],
  },
  excluded: [{ kind: "skill", id: "sk1-old", label: "旧 Skill", reason: "已被禁用" }],
};

function resetMocks() {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityContextList.mockResolvedValue([profileDefault, profileOther]);
  api.capabilityContextGet.mockImplementation(async (id: string) =>
    id === "p-global" ? profileOther : profileDefault,
  );
  api.capabilityContextSave.mockImplementation(async (input: { id?: string }) => ({
    ...profileDefault,
    id: input.id ?? "p-new",
  }));
  api.capabilityContextDelete.mockResolvedValue(undefined);
  api.capabilityContextOrphanToGlobal.mockResolvedValue(profileOther);
  api.capabilityContextDuplicate.mockResolvedValue({ ...profileDefault, id: "p-copy", name: "副本" });
  api.capabilityContextSetDefault.mockImplementation(async (id: string) => ({
    ...profileDefault,
    id,
    isDefault: true,
  }));
  api.capabilityContextTaskBindingGet.mockResolvedValue({
    taskId: "t1",
    profileId: "p-default",
    projectId: "prj-a",
  });
  api.capabilityContextTaskBindingSet.mockResolvedValue({
    taskId: "t1",
    profileId: "p-default",
    projectId: "prj-a",
  });
  api.capabilityPickerOptions.mockResolvedValue({
    knowledgeBases: [{ id: "kb1", name: "产品手册", scope: "project" }],
    skills: [{ id: "sk1", name: "审查 Skill", scope: "global", riskLevel: "medium" }],
    mcpTools: [{ serverId: "srv1", serverName: "GitHub", toolName: "search", riskLevel: "medium" }],
    tasks: [{ id: "t1", title: "整理周报", status: "running" }],
  });
  api.capabilityContextPreview.mockResolvedValue(preview);
  api.workspaceProjectList.mockResolvedValue({
    projects: [{ id: "prj-a", name: "项目 A", kind: "general", rootPath: "", status: "active" }],
  });
}

beforeEach(resetMocks);
afterEach(cleanup);

describe("ContextSection v118", () => {
  it("默认徽标只由 isDefault 决定；「设为默认」调用 setDefault 对应 API", async () => {
    render(<ContextSection />);

    const defaultName = await screen.findByText("项目默认 Profile");
    const row = defaultName.closest(".cap-list-item")!;
    expect(row.textContent).toContain("默认");

    const otherRow = (await screen.findByText("全局模板")).closest(".cap-list-item") as HTMLElement;
    const setDefaultButton = within(otherRow).getByRole("button", { name: /设为默认/ });
    await setDefaultButton.click();

    await waitFor(() => {
      expect(api.capabilityContextSetDefault).toHaveBeenCalledWith("p-global");
    });
  });

  it("资源选择器不出现手输 ID 文本框，候选来自 pickerOptions", async () => {
    render(<ContextSection />);
    await screen.findByText("项目默认 Profile");

    // 候选以 chips / 下拉项呈现；不存在任何手输数据库 ID 的文本输入框。
    await screen.findByText("产品手册");
    expect(screen.queryByPlaceholderText(/\bid\b/i)).toBeNull();

    const pickerLabels = ["选择知识库", "选择 Skill", "选择 MCP 工具", "选择任务"];
    for (const label of pickerLabels) {
      expect(screen.getAllByLabelText(label).length).toBeGreaterThan(0);
    }
    expect(api.capabilityPickerOptions).toHaveBeenCalled();
  });

  it("装配预览展示 sources、预算占用、截断提示与被排除资源逐条原因", async () => {
    render(<ContextSection />);
    await screen.findByText("项目默认 Profile");

    const previewButton = await screen.findByRole("button", { name: /刷新预览/ });
    previewButton.click();

    await waitFor(() => {
      expect(api.capabilityContextPreview).toHaveBeenCalledWith(
        expect.objectContaining({ id: "p-default", projectId: "prj-a" }),
      );
    });

    expect(await screen.findAllByText("产品手册")).toHaveLength(2);
    expect(screen.getByText(/已用 3200 \/ 4000 字符/)).toBeTruthy();
    expect(screen.getByText(/预算已截断/)).toBeTruthy();
    expect(screen.getByText(/原因：已被禁用/)).toBeTruthy();
  });
});

describe("上下文选择与迟到响应回归", () => {
  it("没有 Profile 时仍可从任务入口查看后端安全默认上下文", async () => {
    api.capabilityContextList.mockResolvedValue([]);
    api.capabilityContextPreview.mockResolvedValue({ ...preview, profileId: null, profileName: "", projectId: null,
      profileSource: "safe_default" });
    render(<ContextSection />);
    const picker = await screen.findByRole("combobox", { name: "选择任务" });
    await waitFor(() => expect((picker as HTMLInputElement).disabled).toBe(false));
    fireEvent.keyDown(picker, { key: "ArrowDown" }); fireEvent.keyDown(picker, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "查看任务资料" }));
    const dialog = await screen.findByRole("dialog", { name: "任务实际上下文" });
    expect(await within(dialog).findByText("配置来源：安全默认配置")).toBeTruthy();
    expect(api.capabilityContextPreview).toHaveBeenCalledWith({ taskId: "t1", projectId: null, maxChars: 8000 });
    expect(api.capabilityContextGet).not.toHaveBeenCalled();
  });

  it("首次选择未绑定任务后可提交绑定，解绑后仍显示同一任务", async () => {
    api.capabilityContextTaskBindingGet.mockResolvedValue(null);
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    const panel = screen.getByText("任务级 Profile 绑定").closest(".cap-card") as HTMLElement;
    fireEvent.click(within(panel).getByRole("combobox", { name: "任务项目范围" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目 A" }));
    const taskPicker = within(panel).getByRole("combobox", { name: "选择任务" });
    await waitFor(() => expect((taskPicker as HTMLInputElement).disabled).toBe(false));
    fireEvent.keyDown(taskPicker, { key: "ArrowDown" });
    fireEvent.keyDown(taskPicker, { key: "Enter" });
    await waitFor(() => expect(api.capabilityContextTaskBindingGet).toHaveBeenCalledWith("t1"));
    await waitFor(() => expect((within(panel).getByRole("combobox", { name: "绑定 Profile" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(panel).getByRole("combobox", { name: "绑定 Profile" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目默认 Profile" }));
    fireEvent.click(within(panel).getByRole("button", { name: "保存绑定" }));
    await waitFor(() => expect(api.capabilityContextTaskBindingSet).toHaveBeenCalledWith("t1", "p-default", "prj-a"));
    await waitFor(() => expect((within(panel).getByRole("button", { name: "解除绑定" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(panel).getByRole("button", { name: "解除绑定" }));
    await waitFor(() => expect(api.capabilityContextTaskBindingSet).toHaveBeenLastCalledWith("t1", "", "prj-a"));
    expect((taskPicker as HTMLInputElement).value).toBe("整理周报");
  });

  it("切换项目后候选拉取失败不会继续显示上一个项目资源", async () => {
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    await screen.findByText("产品手册");
    api.capabilityPickerOptions.mockRejectedValue(new Error("当前项目候选失败"));
    fireEvent.click(screen.getByText("全局模板").closest(".cap-list-item")!);
    await screen.findByDisplayValue("全局模板");
    await screen.findByText(/当前项目候选失败/);
    expect(screen.queryByText("产品手册")).toBeNull();
    expect(screen.queryByText("审查 Skill")).toBeNull();
  });

  it("重新激活刷新列表和候选时不覆盖脏 Profile", async () => {
    const view = render(<ContextSection active />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "本地 Profile 草稿" } });
    view.rerender(<ContextSection active={false} />);
    api.capabilityContextList.mockClear();
    api.capabilityPickerOptions.mockClear();
    view.rerender(<ContextSection active />);
    await waitFor(() => expect(api.capabilityContextList).toHaveBeenCalled());
    expect(api.capabilityPickerOptions).toHaveBeenCalledWith("prj-a");
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("本地 Profile 草稿");
  });

  it("无脏修改时新建也进入空白草稿", async () => {
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.click(screen.getByRole("button", { name: "新建上下文" }));
    expect((await screen.findByLabelText("名称") as HTMLInputElement).value).toBe("");
  });

  it("有脏修改时确认新建进入空白草稿", async () => {
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "新建上下文" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: /放弃未保存修改/ }));
    expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("");
  });

  it("设为默认同步同 scope 列表和当前详情，保留其他 scope 默认", async () => {
    const peer = { ...profileDefault, id: "p-peer", name: "同项目候选", isDefault: false };
    api.capabilityContextList.mockResolvedValue([profileDefault, peer, { ...profileOther, isDefault: true }]);
    api.capabilityContextSetDefault.mockResolvedValue({ ...peer, isDefault: true });
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.click(within((screen.getByText("同项目候选").closest(".cap-list-item")) as HTMLElement).getByRole("button", { name: /设为默认/ }));
    await waitFor(() => expect(api.capabilityContextSetDefault).toHaveBeenCalled());
    await waitFor(() => expect(within(screen.getAllByText("项目默认 Profile")[0].closest(".cap-list-item") as HTMLElement).queryByText("默认")).toBeNull());
    expect(within(screen.getByText("全局模板").closest(".cap-list-item") as HTMLElement).getByText("默认")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(within(await screen.findByRole("dialog")).queryByText(/该 Profile 是项目的显式默认项/)).toBeNull();
  });

  it("脏草稿预览先保存成功，使用返回 id；失败不发预览", async () => {
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.change(screen.getByLabelText("名称"), { target: { value: "新名" } });
    api.capabilityContextSave.mockRejectedValueOnce(new Error("拒绝保存"));
    fireEvent.click(screen.getByRole("button", { name: "刷新预览" }));
    await screen.findByText(/拒绝保存/);
    expect(api.capabilityContextPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "刷新预览" }));
    await waitFor(() => expect(api.capabilityContextPreview).toHaveBeenCalledWith(expect.objectContaining({ id: "p-default" })));
  });

  it("旧 Profile 的迟到预览不能覆盖新选择", async () => {
    let resolvePreview!: (value: typeof preview) => void;
    api.capabilityContextPreview.mockImplementationOnce(() => new Promise((resolve) => { resolvePreview = resolve; }));
    render(<ContextSection />);
    await screen.findByDisplayValue("项目默认 Profile");
    fireEvent.click(screen.getByRole("button", { name: "刷新预览" }));
    await waitFor(() => expect(api.capabilityContextPreview).toHaveBeenCalled());
    fireEvent.click(screen.getByText("全局模板").closest(".cap-list-item")!);
    await screen.findByDisplayValue("全局模板");
    await act(async () => resolvePreview(preview));
    expect(screen.queryByText(/已用 3200/)).toBeNull();
  });
});
