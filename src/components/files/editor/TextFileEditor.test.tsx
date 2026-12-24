/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import TextFileEditor from "./TextFileEditor";
import type { EditorHandle } from "./FileEditorDialog";
import { decodeEditableText } from "./textEncoding";
import { useLocaleStore } from "../../../i18n";
import editorCss from "./editor.css?raw";

// jsdom 不提供文字布局；仅补齐 CodeMirror 的测量入口，本套件不验证视觉坐标。
const originalRects = Object.getOwnPropertyDescriptor(Range.prototype, "getClientRects");
beforeAll(() => Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] }));
afterAll(() => {
  if (originalRects) Object.defineProperty(Range.prototype, "getClientRects", originalRects);
  else Reflect.deleteProperty(Range.prototype, "getClientRects");
});
afterEach(() => { cleanup(); useLocaleStore.setState({ locale: "zh-CN" }); });

describe("CodeMirror 文本文件编辑适配器", () => {
  it("空白提示不会写入文档，输入或清空时随正文切换", async () => {
    let handle: EditorHandle | null = null;
    const changed = vi.fn();
    render(<TextFileEditor bytes={new Uint8Array()} path="D:\\空文件.txt" readOnly={false}
      onReady={(value) => { handle = value; }} onChange={changed} onError={vi.fn()} />);
    await waitFor(() => expect(handle).not.toBeNull());
    expect(screen.getByText("在此输入内容")).toBeTruthy();
    expect((await handle!.getBytes()).byteLength).toBe(0);
    expect(changed).not.toHaveBeenCalled();
    const view = EditorView.findFromDOM(screen.getByLabelText("文本编辑区域"))!;
    act(() => useLocaleStore.setState({ locale: "en-US" }));
    expect(screen.getByText("Enter content here")).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
    act(() => view.dispatch({ changes: { from: 0, insert: "正文" } }));
    expect(screen.queryByText("Enter content here")).toBeNull();
    expect(Array.from(await handle!.getBytes())).toEqual(Array.from(new TextEncoder().encode("正文")));
    act(() => view.dispatch({ changes: { from: 0, to: 2 } }));
    expect(screen.getByText("Enter content here")).toBeTruthy();
    expect((await handle!.getBytes()).byteLength).toBe(0);
  });

  it("只读空文件不提示输入", async () => {
    const ready = vi.fn();
    render(<TextFileEditor bytes={new Uint8Array()} path="D:\\空文件.txt" readOnly={true}
      onReady={ready} onChange={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(screen.queryByText("在此输入内容")).toBeNull();
  });

  it("浏览时不自动聚焦正文，用户仍可主动进入编辑", async () => {
    const ready = vi.fn();
    render(<TextFileEditor bytes={new TextEncoder().encode("正文")} path="D:\\文本.txt" readOnly={false}
      autoFocus={false} onReady={ready} onChange={vi.fn()} onError={vi.fn()} />);
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    const content = screen.getByLabelText("文本编辑区域");
    expect(document.activeElement).not.toBe(content);
    act(() => content.focus());
    expect(EditorView.findFromDOM(content)!.hasFocus).toBe(true);
  });

  it("异步加载期间焦点已经移动到其他控件时不抢回正文", async () => {
    const ready = vi.fn();
    render(<><button type="button">其他操作</button>
      <TextFileEditor bytes={new TextEncoder().encode("正文")} path="D:\\文本.txt" readOnly={false}
        onReady={ready} onChange={vi.fn()} onError={vi.fn()} /></>);
    const button = screen.getByRole("button", { name: "其他操作" });
    act(() => button.focus());
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(button);
  });

  it("首次打开兼容 Dialog 默认聚焦面板和仍停在入口的焦点", async () => {
    const ready = vi.fn();
    const entry = render(<button type="button">编辑入口</button>);
    act(() => screen.getByRole("button", { name: "编辑入口" }).focus());
    const view = render(<div role="dialog" tabIndex={-1}>
      <TextFileEditor bytes={new TextEncoder().encode("正文")} path="D:\\文本.txt" readOnly={false}
        onReady={ready} onChange={vi.fn()} onError={vi.fn()} /></div>);
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(screen.getByLabelText("文本编辑区域"));
    view.unmount();
    ready.mockClear();
    render(<div role="dialog" tabIndex={-1}>
      <TextFileEditor bytes={new TextEncoder().encode("正文")} path="D:\\文本.txt" readOnly={false}
        onReady={ready} onChange={vi.fn()} onError={vi.fn()} /></div>);
    act(() => screen.getByRole("dialog").focus());
    await waitFor(() => expect(ready).toHaveBeenCalledOnce());
    expect(document.activeElement).toBe(screen.getByLabelText("文本编辑区域"));
    entry.unmount();
  });

  it("从实际 CSS 字号开始，按钮与 Ctrl 滚轮共用范围且保留视图、焦点、选区和保存字节", async () => {
    // 用不同于默认 14px 的真实规则确认适配器读取 computed style，没有写死初始字号。
    const style = document.createElement("style");
    style.textContent = ".fw-text-editor-mount .cm-editor { font-size: 17px; }";
    document.head.append(style);
    try {
      let handle: EditorHandle | null = null;
      const ready = vi.fn((value: EditorHandle) => { handle = value; });
      const changed = vi.fn();
      const initial = new TextEncoder().encode("\uFEFF第一行\r\n第二行\r\n");
      render(<TextFileEditor bytes={initial} path="D:\\文本.txt" readOnly={false}
        onReady={ready} onChange={changed} onError={vi.fn()} />);
      await waitFor(() => expect(handle).not.toBeNull());
      const content = screen.getByLabelText("文本编辑区域");
      const view = EditorView.findFromDOM(content)!;
      const destroy = vi.spyOn(view, "destroy");
      const larger = screen.getByRole<HTMLButtonElement>("button", { name: "增大字号" });
      expect(screen.getByText("17")).toBeTruthy();
      expect(view.dom.style.fontSize).toBe("");
      act(() => view.dispatch({ selection: { anchor: 1, head: 3 } }));
      expect(document.activeElement).toBe(content);
      expect(fireEvent.mouseDown(larger)).toBe(false);
      fireEvent.click(larger);
      expect(view.dom.style.fontSize).toBe("18px");
      act(() => {
        fireEvent.wheel(view.scrollDOM, { deltaY: -100, ctrlKey: true });
        fireEvent.wheel(view.scrollDOM, { deltaY: -100, ctrlKey: true });
      });
      expect(view.dom.style.fontSize).toBe("20px");
      expect(larger.disabled).toBe(true);
      expect(fireEvent.wheel(view.scrollDOM, { deltaY: -100 })).toBe(true);
      expect(view.dom.style.fontSize).toBe("20px");
      act(() => {
        for (let index = 0; index < 12; index++) {
          expect(fireEvent.wheel(view.scrollDOM, { deltaY: 100, ctrlKey: true })).toBe(false);
        }
      });
      expect(view.dom.style.fontSize).toBe("11px");
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "减小字号" }).disabled).toBe(true);
      expect(EditorView.findFromDOM(content)).toBe(view);
      expect(view.state.selection.main.anchor).toBe(1);
      expect(view.state.selection.main.head).toBe(3);
      expect(document.activeElement).toBe(content);
      expect(Array.from(await handle!.getBytes())).toEqual(Array.from(initial));
      expect(changed).not.toHaveBeenCalled();
      expect(ready).toHaveBeenCalledTimes(1);
      expect(destroy).not.toHaveBeenCalled();
    } finally {
      style.remove();
    }
  });

  it("缩放后的内容编辑与撤销仍保留原始编码和混合换行", async () => {
    const style = document.createElement("style");
    style.textContent = ".fw-text-editor-mount .cm-editor { font-size: 14px; }";
    document.head.append(style);
    try {
      let handle: EditorHandle | null = null;
      const initial = new TextEncoder().encode("一\r\n二\r\n三\n四");
      render(<TextFileEditor bytes={initial} path="D:\\文本.txt" readOnly={false}
        onReady={(value) => { handle = value; }} onChange={vi.fn()} onError={vi.fn()} />);
      await waitFor(() => expect(handle).not.toBeNull());
      const view = EditorView.findFromDOM(screen.getByLabelText("文本编辑区域"))!;
      act(() => view.dispatch({ changes: { from: 5, to: 6, insert: "" } }));
      fireEvent.click(screen.getByRole("button", { name: "增大字号" }));
      expect(view.dom.style.fontSize).toBe("15px");
      act(() => { undo(view); });
      expect(await handle!.getBytes()).toEqual(initial);
    } finally {
      style.remove();
    }
  });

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

  it("CSS 契约：有选区时当前行不铺不透明底色，选区色压过 CodeMirror 默认规则", () => {
    // 选区层在正文下方；当前行不透明底色会让光标所在的选区首行/末行看起来没选中。
    expect(editorCss).toMatch(
      /\.fw-text-editor-mount \.cm-editor:has\(\.cm-selectionLayer \.cm-selectionBackground\) \.cm-activeLine \{\s*background: transparent;\s*\}/,
    );
    // CodeMirror 基础主题的选中态选择器带主题类，优先级高于普通双类规则，必须显式压过。
    expect(editorCss).toMatch(
      /\.fw-text-editor-mount \.cm-editor\.cm-focused > \.cm-scroller > \.cm-selectionLayer \.cm-selectionBackground[\s\S]{0,160}background: var\(--color-bg-selected\);/,
    );
  });

  it("CSS 契约：编辑文件弹窗四周留白由遮罩固定内边距决定，不随视口宽高分别缩放", () => {
    expect(editorCss).toMatch(/\.fw-editor-mask \{\s*padding: var\(--space-6\);\s*\}/);
    expect(editorCss).toMatch(
      /\.fw-editor-dialog\.ui-dialog \{\s*width: 100%;\s*max-width: none;\s*height: 100%;\s*max-height: 100%;/,
    );
    expect(editorCss).not.toMatch(/\b(?:96vw|92vh|96vh)\b/);
    expect(editorCss).toMatch(/@media \(max-width: 960px\) \{\s*\.fw-editor-mask \{[^}]*padding: var\(--space-4\);/);
  });
});
