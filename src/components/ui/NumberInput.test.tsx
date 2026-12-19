/**
 * @vitest-environment jsdom
 */
//! NumberInput：默认步进 / 边界禁用 / 输入钳制，以及 B 柔底胶囊、C 浮岛计数外观。
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import NumberInput from "./NumberInput";

afterEach(cleanup);

describe("NumberInput", () => {
  it("默认外观：步进按钮回调 ±step，上 / 下边界分别禁用对应按钮", () => {
    const onChange = vi.fn();
    const { rerender, container } = render(
      <NumberInput value={3} min={0} max={99} ariaLabel="数量" onChange={onChange} />,
    );
    const rootEl = container.querySelector(".ui-number") as HTMLElement;
    expect(rootEl.classList.contains("ui-number--pill")).toBe(false);
    expect(rootEl.classList.contains("ui-number--island")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "增加" }));
    expect(onChange).toHaveBeenLastCalledWith(4);
    fireEvent.click(screen.getByRole("button", { name: "减少" }));
    expect(onChange).toHaveBeenLastCalledWith(2);

    rerender(<NumberInput value={99} min={0} max={99} ariaLabel="数量" onChange={onChange} />);
    expect((screen.getByRole("button", { name: "增加" }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<NumberInput value={0} min={0} max={99} ariaLabel="数量" onChange={onChange} />);
    expect((screen.getByRole("button", { name: "减少" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("输入数字回传数值，失焦时把越界文本钳制回填", () => {
    const onChange = vi.fn();
    const { rerender } = render(<NumberInput value={3} min={0} max={99} ariaLabel="数量" onChange={onChange} />);
    const input = screen.getByRole("spinbutton", { name: "数量" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "12" } });
    expect(onChange).toHaveBeenLastCalledWith(12);
    fireEvent.change(input, { target: { value: "150" } });
    expect(onChange).toHaveBeenLastCalledWith(150);
    // 受控：父级把 onChange 收到的 150 写回 value 后，失焦显示应钳制为 99。
    rerender(<NumberInput value={150} min={0} max={99} ariaLabel="数量" onChange={onChange} />);
    fireEvent.change(input, { target: { value: "150" } });
    fireEvent.blur(input);
    expect(input.value).toBe("99");
  });

  it("外观 B 柔底胶囊：仅追加 ui-number--pill，步进与后缀行为不变", () => {
    const onChange = vi.fn();
    const { container } = render(
      <NumberInput value={12} min={0} max={99} appearance="pill" suffix="个" ariaLabel="并发上限" onChange={onChange} />,
    );
    const rootEl = container.querySelector(".ui-number") as HTMLElement;
    expect(rootEl.classList.contains("ui-number--pill")).toBe(true);
    expect(rootEl.classList.contains("ui-number--island")).toBe(false);
    expect(rootEl.querySelector(".ui-number-suffix")?.textContent).toBe("个");
    fireEvent.click(screen.getByRole("button", { name: "增加" }));
    expect(onChange).toHaveBeenLastCalledWith(13);
  });

  it("外观 C 浮岛计数：渲染 caption 与大号数值，磁贴按钮带 is-minus / is-plus 语义类", () => {
    const onChange = vi.fn();
    const { container, rerender } = render(
      <NumberInput
        value={12}
        min={0}
        max={99}
        appearance="island"
        caption="并发上限"
        suffix="个"
        ariaLabel="并发上限"
        onChange={onChange}
      />,
    );
    const rootEl = container.querySelector(".ui-number") as HTMLElement;
    expect(rootEl.classList.contains("ui-number--island")).toBe(true);
    expect(rootEl.querySelector(".ui-number-caption")?.textContent).toBe("并发上限");
    expect(rootEl.querySelector(".ui-number-buttons")).not.toBeNull();
    const dec = screen.getByRole("button", { name: "减少" });
    const inc = screen.getByRole("button", { name: "增加" });
    expect(dec.classList.contains("is-minus")).toBe(true);
    expect(inc.classList.contains("is-plus")).toBe(true);
    fireEvent.click(inc);
    expect(onChange).toHaveBeenLastCalledWith(13);
    fireEvent.click(dec);
    expect(onChange).toHaveBeenLastCalledWith(11);

    rerender(
      <NumberInput value={12} min={0} max={99} appearance="island" showSteppers={false} ariaLabel="并发上限" onChange={onChange} />,
    );
    expect(rootEl.querySelector(".ui-number-buttons")).toBeNull();
  });
});