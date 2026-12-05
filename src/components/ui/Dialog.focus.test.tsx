/**
 * @vitest-environment jsdom
 *
 * 对话框焦点优先级：子元素 autoFocus / data-autofocus 优先，都没有时回落到面板。
 * 回归背景：文件工作区「重命名」弹窗打开后焦点停在面板上，输入框拿不到光标。
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
