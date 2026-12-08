/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import Combobox from "./Combobox";

const options = Array.from({ length: 5001 }, (_, index) => ({ value: `chapter-${index}`, label: `第${index + 1}章 归来` }));
afterEach(cleanup);
function active(input: HTMLElement) {
  return document.getElementById(input.getAttribute("aria-activedescendant") ?? "");
}

it("默认仍完整呈现候选，启用分批时不一次挂载 5001 个选项", () => {
  const view = render(<Combobox value={null} options={options.slice(0, 101)} onChange={vi.fn()} ariaLabel="章节" />);
  fireEvent.focus(screen.getByRole("combobox"));
  expect(screen.getAllByRole("option")).toHaveLength(101);
  view.unmount();
  render(<Combobox pageSize={50} value={null} options={options} onChange={vi.fn()} ariaLabel="章节" />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  expect(screen.getAllByRole("option")).toHaveLength(50);
  expect(screen.getByRole("status").textContent).toContain("后面还有 4951 项");
  expect(active(input)?.textContent).toBe("第1章 归来");
});

it("方向键跨越批次、Home/End 访问全量首尾，ARIA 始终指向实际选项", () => {
  const onChange = vi.fn();
  render(<Combobox pageSize={50} value={null} options={options} onChange={onChange} ariaLabel="章节" />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  for (let index = 0; index < 50; index++) fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(active(input)?.textContent).toBe("第51章 归来");
  expect(active(input)?.getAttribute("aria-posinset")).toBe("51");
  expect(active(input)?.getAttribute("aria-setsize")).toBe("5001");
  expect(screen.getAllByRole("option")).toHaveLength(50);
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(active(input)?.textContent).toBe("第50章 归来");
  fireEvent.keyDown(input, { key: "End" });
  expect(active(input)?.textContent).toBe("第5001章 归来");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  fireEvent.keyDown(input, { key: "Home" });
  expect(active(input)?.textContent).toBe("第1章 归来");
  fireEvent.keyDown(input, { key: "End" });
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith("chapter-5000");
});

it("已选的后页章节打开即见，鼠标可翻批，搜索覆盖未呈现的候选并重置余量", () => {
  render(<Combobox pageSize={50} value="chapter-5000" options={options} onChange={vi.fn()} ariaLabel="章节" />);
  const input = screen.getByRole<HTMLInputElement>("combobox");
  expect(input.value).toBe("第5001章 归来");
  act(() => input.focus());
  expect(screen.getByRole("option", { name: "第5001章 归来" }).getAttribute("aria-selected")).toBe("true");
  expect(active(input)?.textContent).toBe("第5001章 归来");
  const previous = screen.getByRole("button", { name: "上一批" });
  fireEvent.mouseDown(previous);
  fireEvent.click(previous);
  expect(active(input)?.textContent).toBe("第4951章 归来");
  expect(document.activeElement).toBe(input);
  fireEvent.click(screen.getByRole("button", { name: "下一批" }));
  expect(active(input)?.textContent).toBe("第5001章 归来");
  fireEvent.change(input, { target: { value: "第3001章" } });
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(active(input)?.textContent).toBe("第3001章 归来");
  expect(screen.queryByRole("status")).toBeNull();
  fireEvent.change(input, { target: { value: "" } });
  expect(screen.getAllByRole("option")).toHaveLength(50);
  expect(active(input)?.textContent).toBe("第1章 归来");
});

it("组合输入的 Enter 与方向键不提交、不阻止输入法，229 也保持这一约定", () => {
  const onChange = vi.fn();
  render(<Combobox pageSize={50} value={null} options={options} onChange={onChange} ariaLabel="章节" />);
  const input = screen.getByRole("combobox");
  fireEvent.focus(input);
  fireEvent.compositionStart(input);
  expect(fireEvent.keyDown(input, { key: "ArrowDown" })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "Enter" })).toBe(true);
  expect(active(input)?.textContent).toBe("第1章 归来");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.compositionEnd(input);
  expect(fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })).toBe(true);
  expect(fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true })).toBe(true);
  expect(active(input)?.textContent).toBe("第1章 归来");
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onChange).toHaveBeenCalledWith("chapter-0");
});
