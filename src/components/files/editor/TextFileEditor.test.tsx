/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import TextFileEditor from "./TextFileEditor";
import type { EditorHandle } from "./FileEditorDialog";
import { decodeEditableText } from "./textEncoding";
import { useLocaleStore } from "../../../i18n";

// jsdom 不提供文字布局；仅补齐 CodeMirror 的测量入口，本套件不验证视觉坐标。
const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
beforeAll(() => Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] }));
afterAll(() => {
  if (originalRects) Object.defineProperty(Range.prototype, "getClientRects", originalRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
});
afterEach(() => { cleanup(); useLocaleStore.setState({ locale: "zh-CN" }); });

describe("CodeMirror 文本文件编辑适配器", () => {
  it("实际编辑内容经完整编码保存，保留中文、BOM 和 CRLF；卸载销毁实例", async () => {
    let handle: EditorHandle | null = null;
    const changed = vi.fn();
    const failure = vi.fn();
    const initial = new TextEncoder().encode("\uFEFF第一行\r\n第二行\r\n");
    const { unmount } = render(<TextFileEditor bytes={initial} path="D:\\文本.txt" readOnly={false}
      onReady={(value) => { handle = value; }} onChange={changed} onError={failure} />);
    await waitFor(() => expect(handle).not.toBeNull());
    const content = screen.getByLabelText("文本编辑区域");
    const view = EditorView.findFromDOM(content)!;
    const destroy = vi.spyOn(view, "destroy");
    act(() => view.dispatch({ changes: { from: 0, to: 3, insert: "修改😀" } }));
    const saved = decodeEditableText(await handle!.getBytes());
    expect(saved.raw).toBe("修改😀\r\n第二行\r\n");
    expect(saved.encoding).toBe("UTF-8 BOM");
    expect(changed).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
    act(() => useLocaleStore.setState({ locale: "en-US" }));
    expect(screen.getByLabelText("Text editing area")).toBe(content);
    expect(decodeEditableText(await handle!.getBytes()).raw).toBe(saved.raw);
    unmount();
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it("混合换行编辑后撤销到原始内容，恢复原始逐行换行字节", async () => {
    let handle: EditorHandle | null = null;
    const initial = new TextEncoder().encode("一\r\n二\r\n三\n四");
    render(<TextFileEditor bytes={initial} path="D:\\文本.txt" readOnly={false}
      onReady={(value) => { handle = value; }} onChange={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(handle).not.toBeNull());
    const view = EditorView.findFromDOM(screen.getByLabelText("文本编辑区域"))!;
    act(() => view.dispatch({ changes: { from: 5, to: 6, insert: "" } }));
    act(() => { undo(view); });
    expect(await handle!.getBytes()).toEqual(initial);
  });

  it("损坏编码不创建可编辑视图，也不产生可保存的有损文本", async () => {
    const ready = vi.fn();
    const failure = vi.fn();
    render(<TextFileEditor bytes={new Uint8Array([0xe4, 0xb8])} path="D:\\文本.txt" readOnly={false}
      onReady={ready} onChange={vi.fn()} onError={failure} />);
    await waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
    expect(ready).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("文本编辑区域")).toBeNull();
  });
});
