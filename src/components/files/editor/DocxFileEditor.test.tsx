/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useLocaleStore } from "../../../i18n";
import type { EditorHandle } from "./FileEditorDialog";
import DocxFileEditor from "./DocxFileEditor";

const engine = vi.hoisted(() => ({ save: vi.fn(), snapshot: vi.fn(), on: vi.fn(), mounts: vi.fn() }));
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
});
