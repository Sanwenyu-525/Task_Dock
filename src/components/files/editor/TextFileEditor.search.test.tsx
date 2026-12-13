/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { searchPanelOpen } from "@codemirror/search";
import { readEditorFile, saveEditorFile } from "../../../lib/bridge";
import { hasOverlay, resetOverlayStack } from "../../../lib/overlayStack";
import { useLocaleStore } from "../../../i18n";
import FileEditorDialog, { type EditorHandle } from "./FileEditorDialog";
import TextFileEditor from "./TextFileEditor";

vi.mock("../../../lib/bridge", () => ({ readEditorFile: vi.fn(), saveEditorFile: vi.fn() }));

// jsdom 只补齐 CodeMirror 测量入口；视觉和原生键盘链路由桌面验收覆盖。
const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
beforeAll(() => Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] }));
afterAll(() => {
  if (originalRects) Object.defineProperty(Range.prototype, "getClientRects", originalRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
});
beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(readEditorFile).mockResolvedValue({
    path: "D:\\test\\文本.txt", kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: false,
  });
});
afterEach(() => { cleanup(); resetOverlayStack(); useLocaleStore.setState({ locale: "zh-CN" }); });

describe("CodeMirror 查找入口与对话框 Escape 协作", () => {
  it("可见查找入口打开原生搜索面板，命中、替换和 Ctrl+F 仍操作同一编辑实例", async () => {
    let handle: EditorHandle | null = null;
    const changed = vi.fn();
    render(<TextFileEditor bytes={new TextEncoder().encode("alpha beta alpha")} path="D:\\文本.txt" readOnly={false}
      onReady={(value) => { handle = value; }} onChange={changed} onError={vi.fn()} />);
    await waitFor(() => expect(handle).not.toBeNull());
    const content = screen.getByLabelText("文本编辑区域");
    const view = EditorView.findFromDOM(content)!;
    const find = screen.getByRole("button", { name: "查找" });
    expect(find.getAttribute("aria-expanded")).toBe("false");
    expect(find.textContent?.trim()).toBe("");
    expect(find.classList.contains("fw-icon-btn")).toBe(true);
    expect(find.getAttribute("data-tip")).toBe("查找 · Ctrl+F");
    expect(find.getAttribute("aria-keyshortcuts")).toBe("Control+F");
    fireEvent.click(find);
    expect(find.getAttribute("aria-expanded")).toBe("true");
    const search = screen.getByRole("textbox", { name: "查找" });
    fireEvent.change(search, { target: { value: "alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "下一个" }));
    const { from, to } = view.state.selection.main;
    expect(view.state.doc.sliceString(from, to)).toBe("alpha");
    fireEvent.change(screen.getByRole("textbox", { name: "替换" }), { target: { value: "替换" } });
    fireEvent.click(screen.getByRole("button", { name: "全部替换" }));
    expect(new TextDecoder().decode(await handle!.getBytes())).toBe("替换 beta 替换");
    expect(changed).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(find.getAttribute("aria-expanded")).toBe("false");
    expect(hasOverlay("sublayer")).toBe(false);
    fireEvent.keyDown(content, { key: "f", code: "KeyF", ctrlKey: true });
    expect(screen.getByRole("textbox", { name: "查找" })).toBeTruthy();
    expect(find.getAttribute("aria-expanded")).toBe("true");
    expect(EditorView.findFromDOM(content)).toBe(view);
  });

  it("未保存草稿查找时，首次 Escape 只关查找，下一次才显示原有离开保护", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={{ requestId: "search-dirty", path: "D:\\test\\文本.txt", kind: "text" }} onClose={close} />);
    const content = await screen.findByLabelText("文本编辑区域");
    const view = EditorView.findFromDOM(content)!;
    act(() => view.dispatch({ changes: { from: view.state.doc.length, insert: " 草稿" } }));
    fireEvent.keyDown(content, { key: "f", code: "KeyF", ctrlKey: true });
    const search = screen.getByRole("textbox", { name: "查找" });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "查找" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "未保存的更改" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "编辑文件 文本.txt" })).toBeTruthy();
    expect(document.activeElement).toBe(content);
    expect(EditorView.findFromDOM(content)).toBe(view);
    expect(view.state.doc.toString()).toBe("原文 草稿");
    expect(close).not.toHaveBeenCalled();
    expect(saveEditorFile).not.toHaveBeenCalled();
    fireEvent.keyDown(content, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "未保存的更改" })).toBeTruthy();
    fireEvent.click(within(screen.getByRole("dialog", { name: "未保存的更改" })).getByRole("button", { name: "关闭" }));
    expect(EditorView.findFromDOM(content)).toBe(view);
    expect(view.state.doc.toString()).toBe("原文 草稿");
    expect(close).not.toHaveBeenCalled();
  });

  it("查找之上弹出未保存确认时，Escape 先关确认，仍保留查找和草稿", async () => {
    render(<FileEditorDialog request={{ requestId: "search-guard", path: "D:\\test\\文本.txt", kind: "text" }} onClose={vi.fn()} />);
    const content = await screen.findByLabelText("文本编辑区域");
    const view = EditorView.findFromDOM(content)!;
    act(() => view.dispatch({ changes: { from: 0, insert: "草稿 " } }));
    fireEvent.keyDown(content, { key: "f", code: "KeyF", ctrlKey: true });
    const dialog = screen.getByRole("dialog", { name: "编辑文件 文本.txt" });
    fireEvent.click(within(dialog).getAllByRole("button", { name: "关闭" })[0]);
    const guard = screen.getByRole("dialog", { name: "未保存的更改" });
    fireEvent.keyDown(guard, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "未保存的更改" })).toBeNull();
    expect(searchPanelOpen(view.state)).toBe(true);
    expect(view.state.doc.toString()).toBe("草稿 原文");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "查找" }), { key: "Escape" });
    expect(searchPanelOpen(view.state)).toBe(false);
    expect(screen.queryByRole("dialog", { name: "未保存的更改" })).toBeNull();
  });

  it("卸载打开查找的编辑器时释放子弹层，避免遗留 Escape 所有权", async () => {
    const ready = vi.fn();
    const { unmount } = render(<TextFileEditor bytes={new TextEncoder().encode("正文")} path="D:\\文本.txt" readOnly={false}
      onReady={ready} onChange={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    fireEvent.keyDown(screen.getByLabelText("文本编辑区域"), { key: "f", code: "KeyF", ctrlKey: true });
    expect(hasOverlay("sublayer")).toBe(true);
    unmount();
    expect(hasOverlay("sublayer")).toBe(false);
  });
});
