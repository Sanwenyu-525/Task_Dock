/**
 * @vitest-environment jsdom
 */
//! WorkspacePanel：标题栏 / 操作栏 / 工具栏 / 内容区顺序固定；三态优先于 children，
//! loading 标记 aria-busy，error 保留 alert 语义；组件只做布局，不产生业务按钮。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import WorkspacePanel from "./WorkspacePanel";

afterEach(cleanup);

describe("WorkspacePanel", () => {
  it("按标题栏 / 工具栏 / 内容区顺序渲染并保留操作插槽", () => {
    const { container } = render(
      <WorkspacePanel
        title="人物档案"
        subtitle="共 12 人"
        actions={<button type="button">新建人物</button>}
        toolbar={<span>搜索与筛选</span>}
      >
        <p>详情内容</p>
      </WorkspacePanel>,
    );
    const root = container.querySelector(".workspace-panel") as HTMLElement;
    expect(Array.from(root.children).map((node) => node.className)).toEqual([
      "workspace-panel__head",
      "workspace-panel__toolbar",
      "workspace-panel__body",
    ]);
    expect(screen.getByRole("heading", { level: 3 }).textContent).toBe("人物档案");
    expect(screen.getByRole("button", { name: "新建人物" })).toBeTruthy();
    expect(root.textContent).toContain("详情内容");
  });

  it("loading 三态隐藏 children，并标记 aria-busy", () => {
    const { container } = render(
      <WorkspacePanel title="时间线" state="loading">
        <p>不应出现</p>
      </WorkspacePanel>,
    );
    const root = container.querySelector(".workspace-panel") as HTMLElement;
    expect(root.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("不应出现")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText("正在加载…")).toBeTruthy();
  });

  it("error 使用 alert 语义且 stateContent 完全替代兜底文案", () => {
    render(
      <WorkspacePanel
        title="设定库"
        state="error"
        stateContent={<div role="alert">读取设定失败，请重试</div>}
      >
        <p>不应出现</p>
      </WorkspacePanel>,
    );
    expect(screen.getByRole("alert").textContent).toContain("读取设定失败");
    expect(screen.queryByText("加载失败")).toBeNull();
    expect(screen.queryByText("不应出现")).toBeNull();
  });

  it("empty 与未设置三态互不混淆", () => {
    const { container, rerender } = render(
      <WorkspacePanel title="伏笔" state="empty" />,
    );
    expect(container.querySelector("[data-state='empty']")).not.toBeNull();
    expect(screen.getByText("这里还没有内容")).toBeTruthy();

    rerender(
      <WorkspacePanel title="伏笔">
        <p>真实内容</p>
      </WorkspacePanel>,
    );
    expect(container.querySelector("[data-state]")).toBeNull();
    expect(screen.getByText("真实内容")).toBeTruthy();
  });

  it("titleAs 控制标题层级", () => {
    render(<WorkspacePanel title="场景规划" titleAs="h2" />);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("场景规划");
  });
});
