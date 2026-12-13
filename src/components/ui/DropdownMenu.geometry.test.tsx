/** @vitest-environment jsdom */
//! Floating UI 实测适配测试；模拟尺寸不是原生 WebView2 碰撞验收。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import DropdownMenu from "./DropdownMenu";

const originalWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
const originalHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  if (originalWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", originalWidth);
  if (originalHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", originalHeight);
});

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { x: left, y: top, left, top, width, height, right: left + width, bottom: top + height, toJSON: () => ({}) } as DOMRect;
}

function geometry(viewportWidth: number, parentLeft: number, parentTop: number) {
  const width = 200;
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this === document.documentElement || this === document.body) return rect(0, 0, 0, 0);
    if (this.classList.contains("ui-popover-host")) return rect(parentLeft, parentTop, width, 160);
    if (this.classList.contains("ui-menu")) return rect(parentLeft + 5, parentTop, width - 10, 160);
    // 父项右侧额外留出滚动条宽度，左右方向的补偿值不同。
    return rect(parentLeft + 5, parentTop, width - 18, 32);
  });
  Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => width });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get(this: HTMLElement) {
    return this.classList.contains("ui-popover-host") ? 160 : 32;
  } });
  vi.spyOn(document.documentElement, "clientWidth", "get").mockReturnValue(viewportWidth);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(600);
}

function Harness({ select = () => {} }: { select?: () => void }) {
  return <DropdownMenu menuLabel="操作菜单" items={[
    { key: "view", label: "查看", children: [{ key: "list", label: "列表", onSelect: select }] },
  ]} trigger={(props) => <button ref={props.ref} onClick={props.onClick} onKeyDown={props.onKeyDown}>打开</button>} />;
}

describe("级联菜单边缘与窄窗口", () => {
  it.each([
    { side: "right", parentLeft: 160 },
    { side: "left", parentLeft: 580 },
  ])("底边的子菜单向 $side 展开，与父菜单外框相隔 6px", async ({ side, parentLeft }) => {
    geometry(800, parentLeft, 540);
    render(<Harness />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开" }));
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    const submenu = screen.getByRole("menu", { name: "查看" });
    await waitFor(() => expect(submenu.getAttribute("data-placement")).toBe(`${side}-start`));
    const host = submenu.closest<HTMLElement>(".ui-popover-host")!;
    const translate = host.style.transform.match(/translate\(([-\d.]+)px, ([-\d.]+)px\)/)!;
    const left = Number(translate[1]);
    const top = Number(translate[2]);
    const gap = side === "left" ? parentLeft - (left + 200) : left - (parentLeft + 200);
    expect(gap).toBe(6);
    expect(left).toBeGreaterThanOrEqual(8);
    expect(left + 200).toBeLessThanOrEqual(792);
    expect(top + 160).toBeLessThanOrEqual(592);
    expect(top).toBeGreaterThanOrEqual(8);
  });

  it("两侧真实空间不足时复用当前浮层显示子页，可返回并执行同一叶子一次", async () => {
    geometry(300, 8, 100);
    const select = vi.fn();
    render(<Harness select={select} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开" }));
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    const back = await screen.findByRole("menuitem", { name: "返回 查看" });
    expect(document.querySelectorAll(".ui-popover-host")).toHaveLength(1);
    await user.click(back);
    expect(screen.getByRole("menuitem", { name: "查看" })).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "查看" })));
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "列表" })));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "查看" })));
    await user.click(screen.getByRole("menuitem", { name: "查看" }));
    await screen.findByRole("menuitem", { name: "返回 查看" });
    await user.click(screen.getByRole("menuitem", { name: "列表" }));
    expect(select).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
