/**
 * @vitest-environment jsdom
 */
//! DataCard：label/value/description/tone/action/loading 契约；未知值显示 —，
//! 加载中不渲染数值，避免把「尚未加载」显示成 0。

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import DataCard from "./DataCard";

afterEach(cleanup);

describe("DataCard", () => {
  it("渲染标题、数值、描述与入口", () => {
    const { container } = render(
      <DataCard
        label="总字数"
        value="128,400"
        description="按当前已保存章节统计"
        action={<button type="button">查看明细</button>}
        testId="card-total"
      />,
    );
    const root = screen.getByTestId("card-total");
    expect(root.textContent).toContain("总字数");
    expect(root.textContent).toContain("128,400");
    expect(root.textContent).toContain("按当前已保存章节统计");
    expect(screen.getByRole("button", { name: "查看明细" })).toBeTruthy();
    expect(container.querySelector(".ui-data-card__value")).not.toBeNull();
  });

  it("未知数值显示 —，不用 0 冒充", () => {
    render(<DataCard label="预计完稿" />);
    expect(screen.getByText("—")).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("加载中渲染骨架与读屏文案，不渲染数值", () => {
    const { container } = render(
      <DataCard label="章节数" value={0} loading loadingLabel="正在统计章节" />,
    );
    const root = container.querySelector(".ui-data-card") as HTMLElement;
    expect(root.getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector(".ui-data-card__skeleton")).not.toBeNull();
    expect(container.querySelector(".ui-data-card__value")).toBeNull();
    expect(screen.getByText("正在统计章节")).toBeTruthy();
    expect(screen.queryByText("0")).toBeNull();
  });

  it("tone 只写语义标记，不改变文案结构", () => {
    render(<DataCard label="连续性" value="3 项" tone="warning" description="待处理" />);
    expect(screen.getByText("3 项").closest(".ui-data-card")?.getAttribute("data-tone")).toBe(
      "warning",
    );
  });
});
