/**
 * @vitest-environment jsdom
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import WorkspaceState from "./WorkspaceState";

afterEach(cleanup);

describe("WorkspaceState", () => {
  it("块级空数据只给出创建动作，不渲染刷新或未接入文案", () => {
    render(
      <WorkspaceState
        kind="no-data"
        title="还没有章节"
        hint="先创建第一卷，再添加第一章"
        action={<button type="button">创建第一卷</button>}
      />,
    );
    expect(screen.getByText("还没有章节")).toBeTruthy();
    expect(screen.getByRole("button", { name: "创建第一卷" })).toBeTruthy();
    expect(screen.queryByText("未接入")).toBeNull();
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("搜索无结果与初始无数据使用不同状态语义", () => {
    const { container, rerender } = render(
      <WorkspaceState kind="no-results" title="没有匹配「星港」的人物" />,
    );
    expect(container.querySelector("[data-state='no-results']")).not.toBeNull();
    rerender(<WorkspaceState kind="no-data" title="还没有人物" />);
    expect(container.querySelector("[data-state='no-data']")).not.toBeNull();
  });

  it("加载失败使用 alert 角色并展示原因", () => {
    render(<WorkspaceState kind="error" title="读取人物失败" hint="网络超时" />);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("读取人物失败");
    expect(alert.getAttribute("data-tone")).toBe("error");
  });

  it("刷新失败保留旧数据语义：warn 而非清空", () => {
    render(<WorkspaceState kind="stale-error" title="刷新失败，下面仍是上次读取的数据" />);
    const node = screen.getByRole("status");
    expect(node.getAttribute("data-tone")).toBe("warn");
    expect(node.getAttribute("aria-busy")).toBeNull();
  });

  it("加载中标记 aria-busy 并画出加载环，静止状态不画", () => {
    const { container, rerender } = render(<WorkspaceState kind="loading" title="正在读取卷章…" />);
    expect(screen.getByRole("status").getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector(".ws-state__spinner .ui-spinner")).not.toBeNull();

    rerender(<WorkspaceState kind="refreshing" density="inline" title="正在刷新" />);
    expect(container.querySelector(".ws-state__spinner .ui-spinner")).not.toBeNull();

    // 空数据/失败：静止语义，不允许出现旋转指示
    rerender(<WorkspaceState kind="no-data" title="还没有章节" />);
    expect(container.querySelector(".ui-spinner")).toBeNull();
    rerender(<WorkspaceState kind="error" title="读取失败" />);
    expect(container.querySelector(".ui-spinner")).toBeNull();
  });

  it("未接入不渲染任何业务按钮，且与空数据区分", () => {
    const { container } = render(
      <WorkspaceState kind="unavailable" density="inline" title="该模块尚未接入" />,
    );
    expect(container.querySelector("[data-state='unavailable']")).not.toBeNull();
    expect(screen.getByText("未接入")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("归档只读带文字徽标，不靠颜色单独表达", () => {
    render(<WorkspaceState kind="archived" density="inline" title="项目已归档，正文只读" />);
    expect(screen.getByText("只读")).toBeTruthy();
    expect(screen.getByText("项目已归档，正文只读")).toBeTruthy();
  });

  it("行内密度不改变语义角色", () => {
    const { container } = render(
      <WorkspaceState kind="permission" density="inline" title="当前账号不能编辑该书" testId="ws-perm" />,
    );
    const node = screen.getByTestId("ws-perm");
    expect(node.className).toContain("ws-state--inline");
    expect(node.getAttribute("role")).toBe("status");
    expect(container.textContent).toContain("无权限");
  });
});
