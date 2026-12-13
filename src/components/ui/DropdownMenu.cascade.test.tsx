/** @vitest-environment jsdom */
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DropdownMenu, { type DropdownMenuItem } from "./DropdownMenu";
import { Dialog } from "./Dialog";
import { overlayStack } from "../../lib/overlayStack";

afterEach(() => { cleanup(); vi.useRealTimers(); });

function Menu({ items, restoreFocusTo }: { items: readonly DropdownMenuItem[]; restoreFocusTo?: HTMLElement | null }) {
  return <DropdownMenu items={items} menuLabel="文件操作" restoreFocusTo={restoreFocusTo}
    trigger={(props) => <button ref={props.ref} onClick={props.onClick} onKeyDown={props.onKeyDown}>操作</button>} />;
}

const tree = (select = vi.fn()): DropdownMenuItem[] => [
  { key: "view", label: "查看", children: [
    { key: "disabled", label: "不可用", disabled: true },
    { key: "sep", separator: true },
    { key: "list", label: "列表", onSelect: select },
    { key: "hidden", label: "显示隐藏文件", checkbox: true, checked: true },
    { key: "density", label: "密度", children: [{ key: "compact", label: "紧凑" }] },
  ] },
  { key: "sort", label: "排序", children: [{ key: "name", label: "名称", radio: true, checked: true }] },
  { key: "refresh", label: "刷新" },
  { key: "empty", label: "空菜单", children: [] },
];

async function open() {
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "操作" }));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "查看" })));
  return user;
}

describe("DropdownMenu 级联", () => {
  it("父项只展开；portal 子项 pointerdown、滚动和点击属于同一棵树，叶子只执行一次", async () => {
    const select = vi.fn();
    render(<Menu items={tree(select)} />);
    const user = await open();
    const parent = screen.getByRole("menuitem", { name: "查看" });
    await user.click(parent);
    expect(select).not.toHaveBeenCalled();
    const submenu = screen.getByRole("menu", { name: "查看" });
    expect(parent.getAttribute("aria-controls")).toBe(submenu.id);
    expect(parent.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menu", { name: "文件操作" }).contains(submenu)).toBe(false);
    fireEvent.scroll(submenu.querySelector(".ui-menu")!);
    expect(screen.getAllByRole("menu")).toHaveLength(2);
    const leaf = within(submenu).getByRole("menuitem", { name: "列表" });
    fireEvent.pointerDown(leaf);
    expect(screen.getAllByRole("menu")).toHaveLength(2);
    await user.click(leaf);
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("复选语义独立于 radio；空菜单不展开、不执行", async () => {
    render(<Menu items={tree()} />);
    const user = await open();
    const empty = screen.getByRole("menuitem", { name: "空菜单" });
    expect(empty.getAttribute("aria-disabled")).toBe("true");
    expect(empty.hasAttribute("aria-haspopup")).toBe(false);
    await user.click(empty);
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "显示隐藏文件" }).getAttribute("aria-checked")).toBe("true");
    await user.click(screen.getByRole("menuitem", { name: "排序" }));
    expect(screen.queryByRole("menu", { name: "查看" })).toBeNull();
    expect(screen.getByRole("menuitemradio", { name: "名称" }).getAttribute("aria-checked")).toBe("true");
  });

  it("方向键进入首个可用子项，左键与 Escape 每次只退一层并恢复父项", async () => {
    render(<Menu items={tree()} />);
    const user = await open();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "列表" })));
    await user.keyboard("{End}{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "紧凑" })));
    expect(overlayStack().filter((entry) => entry.kind === "menu")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(screen.getAllByRole("menu")).toHaveLength(2);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "密度" })));
    await user.keyboard("{ArrowLeft}");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "查看" })));
    await user.keyboard("{ArrowRight}{Escape}");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "操作" }));
  });

  it("菜单键盘不冒泡给文件区，组合态 Enter 不激活", async () => {
    const fileKey = vi.fn();
    const select = vi.fn();
    render(<div onKeyDown={fileKey}><Menu items={tree(select)} /></div>);
    const user = await open();
    fileKey.mockClear();
    fireEvent.keyDown(document.activeElement!, { key: "Delete" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter", isComposing: true });
    expect(screen.queryByRole("menu", { name: "查看" })).toBeNull();
    expect(fileKey).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
    await user.keyboard("{ArrowLeft}");
    expect(fileKey).not.toHaveBeenCalled();
  });

  it("延迟悬停展开、离开取消、悬停不夺焦点，进入子层取消同级替换", async () => {
    vi.useFakeTimers();
    render(<Menu items={tree()} />);
    const trigger = screen.getByRole("button", { name: "操作" });
    trigger.focus();
    fireEvent.click(trigger);
    act(() => vi.advanceTimersByTime(20));
    const parent = screen.getByRole("menuitem", { name: "查看" });
    fireEvent.mouseEnter(parent);
    act(() => vi.advanceTimersByTime(199));
    expect(screen.queryByRole("menu", { name: "查看" })).toBeNull();
    fireEvent.mouseLeave(parent);
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole("menu", { name: "查看" })).toBeNull();
    fireEvent.mouseEnter(parent);
    act(() => vi.advanceTimersByTime(200));
    expect(document.activeElement).toBe(parent);
    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "排序" }));
    fireEvent.mouseEnter(screen.getByRole("menu", { name: "查看" }).querySelector(".ui-menu")!);
    act(() => vi.advanceTimersByTime(300));
    expect(screen.getByRole("menu", { name: "查看" })).toBeTruthy();
    expect(screen.queryByRole("menu", { name: "排序" })).toBeNull();
  });

  it("外部输入、失焦和卸载不会把焦点抢回来源；挂起的悬停计时器被清理", async () => {
    const view = render(<><Menu items={tree()} /><input aria-label="外部输入" /></>);
    const user = await open();
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    await user.click(screen.getByRole("textbox", { name: "外部输入" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
    await user.click(screen.getByRole("button", { name: "操作" }));
    fireEvent.blur(window);
    expect(screen.queryByRole("menu")).toBeNull();
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole("button", { name: "操作" }));
    fireEvent.mouseEnter(screen.getByRole("menuitem", { name: "查看" }));
    view.unmount();
    act(() => vi.runOnlyPendingTimers());
    expect(overlayStack().filter((entry) => entry.kind === "menu")).toHaveLength(0);
  });

  it("根 Escape 回到显式真实来源，Tab 按来源的正常顺序离开整树", async () => {
    const source = document.createElement("button");
    source.textContent = "真实来源";
    document.body.append(source);
    const view = render(<><Menu items={tree()} restoreFocusTo={source} /><input aria-label="之后" /></>);
    const user = await open();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(source);
    await user.click(screen.getByRole("button", { name: "操作" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "查看" })));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "列表" })));
    await user.tab();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    view.unmount();
    source.remove();
  });

  it("叶子打开对话框后输入焦点保留；对话框内菜单 portal 与 Escape 仍按层关闭", async () => {
    function Harness() {
      const [dialog, setDialog] = useState(false);
      return <><Menu items={[{ key: "create", label: "新建", onSelect: () => setDialog(true) }]} />
        <Dialog open={dialog} onClose={() => setDialog(false)} title="命名"><input autoFocus aria-label="名称" /><Menu items={tree()} /></Dialog></>;
    }
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "操作" }));
    await user.click(screen.getByRole("menuitem", { name: "新建" }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "名称" })));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "操作" }));
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    const mask = screen.getByRole("dialog").closest(".ui-dialog-mask");
    for (const menu of screen.getAllByRole("menu")) expect(menu.closest(".ui-popover-host")?.parentElement).toBe(mask);
    await user.keyboard("{Escape}");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("父项滚出父菜单可见区域时收起子层", async () => {
    render(<Menu items={tree()} />);
    const user = await open();
    const parent = screen.getByRole("menuitem", { name: "查看" });
    await user.click(parent);
    vi.spyOn(parent, "getBoundingClientRect").mockReturnValue({ top: -30, bottom: -5, height: 25 } as DOMRect);
    const list = screen.getByRole("menu", { name: "文件操作" }).querySelector<HTMLElement>(".ui-menu")!;
    vi.spyOn(list, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 100, height: 100 } as DOMRect);
    fireEvent.scroll(list);
    expect(screen.queryByRole("menu", { name: "查看" })).toBeNull();
    expect(screen.getByRole("menu", { name: "文件操作" })).toBeTruthy();
  });
});
