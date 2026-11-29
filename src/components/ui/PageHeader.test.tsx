/**
 * @vitest-environment jsdom
 */
//! PageHeader：上下文 → 标题 → 副标题；次操作在主操作左侧；无操作时不渲染动作容器。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PageHeader from "./PageHeader";

afterEach(cleanup);

describe("PageHeader", () => {
  it("按上下文 / 标题 / 副标题顺序渲染并保留主次操作", () => {
    const { container } = render(
      <PageHeader
        context="项目 · 群生纪"
        title="人物档案"
        subtitle="维护人物、关系与出场章节"
        secondary={<button type="button">导入</button>}
        primary={<button type="button">新建人物</button>}
      />,
    );
    const main = container.querySelector(".ui-page-header__main") as HTMLElement;
    expect(Array.from(main.children).map((node) => node.className)).toEqual([
      "ui-page-header__context",
      "ui-page-header__title",
      "ui-page-header__subtitle",
    ]);
    const actions = container.querySelector(".ui-page-header__actions") as HTMLElement;
    expect(Array.from(actions.children).map((node) => node.className)).toEqual([
      "ui-page-header__secondary",
      "ui-page-header__primary",
    ]);
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("人物档案");
  });

  it("没有主次操作时不渲染动作容器", () => {
    const { container } = render(<PageHeader title="时间线" />);
    expect(container.querySelector(".ui-page-header__actions")).toBeNull();
  });

  it("titleAs 支持页面唯一 h1", () => {
    render(<PageHeader title="概览" titleAs="h1" />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("概览");
  });
});
