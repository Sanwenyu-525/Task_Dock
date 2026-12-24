/**
 * @vitest-environment jsdom
 */
//! 共享内核 usePasteFilesShortcut 契约：键位守卫复用 pasteShortcut、读取结果分发、禁用/忙碌/可编辑目标。

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const readFiles = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/filesWorkspace/clipboardPaste", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/filesWorkspace/clipboardPaste")>();
  return { ...actual, readSystemClipboardFiles: (...a: unknown[]) => readFiles(...a) };
});

import { renderHook } from "@testing-library/react";
import { usePasteFilesShortcut } from "./usePasteFilesShortcut";

function pressV(init: KeyboardEventInit = {}, target: EventTarget = window): KeyboardEvent {
  const ev = new KeyboardEvent("keydown", {
    key: "v",
    ctrlKey: true,
    cancelable: true,
    bubbles: true,
    ...init,
  });
  target.dispatchEvent(ev);
  return ev;
}

beforeEach(() => {
  readFiles.mockReset();
  cleanup();
});

afterEach(() => {
  cleanup();
});

describe("usePasteFilesShortcut", () => {
  it("Ctrl+V 读取到文件 → 调 onFiles 并拦截默认行为", async () => {
    readFiles.mockResolvedValue({ sequence: 1, files: ["C:\\a\\x.txt"] });
    const onFiles = vi.fn();
    renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles }));
    const ev = pressV();
    expect(ev.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(onFiles).toHaveBeenCalledWith(["C:\\a\\x.txt"]));
  });

  it("剪贴板非文件 → onNoFiles，不调用 onFiles", async () => {
    readFiles.mockResolvedValue(null);
    const onFiles = vi.fn();
    const onNoFiles = vi.fn();
    renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles, onNoFiles }));
    pressV();
    await vi.waitFor(() => expect(onNoFiles).toHaveBeenCalledTimes(1));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("读取异常 → onReadError（不假装成功）", async () => {
    readFiles.mockRejectedValue(new Error("busy"));
    const onFiles = vi.fn();
    const onReadError = vi.fn();
    renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles, onReadError }));
    pressV();
    await vi.waitFor(() => expect(onReadError).toHaveBeenCalledTimes(1));
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("enabled=false / busy：不读取剪贴板、不拦截默认行为", () => {
    const onFiles = vi.fn();
    const { rerender } = renderHook(
      ({ enabled, busy }) => usePasteFilesShortcut({ enabled, busy, onFiles }),
      { initialProps: { enabled: false, busy: false } },
    );
    expect(pressV().defaultPrevented).toBe(false);
    rerender({ enabled: true, busy: true });
    expect(pressV().defaultPrevented).toBe(false);
    expect(readFiles).not.toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it("非 Ctrl+V（Shift+Ctrl+V / 纯 v）不触发、不拦截", () => {
    const onFiles = vi.fn();
    renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles }));
    expect(pressV({ shiftKey: true }).defaultPrevented).toBe(false);
    expect(pressV({ ctrlKey: false }).defaultPrevented).toBe(false);
    expect(readFiles).not.toHaveBeenCalled();
  });

  it("可编辑目标（输入框）内 Ctrl+V 放行给系统粘贴", () => {
    const onFiles = vi.fn();
    const { getByTestId } = render(<input data-testid="edit" defaultValue="abc" />);
    renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles }));
    const input = getByTestId("edit");
    const ev = pressV({}, input);
    expect(ev.defaultPrevented).toBe(false);
    expect(readFiles).not.toHaveBeenCalled();
  });

  it("卸载后移除监听", async () => {
    readFiles.mockResolvedValue({ sequence: 1, files: ["C:\\a"] });
    const onFiles = vi.fn();
    const { unmount } = renderHook(() => usePasteFilesShortcut({ enabled: true, onFiles }));
    unmount();
    pressV();
    await Promise.resolve();
    expect(onFiles).not.toHaveBeenCalled();
  });
});