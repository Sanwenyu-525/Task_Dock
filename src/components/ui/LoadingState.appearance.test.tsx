/**
 * @vitest-environment jsdom
 */
//! LoadingState 外观：default 保持加载环；pill（B 柔底胶囊条）/ skeleton（C 骨架屏）/ dots（D 脉冲光点）
//! 只追加外观类与对应装饰元素，role=status / aria-live / aria-busy 与文案层级保持不变。
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import LoadingState, { type LoadingAppearance } from "./LoadingState";

afterEach(cleanup);

describe("LoadingState appearance", () => {
  it("默认外观：加载环 + 主文案 + 说明，带 status 语义", () => {
    const { container } = render(
      <LoadingState density="block" title="正在加载组件…" hint="首次打开需要编译资源" />,
    );
    const rootEl = container.querySelector(".ui-loading") as HTMLElement;
    expect(rootEl.getAttribute("role")).toBe("status");
    expect(rootEl.getAttribute("aria-live")).toBe("polite");
    expect(rootEl.getAttribute("aria-busy")).toBe("true");
    expect(rootEl.getAttribute("data-appearance")).toBe("default");
    expect(rootEl.classList.contains("ui-loading--pill")).toBe(false);
    expect(rootEl.classList.contains("ui-loading--skeleton")).toBe(false);
    expect(rootEl.classList.contains("ui-loading--dots")).toBe(false);
    expect(rootEl.querySelector(".ui-spinner")).not.toBeNull();
    expect(screen.getByText("正在加载组件…")).toBeTruthy();
    expect(screen.getByText("首次打开需要编译资源")).toBeTruthy();
  });

  it("外观 B 柔底胶囊条：横向胶囊 + 柔底小环，不渲染 Spinner", () => {
    const { container } = render(
      <LoadingState appearance="pill" title="正在加载组件…" hint="首次打开需要编译资源" />,
    );
    const rootEl = container.querySelector(".ui-loading") as HTMLElement;
    expect(rootEl.classList.contains("ui-loading--pill")).toBe(true);
    expect(rootEl.getAttribute("data-appearance")).toBe("pill");
    expect(rootEl.querySelector(".ui-loading-pill-ring")).not.toBeNull();
    expect(rootEl.querySelector(".ui-spinner")).toBeNull();
    expect(rootEl.getAttribute("aria-busy")).toBe("true");
    expect(rootEl.textContent).toContain("正在加载组件…");
  });

  it("外观 C 骨架屏：三行骨架（3 头像块 + 6 根 bar）并保留文案", () => {
    const { container } = render(
      <LoadingState appearance="skeleton" title="正在加载组件…" hint="首次打开需要编译资源" />,
    );
    const rootEl = container.querySelector(".ui-loading") as HTMLElement;
    expect(rootEl.classList.contains("ui-loading--skeleton")).toBe(true);
    expect(rootEl.querySelectorAll(".ui-loading-sk-row")).toHaveLength(3);
    expect(rootEl.querySelectorAll(".ui-loading-sk-avatar")).toHaveLength(3);
    expect(rootEl.querySelectorAll(".ui-loading-sk-bar")).toHaveLength(6);
    expect(rootEl.querySelector(".ui-spinner")).toBeNull();
    expect(rootEl.textContent).toContain("正在加载组件…");
  });

  it("外观 D 脉冲光点：三颗圆点 + 文案，读屏语义不变", () => {
    const { container } = render(
      <LoadingState appearance="dots" title="正在加载组件…" hint="首次打开需要编译资源" />,
    );
    const rootEl = container.querySelector(".ui-loading") as HTMLElement;
    expect(rootEl.classList.contains("ui-loading--dots")).toBe(true);
    expect(rootEl.querySelectorAll(".ui-loading-dots span")).toHaveLength(3);
    expect(rootEl.querySelector(".ui-spinner")).toBeNull();
    expect(rootEl.getAttribute("role")).toBe("status");
    expect(rootEl.getAttribute("aria-busy")).toBe("true");
    expect(rootEl.textContent).toContain("正在加载组件…");
  });

  it("无主文案时用 aria-label 兜底播报", () => {
    const seen: LoadingAppearance[] = ["pill", "skeleton", "dots"];
    for (const appearance of seen) {
      const { container } = render(<LoadingState appearance={appearance} label="正在读取数据" />);
      const rootEl = container.querySelector(".ui-loading") as HTMLElement;
      expect(rootEl.getAttribute("aria-label")).toBe("正在读取数据");
      expect(rootEl.getAttribute("aria-busy")).toBe("true");
      cleanup();
    }
  });
});