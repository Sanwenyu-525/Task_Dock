/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import LoadingState from "./LoadingState";

afterEach(cleanup);

describe("LoadingState", () => {
  it("块级占位声明 busy 并给出主文案与说明两层", () => {
    const { container } = render(
      <LoadingState title="正在读取卷章…" hint="按当前项目范围读取，不会改动草稿。" />,
    );
    const root = screen.getByRole("status");
    expect(root.getAttribute("aria-live")).toBe("polite");
    expect(root.getAttribute("aria-busy")).toBe("true");
    expect(root.className).toContain("ui-loading--block");
    expect(container.querySelector(".ui-loading__title")?.textContent).toBe("正在读取卷章…");
    expect(container.querySelector(".ui-loading__hint")?.textContent).toContain("不会改动草稿");
    // 没有主文案才需要 aria-label，有主文案时以文字为准
    expect(root.getAttribute("aria-label")).toBeNull();
  });

  it("无文案时用 label 播报，默认不延迟", () => {
    const { container } = render(<LoadingState density="inline" label="正在同步" />);
    const root = screen.getByRole("status");
    expect(root.getAttribute("aria-live")).toBe("polite");
    expect(root.getAttribute("aria-label")).toBe("正在同步");
    expect(root.className).toContain("ui-loading--inline");
    expect(root.className).not.toContain("is-delayed");
    expect(container.querySelector(".ui-spinner")?.getAttribute("data-tone")).toBe("muted");
  });

  it("整页占位默认延迟出现，避免短命加载闪烁", () => {
    const { container } = render(<LoadingState density="page" title="正在加载页面" />);
    expect(screen.getByRole("status").className).toContain("is-delayed");
    expect(container.querySelector(".ui-loading__title")?.textContent).toBe("正在加载页面");
  });

  it("行内密度降一档字号，可由调用方覆盖尺寸", () => {
    const { container } = render(<LoadingState density="inline" size="xs" title="加载中…" />);
    const root = container.querySelector(".ui-loading") as HTMLElement;
    expect(root.getAttribute("data-density")).toBe("inline");
    expect(root.querySelector(".ui-spinner")?.getAttribute("style")).toContain("var(--space-3)");
  });
});
