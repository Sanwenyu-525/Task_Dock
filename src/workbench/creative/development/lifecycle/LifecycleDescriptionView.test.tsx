// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { LifecycleDescriptionView } from "./LifecycleDescriptionView";

const longDetail = "验收时保持日期不变，并确认负责人切换后保留当前草稿。如果读取失败，请回到来源对象并验证第一次输入的值没有被新的请求覆盖。";
const structuredDescription = [
  "## 三种状态",
  "1. 未开始：说明预计处理时间。",
  "2. 进行中：显示当前负责人。",
  "3. 已完成：允许查看验收记录。",
  "",
  "## 交互与验收",
  longDetail,
].join("\n");

function expectExposed(node: HTMLElement) {
  expect(node.closest("[hidden]")).toBeNull();
  const disclosure = node.closest("details:not([open])");
  if (disclosure) expect(disclosure.querySelector(":scope > summary")?.contains(node)).toBe(true);
}

afterEach(cleanup);

describe("工作项结构化说明", () => {
  it("摘要优先展示三种状态，长详情默认收起，原文仍可展开核查", async () => {
    const user = userEvent.setup();
    render(<LifecycleDescriptionView title="需求说明" description={structuredDescription} />);
    for (const label of ["未开始", "进行中", "已完成"]) {
      expectExposed(screen.getByText(label, { exact: true }));
    }
    const initialDetail = screen.queryByText(longDetail);
    if (initialDetail) expect(initialDetail.closest("[hidden], details:not([open])")).not.toBeNull();

    await user.click(screen.getByText("查看原文", { exact: true }));
    const source = screen.getByText((_text, element) => element?.textContent === structuredDescription);
    expectExposed(source);
    expect(source.textContent).toBe(structuredDescription);
  });

  it("章节行和原文使用装饰性折角，整行点击保留原生折叠", async () => {
    const user = userEvent.setup();
    render(<LifecycleDescriptionView title="需求说明" description={structuredDescription} />);
    for (const label of ["未开始", "查看原文"]) {
      const summary = screen.getByText(label, { exact: true }).closest("summary")!;
      const disclosure = summary.closest("details")!;
      expect(summary.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
      expect(disclosure.open).toBe(false);
      await user.click(summary);
      expect(disclosure.open).toBe(true);
      await user.click(summary);
      expect(disclosure.open).toBe(false);
    }
  });

  it("完整详情直接展示交互与验收内容", () => {
    render(<LifecycleDescriptionView title="需求说明" description={structuredDescription} expanded />);
    expectExposed(screen.getByText((_text, element) => element?.textContent === structuredDescription));
  });

  it("原文中的 HTML 字符串只显示为文本，不创建元素", () => {
    const literal = '<img src="should-not-load.png" onerror="alert(1)">';
    const { container } = render(<LifecycleDescriptionView title="需求说明" description={literal} expanded />);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("pre")?.textContent).toBe(literal);
  });

  it("说明更新后按新标题渲染，不识别的长段落仍可核对完整原文", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LifecycleDescriptionView title="需求说明" description={structuredDescription} />);
    const revised = "## 权限变更后的确认流程\n- 新入口：确认后再继续。";
    rerender(<LifecycleDescriptionView title="需求说明" description={revised} />);
    expect(screen.queryByText("三种状态")).toBeNull();
    expectExposed(screen.getByRole("heading", { name: "权限变更后的确认流程" }));
    expectExposed(screen.getByText("新入口", { exact: true }));
    const plain = "修改后的段落正文。".repeat(30);
    rerender(<LifecycleDescriptionView title="需求说明" description={plain} />);
    expect(screen.queryByText("权限变更后的确认流程")).toBeNull();
    await user.click(screen.getByText("查看原文", { exact: true }));
    expectExposed(screen.getByText((_text, element) => element?.textContent === plain));
  });

  it("短单段保持原样可见", () => {
    const shortDescription = "仅修改列表标题，其他交互保持不变。";
    render(<LifecycleDescriptionView title="需求说明" description={shortDescription} />);
    expectExposed(screen.getByText(shortDescription));
  });
});

