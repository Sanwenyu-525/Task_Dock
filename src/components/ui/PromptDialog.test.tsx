/** @vitest-environment jsdom */
//! 命令输入对话框（PromptDialog）的输入框原语与提交行为守卫。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { resetOverlayStack } from "../../lib/overlayStack";
import { PromptDialog } from "./Dialog";

afterEach(() => {
  cleanup();
  resetOverlayStack();
});

describe("PromptDialog", () => {
  it("输入框消费共享嵌入式输入原语，边框与聚焦环只由外层 .ui-prompt-field 绘制", () => {
    render(
      <PromptDialog
        open
        title="重命名工作区"
        defaultValue="任务面板"
        maxLength={24}
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const input = screen.getByRole("textbox", { name: "重命名工作区" });
    // 回归背景（2026-12-26）：components 层的全局 input 规则晚于 ui 层，
    // 未挂 .input-embedded 时会给输入框再画一层边框与白底，出现「框中框」。
    expect(input.classList.contains("ui-prompt-input")).toBe(true);
    expect(input.classList.contains("input-embedded")).toBe(true);
    expect(input.closest(".ui-prompt-field")).toBeTruthy();
  });

  it("底部不显示 Enter / Esc 提示文案，操作靠右且保存排在取消之前", () => {
    render(
      <PromptDialog
        open
        title="重命名工作区"
        defaultValue="任务面板"
        confirmLabel="保存"
        cancelLabel="取消"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "重命名工作区" });
    expect(dialog.querySelector(".ui-prompt-keys, .ui-prompt-kbd")).toBeNull();
    expect(within(dialog).queryByText("Enter")).toBeNull();
    expect(within(dialog).queryByText("Esc")).toBeNull();
    const footer = dialog.querySelector(".ui-prompt-foot") as HTMLElement;
    const buttons = within(footer).getAllByRole("button");
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(["保存", "取消"]);
  });

  it("点击输入框不会关闭弹窗，Escape 仍可取消", () => {
    const onCancel = vi.fn();
    render(
      <PromptDialog
        open
        title="重命名工作区"
        defaultValue="任务面板"
        onConfirm={vi.fn()}
        onCancel={onCancel}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "重命名工作区" });
    const input = within(dialog).getByRole("textbox", { name: "重命名工作区" });
    fireEvent.mouseDown(input);
    fireEvent.focus(input);
    fireEvent.click(input);
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "重命名工作区" })).toBe(dialog);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("Enter 提交去除首尾空白的值，空值不提交", () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="重命名工作区"
        defaultValue="任务面板"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );
    const input = screen.getByRole("textbox", { name: "重命名工作区" });

    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "  设计工作区  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith("设计工作区");
  });

  it("输入法组合中的 Enter 不提交对话框", () => {
    const onConfirm = vi.fn();
    render(
      <PromptDialog
        open
        title="重命名工作区"
        defaultValue="任务面板"
        onConfirm={onConfirm}
        onCancel={vi.fn()}
      />,
    );
    const input = screen.getByRole("textbox", { name: "重命名工作区" });
    fireEvent.change(input, { target: { value: "设计工作区" } });

    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith("设计工作区");
  });
});