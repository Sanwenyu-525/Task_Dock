/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useLocaleStore } from "../../../i18n";
import type { EditorHandle } from "./FileEditorDialog";
import DocxFileEditor from "./DocxFileEditor";

const engine = vi.hoisted(() => ({
  save: vi.fn(), snapshot: vi.fn(), on: vi.fn(), mounts: vi.fn(),
  zoom: {
    zoom: 0.75, isFit: true, zoomIn: vi.fn(), zoomOut: vi.fn(), auto: vi.fn(),
    canZoomIn: true, canZoomOut: true,
  },
}));
vi.mock("@docx-editor.dev/react", async () => {
  const React = await import("react");
  function Root({ document: bytes, onReady, onChange, children }: {
    document: Uint8Array; onReady: (editor: unknown) => void;
    onChange: (change: { revision: number; source?: "load" }) => void; children: ReactNode;
  }) {
    React.useEffect(() => { engine.mounts(bytes); onReady(engine); onChange({ revision: 0, source: "load" }); }, [bytes]);
    return <div><button onClick={() => onChange({ revision: 1 })}>修改 DOCX</button>{children}</div>;
  }
  return {
    useTranslation: () => ({ t: (key: string) => key }),
    useZoom: () => engine.zoom,
    LocaleProvider: ({ children }: { children: ReactNode }) => children,
    DocxEditor: {
      Root, Toolbar: ({ onSave }: { onSave: () => void }) => <button onClick={onSave}>引擎保存</button>,
      HorizontalRuler: () => null, Content: () => <div>本地 DOCX 正文</div>, Loading: () => null,
      Viewport: ({ children }: { children: ReactNode }) => <div>{children}</div>,
    },
  };
});

beforeEach(() => {
  vi.resetAllMocks();
  engine.snapshot.mockReturnValue({ isLoading: false, isOpening: false, editable: true, parseError: null });
  engine.on.mockReturnValue(vi.fn());
  engine.save.mockResolvedValue(new Uint8Array([80, 75, 3, 4, 1]).buffer);
  Object.assign(engine.zoom, { zoom: 0.75, isFit: true, canZoomIn: true, canZoomOut: true });
});
afterEach(() => { cleanup(); useLocaleStore.setState({ locale: "zh-CN" }); });

describe("EigenPal DOCX 文件适配器", () => {
  it("用完整字节打开；初次 load 不标脏，保存取引擎序列化字节，切换语言不重建文档", async () => {
    let handle: EditorHandle | null = null;
    const changed = vi.fn();
    const save = vi.fn();
    const failure = vi.fn();
    render(<DocxFileEditor bytes={new Uint8Array([80, 75, 3, 4])} path="D:\\中文.docx" readOnly={false}
      onReady={(value) => { handle = value; }} onChange={changed} onError={failure} onSave={save} />);
    await waitFor(() => expect(handle).not.toBeNull());
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "修改 DOCX" }));
    expect(changed).toHaveBeenCalledTimes(1);
    expect(await handle!.getBytes()).toEqual(new Uint8Array([80, 75, 3, 4, 1]));
    fireEvent.click(screen.getByRole("button", { name: "引擎保存" }));
    expect(save).toHaveBeenCalledTimes(1);
    act(() => useLocaleStore.setState({ locale: "en-US" }));
    await waitFor(() => expect(screen.getByText("本地 DOCX 正文")).toBeTruthy());
    expect(screen.getByRole("group", { name: "Page zoom" }).textContent).toContain("75%");
    expect(engine.mounts).toHaveBeenCalledTimes(1);
    expect(failure).not.toHaveBeenCalled();
  });

  it("解析失败不暴露保存句柄，卸载移除引擎订阅", async () => {
    engine.snapshot.mockReturnValue({ isLoading: false, editable: false, parseError: "bad zip" });
    const unsubscribe = vi.fn();
    engine.on.mockReturnValue(unsubscribe);
    const ready = vi.fn();
    const failure = vi.fn();
    const { unmount } = render(<DocxFileEditor bytes={new Uint8Array([1])} path="D:\\损坏.docx" readOnly={false}
      onReady={ready} onChange={vi.fn()} onError={failure} onSave={vi.fn()} />);
    await waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
    expect(ready).not.toHaveBeenCalled();
    expect(engine.save).not.toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(3);
  });

  it("显示引擎实际缩放，按钮只驱动视图并可恢复适应宽度，不标脏或保存", async () => {
    const changed = vi.fn();
    const save = vi.fn();
    const props = {
      bytes: new Uint8Array([80, 75, 3, 4]), path: "D:\\缩放.docx", readOnly: false,
      onReady: vi.fn(), onChange: changed, onError: vi.fn(), onSave: save,
    };
    const { rerender } = render(<DocxFileEditor {...props} />);
    await waitFor(() => expect(screen.getByRole("group", { name: "页面缩放" })).toBeTruthy());
    expect(screen.getByText("75%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "适应宽度" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(engine.zoom.zoomIn).toHaveBeenCalledTimes(1);

    Object.assign(engine.zoom, { zoom: 1.25, isFit: false });
    rerender(<DocxFileEditor {...props} />);
    expect(screen.getByText("125%")).toBeTruthy();
    expect(screen.getByRole("button", { name: "适应宽度" }).getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "缩小" }));
    expect(engine.zoom.zoomOut).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "适应宽度" }));
    expect(engine.zoom.auto).toHaveBeenCalledTimes(1);

    Object.assign(engine.zoom, { zoom: 0.75, isFit: true });
    rerender(<DocxFileEditor {...props} />);
    expect(screen.getByText("75%")).toBeTruthy();
    expect(changed).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
    expect(engine.save).not.toHaveBeenCalled();
    expect(engine.mounts).toHaveBeenCalledTimes(1);
  });

  it("只读文档仍可缩放，并沿用引擎提供的缩放边界", async () => {
    const props = {
      bytes: new Uint8Array([80, 75, 3, 4]), path: "D:\\只读.docx", readOnly: true,
      onReady: vi.fn(), onChange: vi.fn(), onError: vi.fn(), onSave: vi.fn(),
    };
    engine.zoom.canZoomOut = false;
    const { rerender } = render(<DocxFileEditor {...props} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "缩小" })).toBeTruthy());
    expect((screen.getByRole("button", { name: "缩小" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(engine.zoom.zoomIn).toHaveBeenCalledTimes(1);

    Object.assign(engine.zoom, { canZoomOut: true, canZoomIn: false });
    rerender(<DocxFileEditor {...props} />);
    expect((screen.getByRole("button", { name: "放大" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "缩小" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "缩小" }));
    expect(engine.zoom.zoomOut).toHaveBeenCalledTimes(1);
    expect(props.onChange).not.toHaveBeenCalled();
  });
});
