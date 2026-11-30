/**
 * @vitest-environment jsdom
 */
//! 常用目录注册表：真实入口（pickFolder / update / remove）与状态边界。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    // 保留 key + 参数，便于断言真实调用的是哪条文案（含参数是否传对）。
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
    fileWorkspaceFolderUpdate: vi.fn(),
    fileWorkspaceFolderRemove: vi.fn(),
    fsStat: vi.fn(),
  };
});

vi.mock("../../lib/filesWorkspace/folderPicker", () => ({
  pickFolder: vi.fn(),
}));

import {
  fileWorkspaceFolderAdd,
  fileWorkspaceFolderRemove,
  fileWorkspaceFolderUpdate,
  fileWorkspaceFoldersList,
  fsStat,
} from "../../lib/bridge";
import { pickFolder } from "../../lib/filesWorkspace/folderPicker";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import type { WorkspaceFolder } from "../../lib/filesWorkspace/contracts";
import WorkspaceFoldersDialog from "./WorkspaceFoldersDialog";

const list = vi.mocked(fileWorkspaceFoldersList);
const add = vi.mocked(fileWorkspaceFolderAdd);
const update = vi.mocked(fileWorkspaceFolderUpdate);
const remove = vi.mocked(fileWorkspaceFolderRemove);
const stat = vi.mocked(fsStat);
const pick = vi.mocked(pickFolder);

const folder: WorkspaceFolder = {
  id: "f1",
  path: "D:\\assets",
  label: "素材库",
  role: "assets",
  sortOrder: 0,
  createdAt: "2026-11-27T00:00:00Z",
};

function renderDialog(onNotice = vi.fn()) {
  render(
    <WorkspaceFoldersDialog
      open
      currentPath={"D:\\assets"}
      onClose={vi.fn()}
      onOpenPath={vi.fn()}
      onNotice={onNotice}
    />,
  );
  return onNotice;
}

beforeEach(() => {
  useFilesWorkspaceStore.setState({
    workspaceFolders: [folder],
    workspaceFoldersLoading: false,
    workspaceFoldersError: null,
  });
  list.mockResolvedValue([folder]);
  add.mockResolvedValue(folder);
  update.mockResolvedValue(folder);
  remove.mockResolvedValue(undefined);
  pick.mockResolvedValue({ status: "cancelled" });
  vi.spyOn(window, "confirm").mockReturnValue(false);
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
    renderDialog();

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    expect(screen.getByText("素材库")).toBeTruthy();
    expect(screen.getByText("D:\\assets")).toBeTruthy();
    expect(screen.getByText("fw.folders.role.assets")).toBeTruthy();
  });

  it("加载中显示加载态，加载完成后展示真实目录", async () => {
    let resolveList: (value: WorkspaceFolder[]) => void = () => undefined;
    list.mockReturnValue(new Promise<WorkspaceFolder[]>((resolve) => (resolveList = resolve)));
    useFilesWorkspaceStore.setState({ workspaceFolders: [], workspaceFoldersLoading: true });

    renderDialog();
    expect(await screen.findByText("common.loading")).toBeTruthy();

    resolveList([folder]);
    expect(await screen.findByText("素材库")).toBeTruthy();
  });

  it("加载、失败、真实空态互斥：失败不叠加空态，空态只在成功且确为空时出现", async () => {
    useFilesWorkspaceStore.setState({ workspaceFolders: [], workspaceFoldersLoading: false });
    list.mockRejectedValueOnce(new Error("disk offline"));

    renderDialog();
    expect(await screen.findByText("fw.folders.loadFailed:disk offline")).toBeTruthy();
    expect(screen.queryByText("fw.folders.empty")).toBeNull();
    expect(screen.getByRole("button", { name: "common.retry" })).toBeTruthy();

    cleanup();
    list.mockResolvedValueOnce([]);
    renderDialog();
    expect(await screen.findByText("fw.folders.empty")).toBeTruthy();
    expect(screen.queryByText(/loadFailed/)).toBeNull();
  });

  it("网络盘/目录探测失败给出「无法检查」真实反馈，不冒充可用", async () => {
    stat.mockRejectedValue(new Error("network drive offline"));
    renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(await screen.findByText("fw.folders.state.unknown")).toBeTruthy();
    expect(screen.queryByText("fw.folders.state.ok")).toBeNull();
  });

  it("路径字段用准确标签，登记按钮不再写「当前目录」", async () => {
    renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());
    expect(screen.getByText("fw.folders.pathLabel")).toBeTruthy();
    expect(screen.getByRole("button", { name: "fw.folders.register" })).toBeTruthy();
    expect(screen.queryByText("fw.folders.addCurrent")).toBeNull();
  });

  it("浏览目录走 pickFolder；用户取消不改变输入、不提示错误", async () => {
    pick.mockResolvedValue({ status: "cancelled" });
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    const input = screen.getAllByRole("textbox")[0] as HTMLInputElement;
    fireEvent.change(input, { target: { value: "D:\\typed" } });
    fireEvent.click(screen.getByRole("button", { name: "fw.folders.browse" }));

    await waitFor(() => expect(pick).toHaveBeenCalledTimes(1));
    expect(pick.mock.calls[0][0]).toMatchObject({ defaultPath: "D:\\typed" });
    expect(input.value).toBe("D:\\typed");
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("浏览到无效目录时明确提示原因，不把路径写进输入", async () => {
    pick.mockResolvedValue({
      status: "invalid",
      reason: "unreadable",
      path: "D:\\secret",
      message: "拒绝访问",
    });
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.browse" }));
    await waitFor(() => expect(pick).toHaveBeenCalledTimes(1));
    expect(onNotice).toHaveBeenCalledWith("fw.folders.pickInvalid:拒绝访问", "warning");
    expect((screen.getAllByRole("textbox")[0] as HTMLInputElement).value).toBe("D:\\assets");
  });

  it("登记当前目录后刷新列表并提示名称", async () => {
    useFilesWorkspaceStore.setState({ workspaceFolders: [] });
    list.mockResolvedValue([]);
    const onNotice = renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.register" }));
    await waitFor(() => expect(add).toHaveBeenCalledWith("D:\\assets", undefined, "custom"));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.folders.added:素材库", "success"),
    );
  });

  it("编辑名称与角色走既有 update 命令，成功后关闭编辑态并提示", async () => {
    update.mockResolvedValue({ ...folder, label: "素材中心", role: "documents" });
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.edit: 素材库" }));
    const nameInput = screen.getByLabelText("fw.folders.editLabel") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "素材中心" } });

    // 角色选择走真实 Select（combobox → listbox → option），不是直接改 store。
    fireEvent.click(screen.getByRole("combobox", { name: "fw.folders.editRole" }));
    fireEvent.click(await screen.findByRole("option", { name: "fw.folders.role.documents" }));

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.save" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("f1", { label: "素材中心", role: "documents" }),
    );
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.folders.updated:素材中心", "success"),
    );
    expect(screen.queryByLabelText("fw.folders.editLabel")).toBeNull();
    expect(useFilesWorkspaceStore.getState().workspaceFolders[0].label).toBe("素材中心");
  });

  it("更新失败必须提示真实错误并保留编辑态", async () => {
    update.mockRejectedValue(new Error("db locked"));
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "fw.folders.edit: 素材库" }));
    fireEvent.click(screen.getByRole("button", { name: "fw.folders.save" }));

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(onNotice).toHaveBeenCalledWith("fw.folders.updateFailed: db locked", "error");
    expect(screen.getByLabelText("fw.folders.editLabel")).toBeTruthy();
  });

  it("移除使用统一 ConfirmDialog：说明不删磁盘目录，取消不调用删除", async () => {
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /fw.folders.remove/ }));
    const dialog = await screen.findByRole("dialog", { name: "fw.folders.remove" });
    expect(within(dialog).getByText("fw.folders.removeConfirm:素材库")).toBeTruthy();

    // 没有调用 window.confirm（组件已不再依赖原生确认框）。
    expect(window.confirm).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "common.cancel" }));
    expect(remove).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("确认移除只删注册元数据；失败提示「移除失败」而不是「加载失败」", async () => {
    const onNotice = renderDialog();
    await waitFor(() => expect(list).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: /fw.folders.remove/ }));
    const dialog = await screen.findByRole("dialog", { name: "fw.folders.remove" });
    fireEvent.click(within(dialog).getByRole("button", { name: "fw.folders.remove" }));

    await waitFor(() => expect(remove).toHaveBeenCalledWith("f1"));
    await waitFor(() => expect(onNotice).toHaveBeenCalledWith("fw.folders.removed:素材库", "info"));

    // 失败路径：复用同一确认框，错误文案必须是 removeFailed。
    act(() => {
      useFilesWorkspaceStore.setState({ workspaceFolders: [folder], workspaceFoldersError: null });
    });
    remove.mockRejectedValueOnce(new Error("db busy"));
    fireEvent.click(screen.getByRole("button", { name: /fw.folders.remove/ }));
    const retryDialog = await screen.findByRole("dialog", { name: "fw.folders.remove" });
    fireEvent.click(within(retryDialog).getByRole("button", { name: "fw.folders.remove" }));

    await waitFor(() => expect(remove).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("fw.folders.removeFailed: db busy", "error"),
    );
    expect(onNotice).not.toHaveBeenCalledWith(expect.stringContaining("loadFailed"), expect.anything());
  });
});
