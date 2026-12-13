/**
 * @vitest-environment jsdom
 */
//! 可搜索下拉：放大镜在未聚焦/展开/输入/关闭时都保留，
//! 保证输入文字起始位置与右侧箭头位置不随状态跳变；键盘流程不受影响。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import Combobox from "./Combobox";

const OPTIONS = [
  { value: "t1", label: "任务一" },
  { value: "t2", label: "任务二" },
];

afterEach(cleanup);

function iconCount(container: HTMLElement) {
  return container.querySelectorAll(".ui-combobox-icon").length;
}

describe("Combobox", () => {
  it("放大镜在未聚焦、展开、输入、关闭后始终只有一个", async () => {
    const { container } = render(
      <Combobox value={null} options={OPTIONS} onChange={vi.fn()} ariaLabel="关联任务" />,
    );
    const input = screen.getByRole("combobox", { name: "关联任务" });

    // 输入框必须挂嵌入式原语：表面由 .ui-combobox 容器负责，
    // 否则组件层全局 input 规则会给它再画一层边框/白底。
    expect(input.classList.contains("input-embedded")).toBe(true);
    expect(iconCount(container)).toBe(1);
    expect(input.getAttribute("aria-expanded")).toBe("false");

    fireEvent.focus(input);
    expect(iconCount(container)).toBe(1);
    await waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("true"));

    fireEvent.change(input, { target: { value: "任务二" } });
    expect(iconCount(container)).toBe(1);

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("false"));
    expect(iconCount(container)).toBe(1);
  });

  it("键盘导航、Enter 选择与再次展开清空检索词保持原有行为", async () => {
    const onChange = vi.fn();
    render(<Combobox value={null} options={OPTIONS} onChange={onChange} ariaLabel="关联任务" />);
    const input = screen.getByRole("combobox", { name: "关联任务" });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("true"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("t1");

    // 已选中后重新聚焦：检索词清空，完整列表可见
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "任务一" } });
    expect(await screen.findByRole("option", { name: /任务一/ })).toBeTruthy();
    fireEvent.change(input, { target: { value: "" } });
    expect(await screen.findByRole("option", { name: /任务二/ })).toBeTruthy();
  });

  it.each([undefined, 2])("候选更新按值保留高亮，不替用户选邻项（批大小=%s）", async (pageSize) => {
    const onChange = vi.fn();
    const [first, current] = OPTIONS;
    const next = { value: "t3", label: "任务三" };
    const box = (options: typeof OPTIONS) =>
      <Combobox value={null} options={options} onChange={onChange} ariaLabel="关联任务" pageSize={pageSize} />;
    const view = render(box([first, current, next]));
    const input = screen.getByRole("combobox", { name: "关联任务" });
    const highlighted = () => document.getElementById(input.getAttribute("aria-activedescendant") ?? "");

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(highlighted()?.textContent).toBe("任务二"));

    view.rerender(box([current, next]));
    expect(highlighted()?.textContent).toBe("任务二");

    view.rerender(box([next]));
    expect(input.getAttribute("aria-activedescendant")).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(highlighted()?.textContent).toBe("任务三");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("t3");
  });

  it("异步搜索首次结果到达时，仍可直接按 Enter 选择第一项", () => {
    const onChange = vi.fn();
    const box = (options: typeof OPTIONS) =>
      <Combobox browse={false} value={null} options={options} onChange={onChange} ariaLabel="搜索任务" />;
    const view = render(box([]));
    const input = screen.getByRole("combobox", { name: "搜索任务" });
    fireEvent.change(input, { target: { value: "任务" } });
    expect(input.getAttribute("aria-activedescendant")).toBeNull();

    view.rerender(box(OPTIONS));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledExactlyOnceWith("t1");
  });

  it("browse=false 是纯搜索：无下拉箭头、空查询不展开、清空即收起", async () => {
    const { container } = render(
      <Combobox
        value={null}
        options={OPTIONS}
        onChange={vi.fn()}
        ariaLabel="查找分组"
        placeholder="搜索分组"
        browse={false}
      />,
    );
    const input = screen.getByRole("combobox", { name: "查找分组" });

    expect(container.querySelector(".ui-combobox-caret")).toBeNull();
    fireEvent.focus(input);
    fireEvent.click(container.querySelector(".ui-combobox") as HTMLElement);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    fireEvent.change(input, { target: { value: "任务二" } });
    expect(await screen.findByRole("option", { name: /任务二/ })).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    await waitFor(() => expect(input.getAttribute("aria-expanded")).toBe("false"));
    expect((input as HTMLInputElement).value).toBe("");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });
});
