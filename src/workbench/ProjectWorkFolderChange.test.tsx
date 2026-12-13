/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceProject } from "../lib/bridge";
import { WORKSPACE_PROFILES } from "../workspace/workspaceProfiles";
import ProjectWorkspaceHeader from "./ProjectWorkspaceHeader";
import { useProjectWorkFolderChange } from "./ProjectWorkFolderChange";

const api = vi.hoisted(() => ({ workspaceProjectSave: vi.fn(), pickFolder: vi.fn() }));
vi.mock("../lib/bridge", () => ({ workspaceProjectSave: api.workspaceProjectSave }));
vi.mock("../lib/filesWorkspace/folderPicker", () => ({ pickFolder: api.pickFolder }));

function sample(patch: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "project-a", name: "研发项目", kind: "development", status: "active", rootPath: "D:\\Code\\Old",
    rootExists: true, note: "保留概要", devProjectId: null, devProjectName: null, devProjectExists: false,
    revision: 7, itemCount: 0, taskLinkCount: 0, createdAt: "", updatedAt: "", ...patch,
  };
}
const nextPath = "D:\\Code\\New";

function CurrentModule({ project }: { project: WorkspaceProject }) {
  const picker = useProjectWorkFolderChange({
    project, onProjectsChanged: async () => [], reload: async () => {}, onNotice: vi.fn(),
  });
  return <>
    <ProjectWorkspaceHeader project={project} profile={WORKSPACE_PROFILES.development} itemsCount={0} linksCount={0}
      archived={project.status === "archived"} loadError={null} onReload={vi.fn()} onNavigateWorkbench={vi.fn()}
      onEditRootFolder={picker.choose} />
    <section aria-label="原工作项模块" />
    {picker.dialog}
  </>;
}

function choose() {
  fireEvent.click(screen.getByRole("button", { name: "更换项目工作目录" }));
}

function confirmation() { return screen.findByRole("dialog", { name: "更换工作目录？" }); }

beforeEach(() => {
  api.workspaceProjectSave.mockReset().mockResolvedValue(undefined);
  api.pickFolder.mockReset().mockResolvedValue({ status: "ok", path: nextPath });
});
afterEach(cleanup);

describe("研发页头原位更换工作目录", () => {
  it("打开现有选择器，留在本模块；确认新路径时才以原项目 revision 写入", async () => {
    const project = sample();
    render(<CurrentModule project={project} />);
    const originalModule = screen.getByRole("region", { name: "原工作项模块" });
    choose();
    const dialog = await confirmation();
    expect(api.pickFolder).toHaveBeenCalledTimes(1);
    expect(api.pickFolder).toHaveBeenCalledWith({ title: "选择项目工作目录", defaultPath: project.rootPath });
    expect(within(dialog).getByText(nextPath)).toBeTruthy();
    expect(originalModule.isConnected).toBe(true);
    expect(api.workspaceProjectSave).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "保存工作目录" }));
    await waitFor(() => expect(api.workspaceProjectSave).toHaveBeenCalledWith({
      id: project.id, name: project.name, kind: project.kind, note: project.note, devProjectId: null,
      rootPath: nextPath, expectedProjectRevision: project.revision,
    }));
    expect(api.workspaceProjectSave).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("选择器取消或取消二次确认均不写入", async () => {
    api.pickFolder.mockResolvedValueOnce({ status: "cancelled" });
    render(<CurrentModule project={sample()} />);
    await act(async () => choose());
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.workspaceProjectSave).not.toHaveBeenCalled();

    choose();
    fireEvent.click(within(await confirmation()).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.workspaceProjectSave).not.toHaveBeenCalled();
  });

  it("切项目、归档或 revision 改变时不提交上一份选择", async () => {
    let finish!: (value: { status: "ok"; path: string }) => void;
    api.pickFolder.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const old = sample();
    const view = render(<CurrentModule project={old} />);
    choose();
    const other = sample({ id: "project-b" });
    view.rerender(<CurrentModule project={other} />);
    await act(async () => finish({ status: "ok", path: nextPath }));
    expect(screen.queryByRole("dialog")).toBeNull();

    choose();
    const dialog = await confirmation();
    view.rerender(<CurrentModule project={{ ...other, revision: 8 }} />);
    fireEvent.click(within(dialog).getByRole("button", { name: "保存工作目录" }));
    expect(api.workspaceProjectSave).not.toHaveBeenCalled();

    view.rerender(<CurrentModule project={{ ...other, status: "archived" }} />);
    expect(screen.queryByRole("button", { name: "更换项目工作目录" })).toBeNull();
  });
});
