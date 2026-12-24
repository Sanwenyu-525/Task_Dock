// @vitest-environment jsdom
//! 完整面板标题栏的「收为胶囊」入口（2026-12-15 用户反馈）。
//!
//! 契约：
//! - 入口在标题栏、带文字与可访问名，不再依赖「认得出那枚窗口控制图标」；
//! - 点击请求胶囊落位，成功后最小化本窗口让位（不关闭，正文与编辑态都保留）；
//! - 失败保留真实原因（tooltip + toast），按钮恢复可点，不最小化；
//! - 在途禁用并去重，绝不重复请求。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import WorkbenchCapsuleButton from "./WorkbenchCapsuleButton";
import { useUiStore } from "../store/useUiStore";

function fakeWindow() {
  return {
    minimize: vi.fn(async () => {}),
    label: () => "workspace",
  };
}

beforeEach(() => {
  useUiStore.getState().dismissToast?.();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("WorkbenchCapsuleButton · 标题栏入口", () => {
  it("只有图标：与标题栏其余图标按钮同一语言，语义走 aria-label + tooltip", () => {
    render(<WorkbenchCapsuleButton window={fakeWindow()} onDock={async () => {}} />);
    const button = screen.getByRole("button", { name: "收为胶囊" });
    // 无文字、无描边底色：复用 `.wb-icon-btn`（透明 30px 方块 + 悬停底）。
    expect(button.className).toContain("wb-icon-btn");
    expect(button.className).not.toContain("wb-mode-btn");
    expect(button.textContent).toBe("");
    // 图标是自绘的横向胶囊（圆角条 + 中缝），不是斜放药丸。
    const svg = button.querySelector("svg");
    expect(svg).toBeTruthy();
    expect(svg?.querySelector("rect")).toBeTruthy();
    expect(svg?.querySelector("path")).toBeTruthy();
    expect(button.getAttribute("data-tip")).toBe("把工作台收成屏幕边缘的胶囊，本窗口最小化让位");
    expect(button.hasAttribute("data-tauri-drag-region")).toBe(true);
  });

  it("点击：请求胶囊落位，成功后最小化本窗口让位并恢复可点", async () => {
    const win = fakeWindow();
    const onDock = vi.fn(async () => {});
    render(<WorkbenchCapsuleButton window={win} onDock={onDock} />);

    const button = screen.getByRole("button", { name: "收为胶囊" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);

    await act(async () => {
      fireEvent.click(button);
    });

    expect(onDock).toHaveBeenCalledTimes(1);
    // 让位而不是关闭：胶囊贴边后工作台随时可从任务栏/托盘还原。
    expect(win.minimize).toHaveBeenCalledTimes(1);
    expect(button.disabled).toBe(false);
  });

  it("失败：不最小化，tooltip 与 toast 都带后端原文，按钮恢复可点", async () => {
    const win = fakeWindow();
    const toast = vi.spyOn(useUiStore.getState(), "showToast").mockImplementation(() => {});
    const onDock = vi.fn(async () => {
      throw new Error("胶囊宿主尚未就绪");
    });
    render(<WorkbenchCapsuleButton window={win} onDock={onDock} />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收为胶囊" }));
    });

    const button = screen.getByRole("button", { name: "收为胶囊" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("data-tip")).toContain("胶囊宿主尚未就绪");
    expect(toast).toHaveBeenCalledWith("收为胶囊失败：胶囊宿主尚未就绪", { kind: "error" });
    expect(win.minimize).not.toHaveBeenCalled();
  });

  it("在途期间禁用，同一 tick 的重复点击不会重复请求", async () => {
    let resolveDock: (() => void) | null = null;
    const onDock = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveDock = resolve;
        }),
    );
    render(<WorkbenchCapsuleButton window={fakeWindow()} onDock={onDock} />);

    const button = screen.getByRole("button", { name: "收为胶囊" }) as HTMLButtonElement;
    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    fireEvent.click(button);
    expect(onDock).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveDock?.();
      await Promise.resolve();
    });
    expect(button.disabled).toBe(false);
  });

  it("非 Tauri 环境（无窗口替身）仍可点击，只发胶囊请求", async () => {
    const onDock = vi.fn(async () => {});
    render(<WorkbenchCapsuleButton window={null} onDock={onDock} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "收为胶囊" }));
    });
    expect(onDock).toHaveBeenCalledTimes(1);
  });
});