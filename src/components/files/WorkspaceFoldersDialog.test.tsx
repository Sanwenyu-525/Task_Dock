/**
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, params?: Record<string, string>) =>
      params ? `${key}:${Object.values(params).join(",")}` : key,
  }),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fileWorkspaceFoldersList: vi.fn(),
    fileWorkspaceFolderAdd: vi.fn(),
    fileWorkspaceFolderRemove: vi.fn(),
    fsStat: vi.fn(),
  };
});

import {
  fileWorkspaceFolderAdd,
  fileWorkspaceFolderRemove,
  fileWorkspaceFoldersList,
  fsStat,
} from "../../lib/bridge";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import type { WorkspaceFolder } from "../../lib/filesWorkspace/contracts";
import WorkspaceFoldersDialog from "./WorkspaceFoldersDialog";

const list = vi.mocked(fileWorkspaceFoldersList);
const add = vi.mocked(fileWorkspaceFolderAdd);
const remove = vi.mocked(fileWorkspaceFolderRemove);
const stat = vi.mocked(fsStat);

const folder: WorkspaceFolder = {
  id: "f1",
  path: "D:\\assets",
  label: "素材库",
  role: "assets",
  sortOrder: 0,
  createdAt: "2026-11-27T00:00:00Z",
};

beforeEach(() => {
  useFilesWorkspaceStore.setState({
    workspaceFolders: [folder],
    workspaceFoldersLoading: false,
    workspaceFoldersError: null,
  });
  list.mockResolvedValue([folder]);
  add.mockResolvedValue(folder);
  remove.mockResolvedValue(undefined);
  stat.mockImplementation(async (paths) =>
    paths.map((path) => ({
      path,
      exists: true,
      kind: "dir" as const,
      size: null,
      createdMs: null,
      modifiedMs: null,
      accessedMs: null,
      attributes: [],
      readonly: false,
      hidden: false,
      childCount: null,
      childTruncated: false,
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("WorkspaceFoldersDialog", () => {
  it("打开时加载注册表，展示路径与角色", async () => {
    render(
      <WorkspaceFoldersDialog
        open
        currentPath="D:\\assets"
        onClose={vi.fn()}
        onOpenPath={vi.fn()}
        onNotice={vi.fn()}
      />,
    );

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(screen.getByText("素材库")).toBeTruthy();
    expect(screen.getByText("D:\\assets")).toBeTruthy();
    expect(screen.getByText("fw.folders.role.assets")).toBeTruthy();
  });

  it("登记当前目录后刷新列表并提示名称", async () => {
    useFilesWorkspaceStore.setState({ workspaceFolders: [] });
    list.mockResolvedValue([]);
    const onNotice = vi.fn();
    render(
      <WorkspaceFoldersDialog
        open
        currentPath={"D:\\assets"}
        onClose={vi.fn()}
        onOpenPath={vi.fn()}
        onNotice={onNotice}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.addCurrent" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith("D:\\assets", undefined, "custom"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.folders.added:素材库", "success"),
    );
  });

  it("移除只删注册元数据；确认框取消时不调用删除", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false);
    render(
      <WorkspaceFoldersDialog
        open
        currentPath=""
        onClose={vi.fn()}
        onOpenPath={vi.fn()}
        onNotice={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /fw.folders.remove/ }));
    expect(confirm).toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();

    confirm.mockReturnValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: /fw.folders.remove/ }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("f1"));
  });
});
