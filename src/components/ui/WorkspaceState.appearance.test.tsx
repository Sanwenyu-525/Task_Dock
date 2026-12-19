/**
 * @vitest-environment jsdom
 */
//! WorkspaceState 外观（docs/ui-themes/26 §16 选型，A/B/C/D 全选）：
//! default（A 经典居中）保持原样；bar（B 横向内联条）/ floating（C 柔光浮卡）/ dashed（D 虚线落区）
//! 只追加外观类与 data-appearance，状态语义、role、文案与 action 完全不变。
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import WorkspaceState, { type WorkspaceStateAppearance } from "./WorkspaceState";

afterEach(cleanup);

const appearances: WorkspaceStateAppearance[] = ["bar", "floating", "dashed"];

describe("WorkspaceState appearance", () => {
  it("默认外观（A 经典居中）：不追加外观类，data-appearance=default，标题/说明包在 __body 内", () => {
    const { container } = render(
      <WorkspaceState kind="no-results" title="没有匹配的结果" hint="换个关键词" />,
    );
    const rootEl = container.querySelector(".ws-state") as HTMLElement;
    expect(rootEl.getAttribute("data-appearance")).toBe("default");
    expect(rootEl.classList.contains("ws-state--bar")).toBe(false);
    expect(rootEl.classList.contains("ws-state--floating")).toBe(false);
    expect(rootEl.classList.contains("ws-state--dashed")).toBe(false);
    expect(rootEl.getAttribute("role")).toBe("status");
    const body = rootEl.querySelector(".ws-state__body") as HTMLElement;
    expect(body.className).toContain("ws-state__body");
    expect(body.querySelector(".ws-state__title")?.textContent).toBe("没有匹配的结果");
    expect(body.querySelector(".ws-state__hint")?.textContent).toBe("换个关键词");
  });

  it.each(appearances)("外观 %s：追加对应类与 data-appearance，保持状态语义与 action", (appearance) => {
    const action = vi.fn();
    const { container } = render(
      <WorkspaceState
        kind="no-results"
        title="没有匹配的结果"
        hint="换个关键词，或清除筛选条件后重试"
        appearance={appearance}
        action={<button type="button" onClick={action}>清除筛选</button>}
      />,
    );
    const rootEl = container.querySelector(".ws-state") as HTMLElement;
    expect(rootEl.classList.contains(`ws-state--${appearance}`)).toBe(true);
    expect(rootEl.getAttribute("data-appearance")).toBe(appearance);
    expect(rootEl.getAttribute("data-state")).toBe("no-results");
    expect(rootEl.getAttribute("role")).toBe("status");
    expect(screen.getByText("没有匹配的结果")).toBeTruthy();
    const button = screen.getByRole("button", { name: "清除筛选" });
    button.click();
    expect(action).toHaveBeenCalledTimes(1);
    // 按钮仍在 action 槽位内，且 __body 与 __action 是兄弟节点
    expect(rootEl.querySelector(".ws-state__action button")).toBe(button);
    expect(rootEl.querySelector(".ws-state__body")?.contains(button)).toBe(false);
  });
});