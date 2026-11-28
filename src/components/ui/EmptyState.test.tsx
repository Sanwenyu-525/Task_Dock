/**
 * @vitest-environment jsdom
 */
//! EmptyState：标准插槽顺序固定；children 只追加在操作之后，不改变既有顺序；
//! role/testId 渲染到根节点，供错误空态与既有测试锚点使用。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import EmptyState from "./EmptyState";

afterEach(cleanup);

describe("EmptyState", () => {
  it("按图标/标题/说明/操作顺序渲染", () => {
    const { container } = render(
      <EmptyState
        icon={<span data-testid="icon" />}
        title="没有任务"
        hint="换个筛选条件试试"
        action={<button type="button">重试</button>}
      />,
    );
    const root = container.querySelector(".empty-state") as HTMLElement;
    expect(Array.from(root.children).map((node) => node.className)).toEqual([
      "empty-icon",
      "empty-title",
      "empty-hint",
      "empty-action",
    ]);
  });

  it("children 追加在操作之后，可用于多段说明与次操作", () => {
    const { container } = render(
      <EmptyState title="读取失败" action={<button type="button">重试</button>}>
        <div className="empty-hint error-text">网络错误</div>
        <div className="empty-action">
          <button type="button">诊断</button>
        </div>
      </EmptyState>,
    );
    const root = container.querySelector(".empty-state") as HTMLElement;
    expect(Array.from(root.children).map((node) => node.className)).toEqual([
      "empty-title",
      "empty-action",
      "empty-hint error-text",
      "empty-action",
    ]);
  });

  it("role 与 testId 落在根节点而不是子元素", () => {
    render(<EmptyState role="alert" testId="empty-alert" title="读取失败" />);
    const root = screen.getByTestId("empty-alert");
    expect(root.classList.contains("empty-state")).toBe(true);
    expect(root.getAttribute("role")).toBe("alert");
  });
});
