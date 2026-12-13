/**
 * @vitest-environment jsdom
 *
 * 对话框焦点优先级：子元素 autoFocus / data-autofocus 优先，都没有时回落到面板。
 * 回归背景：文件工作区「重命名」弹窗打开后焦点停在面板上，输入框拿不到光标。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { Dialog } from "./Dialog";
import { resetOverlayStack } from "../../lib/overlayStack";

function Harness({ children }: { children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title="重命名">
        {children}
      </Dialog>
    </>
  );
}

beforeEach(() => {
  resetOverlayStack();
});

afterEach(() => {
  cleanup();
  resetOverlayStack();
});

describe("Dialog 打开时的焦点落点", () => {
  it("任务详情的首帧晚到时不夺走已打开的交接表单焦点，关闭后恢复入口", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => {
      frames.set(++next, callback);
      return next;
    });
    const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(id => { frames.delete(id); });
    function TaskDetail() {
      const [show, setShow] = useState(false);
      return <Dialog open title="任务详情" onClose={() => {}}>
        <button type="button" onClick={() => setShow(true)}>执行交接</button>
        <Dialog open={show} title="执行交接" onClose={() => setShow(false)}>
          <textarea aria-label="执行计划" />
          <button type="button" onClick={() => setShow(false)}>返回任务</button>
        </Dialog>
      </Dialog>;
    }
    try {
      render(<TaskDetail />);
      const trigger = screen.getByRole("button", { name: "执行交接" });
      trigger.focus();
      fireEvent.click(trigger);
      const field = screen.getByRole("textbox", { name: "执行计划" });
      field.focus();
      expect(frames.size).toBeGreaterThanOrEqual(2);
      for (const callback of frames.values()) callback(16);
      expect(document.activeElement).toBe(field);
      fireEvent.click(screen.getByRole("button", { name: "返回任务" }));
      expect(document.activeElement).toBe(trigger);
    } finally {
      request.mockRestore();
      cancel.mockRestore();
    }
  });

  it("子元素 autoFocus 的输入框保持光标，不被面板抢走", async () => {
    render(
      <Harness>
        <input aria-label="新名称" autoFocus defaultValue="旧名称" />
      </Harness>,
    );
    fireEvent.click(screen.getByText("打开"));
    const input = await screen.findByLabelText("新名称");
    // 聚焦陷阱在下一帧（rAF）才移动焦点，必须等它执行完再断言。
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(input);
  });

  it("子元素 data-autofocus 仍优先于面板", async () => {
    render(
      <Harness>
        <label>
          名称
          <input data-autofocus defaultValue="x" />
        </label>
      </Harness>,
    );
    fireEvent.click(screen.getByText("打开"));
    const input = await screen.findByDisplayValue("x");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(input);
  });

  it("没有 autofocus 目标时回落到对话框面板（保持既有行为）", async () => {
    render(
      <Harness>
        <p>只有说明文字</p>
      </Harness>,
    );
    fireEvent.click(screen.getByText("打开"));
    const panel = await screen.findByRole("dialog");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(document.activeElement).toBe(panel);
  });
});
