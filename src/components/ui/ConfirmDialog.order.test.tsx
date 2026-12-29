/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetOverlayStack } from "../../lib/overlayStack";
import { ConfirmDialog } from "./Dialog";

afterEach(() => {
  cleanup();
  resetOverlayStack();
});

describe("ConfirmDialog 操作顺序", () => {
  it.each([
    { label: "默认", options: {}, danger: false },
    { label: "旧调用显式关闭 confirmFirst", options: { confirmFirst: false }, danger: true },
    { label: "旧调用启用 confirmFirst", options: { confirmFirst: true }, danger: false },
  ])("$label：先执行后取消，初始焦点与 Tab 顺序分开", async ({ options, danger }) => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const confirmLabel = danger ? "放弃草稿" : "保存";
    const cancelLabel = danger ? "继续编辑" : "取消";
    render(
      <ConfirmDialog open title="操作确认" {...options} danger={danger}
        confirmLabel={confirmLabel} cancelLabel={cancelLabel} onConfirm={onConfirm} onCancel={onCancel} />,
    );

    const confirm = screen.getByRole("button", { name: confirmLabel });
    const cancel = screen.getByRole("button", { name: cancelLabel });
    const footer = screen.getByRole("dialog").querySelector("footer")!;
    expect(Array.from(footer.querySelectorAll("button"))).toEqual([confirm, cancel]);
    await waitFor(() => expect(document.activeElement).toBe(danger ? cancel : confirm));

    if (danger) await user.tab({ shift: true });
    expect(document.activeElement).toBe(confirm);
    await user.tab();
    expect(document.activeElement).toBe(cancel);
    await user.keyboard("{Enter}");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("预览尚未就绪时仅禁止确认，取消仍可操作并位于右侧", async () => {
    const user = userEvent.setup();
    const props = { open: true, title: "删除影响", confirmLabel: "删除", danger: true,
      onConfirm: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<ConfirmDialog {...props} confirmDisabled />);
    const confirm = screen.getByRole("button", { name: "删除" });
    const cancel = screen.getByRole("button", { name: "取消" });
    expect(confirm.nextElementSibling).toBe(cancel);
    await user.click(confirm);
    await user.click(cancel);
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(props.onCancel).toHaveBeenCalledTimes(1);
    rerender(<ConfirmDialog {...props} />);
    await user.click(confirm);
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("繁忙时两按钮均不可提交，恢复后不换位", async () => {
    const user = userEvent.setup();
    const props = { open: true, title: "打开文件夹", confirmLabel: "打开", cancelLabel: "取消",
      onConfirm: vi.fn(), onCancel: vi.fn() };
    const { rerender } = render(<ConfirmDialog {...props} busy />);
    const confirm = screen.getByRole("button", { name: "打开" });
    const cancel = screen.getByRole("button", { name: "取消" });
    expect(confirm.nextElementSibling).toBe(cancel);
    await user.click(confirm);
    await user.click(cancel);
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();

    rerender(<ConfirmDialog {...props} />);
    expect(confirm.nextElementSibling).toBe(cancel);
    await user.click(confirm);
    expect(props.onConfirm).toHaveBeenCalledTimes(1);
    expect(props.onCancel).not.toHaveBeenCalled();
  });
});
