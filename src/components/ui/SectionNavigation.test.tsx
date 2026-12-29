/**
 * @vitest-environment jsdom
 */
//! SectionNavigation：<nav> + aria-current、方向键只移焦点不激活、disabled 跳过、动态列表。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SectionNavItem } from "./SectionNavigation";

import SectionNavigation from "./SectionNavigation";

afterEach(cleanup);

const ITEMS: SectionNavItem[] = [
  { id: "overview", label: "概览" },
  { id: "items", label: "开发事项" },
  { id: "risks", label: "仓库与风险", disabled: true },
  { id: "settings", label: "设置" },
];

function renderNav(overrides?: {
  activeId?: string;
  onSelect?: (id: string) => void;
  items?: SectionNavItem[];
  orientation?: "horizontal" | "vertical";
  activeRole?: "page" | "group";
  id?: string;
}) {
  const onSelect = overrides?.onSelect ?? vi.fn();
  const view = render(
    <SectionNavigation
      id={overrides?.id}
      items={overrides?.items ?? ITEMS}
      activeId={overrides?.activeId ?? "overview"}
      activeRole={overrides?.activeRole}
      onSelect={onSelect}
      aria-label="工作空间模块"
      orientation={overrides?.orientation}
    />,
  );
  return { onSelect, ...view };
}

describe("SectionNavigation", () => {
  it("在启用的溢出轨道横滚，边缘和原生手势保持默认", () => {
    const onSelect = vi.fn();
    const { rerender } = render(<SectionNavigation items={ITEMS} activeId="overview" onSelect={onSelect}
      aria-label="模块导航" wheelScroll />);
    const nav = screen.getByRole("navigation");
    Object.defineProperties(nav, {
      clientWidth: { value: 100, configurable: true },
      scrollWidth: { value: 200, configurable: true },
    });
    const wheel = (init: WheelEventInit) => fireEvent.wheel(nav, { cancelable: true, ...init });
    expect(wheel({ deltaY: 40 })).toBe(false);
    expect(nav.scrollLeft).toBe(40);
    expect(wheel({ deltaY: 120 })).toBe(false);
    expect(nav.scrollLeft).toBe(100);
    expect(wheel({ deltaY: 40 })).toBe(true);
    expect(wheel({ deltaY: -40, ctrlKey: true })).toBe(true);
    expect(wheel({ deltaY: -40, shiftKey: true })).toBe(true);
    expect(wheel({ deltaX: -40 })).toBe(true);
    expect(nav.scrollLeft).toBe(100);
    expect(wheel({ deltaY: -2, deltaMode: 1 })).toBe(false);
    expect(nav.scrollLeft).toBe(68);
    expect(wheel({ deltaY: 10, cancelable: false })).toBe(true);
    expect(nav.scrollLeft).toBe(78);
    Object.defineProperty(nav, "scrollWidth", { value: 100 });
    expect(wheel({ deltaY: 5 })).toBe(true);
    expect(onSelect).not.toHaveBeenCalled();
    rerender(<SectionNavigation items={ITEMS} activeId="overview" onSelect={onSelect}
      aria-label="模块导航" />);
    Object.defineProperty(nav, "scrollWidth", { value: 200 });
    expect(wheel({ deltaY: -30 })).toBe(true);
    expect(nav.scrollLeft).toBe(78);
  });

  it("渲染 nav 与全部导航项，选中项带 aria-current=page", () => {
    renderNav();
    const nav = screen.getByRole("navigation", { name: "工作空间模块" });
    expect(nav.className).toContain("section-nav");
    const items = screen.getAllByRole("button");
    expect(items).toHaveLength(4);
    expect(items[0].getAttribute("aria-current")).toBe("page");
    expect(items[1].getAttribute("aria-current")).toBeNull();
    expect(items[0].getAttribute("data-nav-item")).toBe("true");
  });

  it("点击回调 onSelect", () => {
    const { onSelect } = renderNav();
    fireEvent.click(screen.getByRole("button", { name: "设置" }));
    expect(onSelect).toHaveBeenCalledWith("settings");
  });

  it("方向键只移动焦点，不触发 onSelect（激活交给 Enter/Space 原生行为）", () => {
    const { onSelect } = renderNav();
    screen.getByRole("button", { name: "概览" }).focus();
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "开发事项" }));
    // 再右移：仓库与风险 disabled，越过它落到「设置」
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "设置" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Home / End 移动焦点且不激活", () => {
    const { onSelect } = renderNav();
    screen.getByRole("button", { name: "设置" }).focus();
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "Home" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "概览" }));
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "设置" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("无焦点时方向键落入边界项", () => {
    renderNav();
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "设置" }));
    fireEvent.keyDown(screen.getByRole("navigation"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "概览" }));
  });

  it("动态列表变化后仍可用（新增项参与导航）", () => {
    const extended = [...ITEMS, { id: "tasks", label: "任务关联" }];
    renderNav({ items: extended });
    const items = screen.getAllByRole("button");
    expect(items).toHaveLength(5);
    fireEvent.click(items[4]);
    expect(items[4].textContent).toContain("任务关联");
  });

  it("未选中项不携带 roving tabindex（Tab 逐项停靠）", () => {
    renderNav();
    const buttons = screen.getAllByRole("button");
    for (const button of buttons) {
      expect(button.getAttribute("tabindex")).toBeNull();
    }
  });

  it("activeRole=group：分组只表达包含，不声明 aria-current；expanded 透传", () => {
    renderNav({
      activeRole: "group",
      activeId: "writing",
      items: [
        { id: "overview", label: "概览" },
        { id: "writing", label: "写作工作台", expanded: true },
        { id: "review", label: "修订与审校", expanded: false },
      ],
    });
    const writing = screen.getByRole("button", { name: "写作工作台" });
    expect(writing.getAttribute("aria-current")).toBeNull();
    expect(writing.getAttribute("data-active-group")).toBe("true");
    expect(writing.className).toContain("is-group-active");
    expect(writing.className).not.toContain("is-active");
    expect(writing.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "修订与审校" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
    expect(screen.getByRole("button", { name: "概览" }).getAttribute("aria-expanded")).toBeNull();
  });
});

describe("SectionNavigation（vertical）", () => {
  it("纵向轨道带 data-orientation，默认仍是 horizontal", () => {
    renderNav();
    expect(screen.getByRole("navigation").getAttribute("data-orientation")).toBe("horizontal");
    expect(screen.getByRole("navigation").classList.contains("ui-horizontal-tabs")).toBe(true);
    expect(screen.getByRole("navigation").querySelector(".ui-tab-pill")?.getAttribute("data-variant")).toBe("underline");
    cleanup();
    renderNav({ orientation: "vertical" });
    expect(screen.getByRole("navigation").getAttribute("data-orientation")).toBe("vertical");
    expect(screen.getByRole("navigation").classList.contains("ui-horizontal-tabs")).toBe(false);
    expect(screen.getByRole("navigation").querySelector(".ui-tab-pill")).toBeNull();
    // 语义不变：仍是 nav landmark + aria-current=page。
    expect(screen.getAllByRole("button")[0].getAttribute("aria-current")).toBe("page");
  });

  it("↑/↓ 只移动焦点，跳过长文本 disabled 项且不激活", () => {
    const { onSelect } = renderNav({ orientation: "vertical" });
    const nav = screen.getByRole("navigation");
    screen.getByRole("button", { name: "概览" }).focus();
    fireEvent.keyDown(nav, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "开发事项" }));
    // 再下移：仓库与风险 disabled，越过它落到「设置」
    fireEvent.keyDown(nav, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "设置" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("纵向 Home / End 移到首末项", () => {
    const { onSelect } = renderNav({ orientation: "vertical" });
    const nav = screen.getByRole("navigation");
    screen.getByRole("button", { name: "开发事项" }).focus();
    fireEvent.keyDown(nav, { key: "End" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "设置" }));
    fireEvent.keyDown(nav, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "概览" }));
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("纵向 ←/→ 不劫持焦点（留给宿主页面）", () => {
    const { onSelect } = renderNav({ orientation: "vertical" });
    const nav = screen.getByRole("navigation");
    const first = screen.getByRole("button", { name: "概览" });
    first.focus();
    fireEvent.keyDown(nav, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(nav, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(first);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Enter / Space 不自行切换，激活仍走原生 click", () => {
    const { onSelect } = renderNav({ orientation: "vertical" });
    const nav = screen.getByRole("navigation");
    const second = screen.getByRole("button", { name: "开发事项" });
    second.focus();
    fireEvent.keyDown(nav, { key: "Enter" });
    fireEvent.keyDown(nav, { key: " " });
    expect(onSelect).not.toHaveBeenCalled();
    // 原生 button 的激活语义：click 才触发 onSelect。
    fireEvent.click(second);
    expect(onSelect).toHaveBeenCalledWith("items");
  });

  it("纵向仍可复用 sm 尺寸（小说二级子导航）", () => {
    renderNav({
      orientation: "vertical",
      items: [
        { id: "characters", label: "人物" },
        { id: "worldview", label: "世界观" },
      ],
      activeId: "worldview",
    });
    const nav = screen.getByRole("navigation");
    expect(nav.getAttribute("data-orientation")).toBe("vertical");
    expect(screen.getByRole("button", { name: "世界观" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });
});

it("纵向入口重建不抢用户滚动；真正选中项、位置、轨道方向变化才重新定位", () => {
  const reveal = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (this: Element) {
    // 模拟原生定位对当前实际 DOM 滚动容器的影响；只在真实 effect 调用时改变滚动位置。
    const host = this.closest<HTMLElement>("[data-test-scroll-host]");
    if (host) host.scrollTop = (this as HTMLElement).dataset.navItem === "true" ? 40 : 0;
  });
  try {
    const onSelect = vi.fn();
    const content = (items: SectionNavItem[], activeId: string, orientation: "vertical" | "horizontal" = "vertical") =>
      <div data-test-scroll-host=""><SectionNavigation items={items} activeId={activeId} onSelect={onSelect}
        orientation={orientation} aria-label="侧栏导航" /></div>;
    const { rerender } = render(content(ITEMS, "overview"));
    const host = screen.getByRole("navigation").parentElement!;
    expect(host.scrollTop).toBe(40);
    const before = reveal.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    host.scrollTop = 160;

    rerender(content(ITEMS.map(item => ({ ...item })), "overview"));
    expect(reveal).toHaveBeenCalledTimes(before);
    expect(host.scrollTop).toBe(160);

    rerender(content(ITEMS.map(item => ({ ...item })), "items"));
    expect(reveal).toHaveBeenCalledTimes(before + 1);
    expect(reveal.mock.contexts.at(-1)).toBe(screen.getByRole("button", { name: "开发事项" }));
    expect(host.scrollTop).toBe(40);

    host.scrollTop = 160;
    rerender(content([ITEMS[1], ITEMS[0], ...ITEMS.slice(2)], "items"));
    expect(reveal).toHaveBeenCalledTimes(before + 2);
    expect(host.scrollTop).toBe(40);

    rerender(content(ITEMS, "overview", "horizontal"));
    const horizontalCalls = reveal.mock.calls.length;
    rerender(content(ITEMS, "overview", "vertical"));
    expect(reveal).toHaveBeenCalledTimes(horizontalCalls + 1);
    expect(screen.getByRole("button", { name: "概览" }).getAttribute("aria-current")).toBe("page");
    expect(onSelect).not.toHaveBeenCalled();
  } finally { reveal.mockRestore(); }
});
