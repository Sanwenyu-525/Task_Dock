/**
 * @vitest-environment jsdom
 */
//! 模块边界：单个模块渲染异常只降级该模块，不再整页不可用；重试可恢复。
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ModuleBoundary from "./ModuleBoundary";

afterEach(cleanup);

function Boom(): never {
  throw new TypeError("Cannot read properties of undefined (reading 'wordCount')");
}

describe("ModuleBoundary", () => {
  it("捕获模块渲染异常，显示真实原因与重试按钮", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <div>
        <span data-testid="shell-nav">侧栏</span>
        <ModuleBoundary moduleId="revisions">
          <Boom />
        </ModuleBoundary>
      </div>,
    );
    expect(screen.getByTestId("creative-module-error-revisions")).toBeTruthy();
    expect(screen.getByText("该模块渲染失败")).toBeTruthy();
    expect(screen.getByText(/wordCount/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
    // 外壳兄弟节点不受影响
    expect(screen.getByTestId("shell-nav")).toBeTruthy();
    spy.mockRestore();
  });

  it("正常子树原样渲染，不额外包一层容器", () => {
    const { container } = render(
      <ModuleBoundary moduleId="characters">
        <div className="novel-panel-root">人物</div>
      </ModuleBoundary>,
    );
    expect(container.firstElementChild?.className).toBe("novel-panel-root");
    expect(screen.queryByText("该模块渲染失败")).toBeNull();
  });

  it("错误态用 alert 角色，且不渲染业务数据", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <ModuleBoundary moduleId="revisions">
        <Boom />
      </ModuleBoundary>,
    );
    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-state")).toBe("error");
    expect(alert.textContent).not.toContain("暂无");
    spy.mockRestore();
  });
});
