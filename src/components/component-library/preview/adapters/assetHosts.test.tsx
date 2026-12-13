/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import FilePaneMenuAdapter from "./FilePaneMenuAdapter";
import ExpandableSideNavigationAdapter from "./ExpandableSideNavigationAdapter";
import { useFilesWorkspaceStore } from "../../../../store/useFilesWorkspaceStore";

afterEach(cleanup);
describe("真实生产资产宿主", () => {
  it("文件菜单使用生产菜单构造，动作只写预览日志", async () => {
    const before = useFilesWorkspaceStore.getState();
    const log = vi.fn();
    render(<FilePaneMenuAdapter props={{}} log={log} setProp={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "打开 README.md 文件菜单" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "复制（工作区内粘贴）" }));
    expect(log).toHaveBeenCalledWith("预览内存操作：copy");
    expect(useFilesWorkspaceStore.getState()).toBe(before);
  });
  it("预览没有删除回执，撤销入口禁用且不触碰正式工作区", async () => {
    const before = useFilesWorkspaceStore.getState();
    const log = vi.fn();
    render(<FilePaneMenuAdapter props={{ blank: true }} log={log} setProp={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "打开文件窗格空白菜单" }));
    const undo = await screen.findByRole("menuitem", { name: /撤销删除/ });
    expect(undo.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(undo);
    expect(log).not.toHaveBeenCalled();
    expect(useFilesWorkspaceStore.getState()).toBe(before);
  });
  it("真实可展开导航更新自己的选中态", () => {
    const log = vi.fn();
    render(<ExpandableSideNavigationAdapter props={{}} log={log} setProp={vi.fn()} />);
    fireEvent.click(screen.getByRole("treeitem", { name: "文件模块" }));
    fireEvent.click(screen.getByRole("treeitem", { name: "文件列表" }));
    expect(screen.getByRole("treeitem", { name: "文件列表" }).getAttribute("aria-selected")).toBe("true");
    expect(log).toHaveBeenCalledWith("选择模块 list");
  });
});
