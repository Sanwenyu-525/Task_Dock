// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AgentOperation, ProjectHubProjectSummary, WorkspaceProject } from "../lib/bridge";
import { AppError } from "../lib/errors";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import ProjectSettingsPanel from "./ProjectSettingsPanel";

const { readRoot, writeRoot, writeBasic } = vi.hoisted(() => ({
  readRoot: vi.fn(), writeRoot: vi.fn(), writeBasic: vi.fn(),
}));
vi.mock("../lib/bridge", () => ({
  projectHubGetProject: readRoot, planningUpdateProjectRoot: writeRoot, workspaceProjectSave: writeBasic,
}));
vi.mock("../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
vi.mock("../workspace/ProjectWorkspaceExtras", () => ({ ProjectResourcesCard: () => null }));

const project: WorkspaceProject = {
  id: "p", name: "隔离小说", kind: "novel", status: "active", rootPath: "", rootExists: false,
  devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0,
  taskLinkCount: 0, revision: 7, createdAt: "", updatedAt: "",
};

function root(revision: number, description: string): ProjectHubProjectSummary {
  return {
    id: project.id, name: project.name, kind: project.kind, status: project.status, goal: "第一卷",
    revision, description, targetDate: null, activePlanId: null, createdAt: "", updatedAt: "",
    phaseCount: 0, taskCount: 0, completedTaskCount: 0, capabilityCount: 0, capabilityGapCount: 0,
    deliverableCount: 0,
  };
}

function publishProjectWrite(id: string, projectId = project.id) {
  act(() => useAgentOperationsStore.setState({ recent: [
    { id, projectId, status: "committed", resourceKind: "project" } as AgentOperation,
  ] }));
}

function mountSettings(description: string) {
  readRoot.mockResolvedValue({ project: root(7, description) });
  const refreshProjects = vi.fn().mockResolvedValue([]);
  const onNotice = vi.fn();
  render(<ProjectSettingsPanel project={project} archived={false} profile={WORKSPACE_PROFILES.novel}
    devProjects={[]} onNotice={onNotice} onProjectsChanged={refreshProjects} onSelectProject={vi.fn()}
    onRefreshDevProjects={vi.fn()} onReloadContext={vi.fn()} isCurrentProject={() => true} openFolder={vi.fn()} />);
  return { refreshProjects, onNotice };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  useAgentOperationsStore.setState({ recent: [] });
});

it("只读设置跟随本项目的 CLI 更新，编辑中的草稿仍按起始版本提交", async () => {
  const { refreshProjects } = mountSettings("原始描述");
  await screen.findByText("原始描述");

  vi.useFakeTimers();
  readRoot.mockResolvedValue({ project: root(8, "CLI 更新后的描述") });
  publishProjectWrite("foreign", "other");
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(readRoot).toHaveBeenCalledTimes(1);
  publishProjectWrite("first");
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(screen.getByText("CLI 更新后的描述")).toBeTruthy();
  expect(refreshProjects).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByRole("button", { name: "编辑目标资料" }));
  const draft = screen.getByLabelText<HTMLTextAreaElement>("项目描述");
  fireEvent.change(draft, { target: { value: "桌面未提交的描述" } });
  readRoot.mockResolvedValue({ project: root(9, "另一条 CLI 更新") });
  writeRoot.mockRejectedValueOnce(new Error("版本冲突"));
  publishProjectWrite("second");
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(readRoot).toHaveBeenCalledTimes(2);
  expect(draft.value).toBe("桌面未提交的描述");

  await act(async () => fireEvent.click(screen.getByRole("button", { name: "保存目标资料" })));
  expect(writeRoot).toHaveBeenCalledWith("p", expect.objectContaining({ expected_project_revision: 8 }));
  expect(screen.getByText(/当前填写内容已保留/)).toBeTruthy();
  expect(draft.value).toBe("桌面未提交的描述");
});

it("基础设置使用打开时的版本，遇到 CLI 改名冲突时保留本地备注", async () => {
  const { refreshProjects, onNotice } = mountSettings("版本 7 描述");
  await screen.findByText("版本 7 描述");
  fireEvent.click(screen.getByRole("button", { name: /^编辑$/ }));
  const note = screen.getByLabelText<HTMLTextAreaElement>("项目备注");
  fireEvent.change(note, { target: { value: "待合并的备注" } });
  publishProjectWrite("rename-while-editing");
  writeBasic.mockRejectedValueOnce(new AppError("版本冲突", { code: "CONFLICT", category: "conflict" }));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^保存$/ })));

  expect(writeBasic).toHaveBeenCalledWith(expect.objectContaining({
    id: "p", name: "隔离小说", note: "待合并的备注", expectedProjectRevision: 7,
  }));
  expect(note.value).toBe("待合并的备注");
  expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("当前填写内容已保留"));
  expect(refreshProjects).toHaveBeenCalledTimes(1);
});
