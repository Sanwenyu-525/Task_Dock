// @vitest-environment jsdom
//! 顶栏搜索占位文案的悬停轮播。
//!
//! 契约：
//! - 静止态只显示完整占位句，不挂轮播动画；
//! - 悬停停顿 700ms 后匀速向左循环滑动（每条 4s，整轮 20s），末尾克隆首项无缝衔接；
//! - 离开悬停立即复位到完整占位句；
//! - 减少动态效果或非精确悬停设备不启动轮播。
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WorkbenchSearchPlaceholder from "./WorkbenchSearchPlaceholder";

const PROPS = {
  hint: "搜索任务、项目、资源或输入指令…",
  items: ["搜索任务…", "搜索项目…", "搜索资源…", "输入指令…"],
};

function trackOf(container: HTMLElement): HTMLElement {
  return container.querySelector(".wb-search-ph-track") as HTMLElement;
}

/** 测试环境默认 matchMedia 全部返回 false；按场景显式声明媒体能力。 */
function stubMedia({ reduce = false, fineHover = true } = {}) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("prefers-reduced-motion")
        ? reduce
        : query.includes("hover: hover")
          ? fineHover
          : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  stubMedia();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("WorkbenchSearchPlaceholder · 悬停轮播", () => {
  it("静止态显示完整占位句，悬停停顿后开始匀速轮播并克隆首项", () => {
    const { container, rerender } = render(
      <WorkbenchSearchPlaceholder {...PROPS} hovered={false} />,
    );
    const track = trackOf(container);
    expect(track.className).not.toContain("is-rolling");
    expect(track.textContent).toContain(PROPS.hint);
    expect(container.querySelectorAll(".wb-search-ph-item")).toHaveLength(5);

    rerender(<WorkbenchSearchPlaceholder {...PROPS} hovered />);
    act(() => vi.advanceTimersByTime(699));
    expect(track.className).not.toContain("is-rolling");

    act(() => vi.advanceTimersByTime(1));
    expect(track.className).toContain("is-rolling");
    // 整轮 = 5 条 × 4s，匀速走完末尾克隆的首项后无缝接回开头。
    expect(track.style.getPropertyValue("--wb-search-ph-duration")).toBe("20s");
    expect(track.style.getPropertyValue("--wb-search-ph-slide-count")).toBe("5");
    expect(container.querySelectorAll(".wb-search-ph-item")).toHaveLength(6);
  });

  it("离开悬停立即复位到完整占位句并移除克隆项", () => {
    const { container, rerender } = render(
      <WorkbenchSearchPlaceholder {...PROPS} hovered />,
    );
    const track = trackOf(container);
    act(() => vi.advanceTimersByTime(700));
    expect(track.className).toContain("is-rolling");
    expect(container.querySelectorAll(".wb-search-ph-item")).toHaveLength(6);

    rerender(<WorkbenchSearchPlaceholder {...PROPS} hovered={false} />);
    expect(track.className).not.toContain("is-rolling");
    expect(container.querySelectorAll(".wb-search-ph-item")).toHaveLength(5);

    // 复位后计时器已清理，不会重新启动轮播。
    act(() => vi.advanceTimersByTime(5000));
    expect(track.className).not.toContain("is-rolling");
  });

  it("减少动态效果：悬停也不启动轮播", () => {
    stubMedia({ reduce: true });
    const { container } = render(<WorkbenchSearchPlaceholder {...PROPS} hovered />);
    const track = trackOf(container);

    act(() => vi.advanceTimersByTime(10000));
    expect(track.className).not.toContain("is-rolling");
  });

  it("非精确悬停设备：悬停也不启动轮播", () => {
    stubMedia({ fineHover: false });
    const { container } = render(<WorkbenchSearchPlaceholder {...PROPS} hovered />);
    const track = trackOf(container);

    act(() => vi.advanceTimersByTime(10000));
    expect(track.className).not.toContain("is-rolling");
  });
});