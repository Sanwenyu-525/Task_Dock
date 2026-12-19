/**
 * @vitest-environment jsdom
 */
//! SplitButton：左侧快捷操作与右侧菜单触发必须互不替代，菜单触发不能
//! 误触主操作；两段共享外轮廓，避免页面再各自拼两个按钮。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SplitButton from "./SplitButton";
import type { DropdownMenuItem } from "./DropdownMenu";

const ITEMS: DropdownMenuItem[] = [
  { key: "folder", label: "选择文件夹" },
  { key: "clipboard", label: "从剪贴板添加" },
];

afterEach(cleanup);

describe("SplitButton", () => {
  it("左段只触发快捷操作，右段只展开菜单", async () => {
    const quick = vi.fn();
    const select = vi.fn();
    render(
      <SplitButton
        label="添加"
        icon={<span aria-hidden="true">＋</span>}
        quickAriaLabel="添加文件到暂存架"
        onQuickAction={quick}
        menuItems={ITEMS.map((item) => item.separator || item.children ? item : ({ ...item, onSelect: () => select(item.key) }))}
        menuAriaLabel="更多添加方式"
        menuLabel="添加到暂存架"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "添加文件到暂存架" }));
    expect(quick).toHaveBeenCalledTimes(1);
    expect(select).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "更多添加方式" }));
    const menu = await screen.findByRole("menu", { name: "添加到暂存架" });
    expect(menu).toBeTruthy();
    expect(quick).toHaveBeenCalledTimes(1);

    fireEvent.click(await screen.findByRole("menuitem", { name: "从剪贴板添加" }));
    await waitFor(() => expect(select).toHaveBeenCalledWith("clipboard"));
  });

  it("快捷按钮禁用时，右侧菜单仍可打开", async () => {
    const quick = vi.fn();
    render(
      <SplitButton
        label="打开文件夹"
        onQuickAction={quick}
        disabled
        menuItems={ITEMS}
        menuAriaLabel="打开方式"
      />,
    );

    const main = screen.getByRole("button", { name: "打开文件夹" });
    expect(main).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "打开方式" }));
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(quick).not.toHaveBeenCalled();
  });

  it("primary 与尺寸类挂在同一外轮廓上", () => {
    render(
      <SplitButton
        label="添加"
        onQuickAction={() => {}}
        menuItems={ITEMS}
        menuAriaLabel="更多添加方式"
        variant="primary"
        size="md"
      />,
    );
    const group = screen.getByRole("group", { name: "添加：快捷操作与更多方式" });
    expect(group.className).toContain("split-btn--primary");
    expect(group.className).toContain("split-btn--md");
    expect(group.querySelector(".split-btn__main")).toBeTruthy();
    expect(group.querySelector(".split-btn__caret")).toBeTruthy();
    expect(group.className).not.toContain("split-btn--island");
  });

  it("外观 C 浮岛渐变：追加 split-btn--island，两段仍各自只触发主操作 / 只展开菜单", async () => {
    const quick = vi.fn();
    render(
      <SplitButton
        label="新建任务"
        appearance="island"
        size="md"
        onQuickAction={quick}
        menuItems={ITEMS}
        menuAriaLabel="更多新建方式"
      />,
    );
    const group = screen.getByRole("group", { name: "新建任务：快捷操作与更多方式" });
    expect(group.className).toContain("split-btn--island");
    expect(group.querySelector(".split-btn__main")?.classList.contains("btn")).toBe(true);
    expect(group.querySelector(".split-btn__caret")?.classList.contains("btn")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
    expect(quick).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "更多新建方式" }));
    expect(await screen.findByRole("menu")).toBeTruthy();
    expect(quick).toHaveBeenCalledTimes(1);
  });
});
