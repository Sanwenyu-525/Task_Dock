/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import FilePaneMenuAdapter from "./FilePaneMenuAdapter";
import ExpandableSideNavigationAdapter from "./ExpandableSideNavigationAdapter";
import { useFilesWorkspaceStore } from "../../../../store/useFilesWorkspaceStore";

afterEach(cleanup);
describe("真实生产资产宿主", () => {
  it.each([
    [false, "打开 README.md 文件菜单", "复制示例文件", "copy"],
    [true, "打开文件窗格空白菜单", "新建示例文件夹", "new-folder"],
  ] as const)("文件菜单宿主注入演示项，blank=%s 的选择只写预览状态", async (blank, trigger, action, expected) => {
    const before = useFilesWorkspaceStore.getState();
    const log = vi.fn();
    render(<FilePaneMenuAdapter props={{ blank }} log={log} setProp={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: trigger }));
    fireEvent.click(await screen.findByRole("menuitem", { name: action }));
    expect(log).toHaveBeenCalledWith(`预览内存操作：${expected}`);
    expect(screen.getByRole("status").textContent).toBe(`已演示选择：${expected}`);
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
