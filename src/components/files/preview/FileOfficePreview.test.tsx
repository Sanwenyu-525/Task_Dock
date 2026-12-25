/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OfficePreviewOptions, OfficePreviewPosition, OfficePreviewSession } from "../../../lib/filesWorkspace/officePreview";

const mocks = vi.hoisted(() => ({ read: vi.fn(), mount: vi.fn(), text: vi.fn(), isRtf: vi.fn() }));
vi.mock("../../../lib/bridge", () => ({ fsReadBinary: mocks.read }));
vi.mock("../../../lib/filesWorkspace/officePreview", async (original) => ({
  ...await original<typeof import("../../../lib/filesWorkspace/officePreview")>(),
  mountOfficePreview: mocks.mount,
}));
vi.mock("../../../lib/filesWorkspace/officePreviewText", () => ({
  readOfficePreviewText: mocks.text, isRtfPreview: mocks.isRtf,
}));
vi.mock("../../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key }),
}));

import FileOfficePreview from "./FileOfficePreview";
import { OFFICE_PREVIEW_MAX_BYTES } from "../../../lib/filesWorkspace/officePreview";

const base = { path: "D:\\a\\notes.docx", name: "notes.docx", size: 3 };
const binary = { path: base.path, size: 3, base64: btoa("abc"), mime: "application/octet-stream", truncated: false };
let position: OfficePreviewPosition;
let options: OfficePreviewOptions;
let session: OfficePreviewSession;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function ready() {
  await screen.findByText("fw.preview.office.readOnly");
}

beforeEach(() => {
  vi.clearAllMocks();
  position = { index: 0, total: 3, label: "1", kind: "page", layoutComplete: true };
  session = {
    destroy: vi.fn(), resize: vi.fn(), getPosition: () => position,
    goTo: vi.fn(async (index) => {
      position = { ...position, index };
      options.onPositionChange?.(position);
    }),
  };
  mocks.read.mockReset().mockResolvedValue(binary);
  mocks.mount.mockReset().mockImplementation(async (_host, _bytes, _ext, nextOptions) => {
    options = nextOptions;
    return session;
  });
  mocks.text.mockReset().mockResolvedValue({ text: "第一段\n\n第二段", truncated: false });
  mocks.isRtf.mockReset().mockReturnValue(false);
});
afterEach(cleanup);

describe("Office 原版式预览与只读导航", () => {
  it("只读取一次有界二进制，页码跳转不重新读文件，关闭销毁会话", async () => {
    const view = render(<FileOfficePreview {...base} />);
    await ready();
    expect(mocks.read).toHaveBeenCalledWith(base.path, OFFICE_PREVIEW_MAX_BYTES);
    expect(mocks.mount.mock.calls[0][1]).toEqual(new Uint8Array([97, 98, 99]));
    expect(mocks.mount.mock.calls[0][2]).toBe("docx");
    expect(screen.getByLabelText("fw.preview.office.previous").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByLabelText("fw.preview.office.next"));
    await waitFor(() => expect(session.goTo).toHaveBeenCalledWith(1));
    const input = screen.getByLabelText("fw.preview.office.pageInput");
    fireEvent.change(input, { target: { value: "999" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(session.goTo).toHaveBeenLastCalledWith(2));
    expect(screen.getByLabelText("fw.preview.office.next").hasAttribute("disabled")).toBe(true);
    expect(mocks.read).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(options.signal?.aborted).toBe(true);
    expect(session.destroy).toHaveBeenCalledTimes(1);
  });

  it("工作表显示当前名称与专属导航，不把工作表误称为页码", async () => {
    position = { ...position, kind: "sheet", label: "本月收入", names: ["本月收入", "支出", "汇总"] };
    render(<FileOfficePreview {...base} name="book.xlsx" />);
    await ready();
    expect(screen.getByText("本月收入")).toBeTruthy();
    expect(screen.getByLabelText("fw.preview.office.sheetInput")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("fw.preview.office.nextSheet"));
    await waitFor(() => expect(session.goTo).toHaveBeenCalledWith(1));
  });

  it("渐进排版与部分解析失败分别提示", async () => {
    position = { ...position, layoutComplete: false };
    render(<FileOfficePreview {...base} />);
    await ready();
    expect(screen.getByText("fw.preview.office.layoutLoading")).toBeTruthy();
    act(() => options.onPartial?.());
    expect(screen.getByText("fw.preview.office.partial")).toBeTruthy();
    expect(screen.queryByText("fw.preview.office.layoutLoading")).toBeNull();
  });

  it("导航失败有反馈，当前文档保持可见", async () => {
    session.goTo = vi.fn().mockRejectedValue(new Error("navigation failed"));
    render(<FileOfficePreview {...base} />);
    await ready();
    fireEvent.click(screen.getByLabelText("fw.preview.office.next"));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "navigation failed");
    expect(screen.getByLabelText("fw.preview.office.document")).toBeTruthy();
  });
});

describe("超限、失败和异步生命周期", () => {
  it("已知大文件不读盘；后端发现超限前缀时也不交给解析器", async () => {
    const view = render(<FileOfficePreview {...base} size={OFFICE_PREVIEW_MAX_BYTES + 1} />);
    await screen.findByText("fw.preview.office.tooLarge");
    expect(mocks.read).not.toHaveBeenCalled();
    mocks.read.mockResolvedValueOnce({ ...binary, truncated: true });
    view.rerender(<FileOfficePreview {...base} size={null} />);
    await screen.findByText("fw.preview.office.tooLarge");
    expect(mocks.mount).not.toHaveBeenCalled();
  });

  it("受保护文档显示原因，重试重新读取且不会降级正文", async () => {
    mocks.mount.mockRejectedValueOnce(Object.assign(new Error("password"), { code: "encrypted" }));
    render(<FileOfficePreview {...base} />);
    await screen.findByText("fw.preview.office.encrypted");
    expect(mocks.text).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("common.retry"));
    await ready();
    expect(mocks.read).toHaveBeenCalledTimes(2);
  });

  it("预览组件加载失败时提示重启开发服务器，不展示原始英文异常", async () => {
    mocks.mount.mockRejectedValueOnce(Object.assign(
      new Error("Failed to fetch dynamically imported module: http://localhost:1420/office-preview/core/docx.mjs"),
      { code: "office-runtime-unavailable" },
    ));
    render(<FileOfficePreview {...base} />);
    await screen.findByText("fw.preview.office.runtime");
    expect(screen.getByText("fw.preview.office.runtimeDevHint")).toBeTruthy();
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(screen.getByText("common.retry")).toBeTruthy();
  });

  it("切换时丢弃迟到字节，关闭时销毁迟到会话", async () => {
    const oldRead = deferred<typeof binary>();
    mocks.read.mockReturnValueOnce(oldRead.promise);
    const view = render(<FileOfficePreview {...base} />);
    view.rerender(<FileOfficePreview {...base} path="D:\\a\\next.docx" name="next.docx" />);
    await ready();
    await act(async () => oldRead.resolve(binary));
    expect(mocks.mount).toHaveBeenCalledTimes(1);
    view.unmount();

    const lateMount = deferred<OfficePreviewSession>();
    mocks.mount.mockReturnValueOnce(lateMount.promise);
    const next = render(<FileOfficePreview {...base} />);
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(2));
    next.unmount();
    const lateDestroy = vi.fn();
    await act(async () => lateMount.resolve({ ...session, destroy: lateDestroy }));
    expect(lateDestroy).toHaveBeenCalledTimes(1);
  });

  it("同路径版本改变会释放旧会话并重新解析", async () => {
    const view = render(<FileOfficePreview {...base} revisionKey="v1" />);
    await ready();
    view.rerender(<FileOfficePreview {...base} revisionKey="v2" />);
    await waitFor(() => expect(mocks.mount).toHaveBeenCalledTimes(2));
    expect(session.destroy).toHaveBeenCalledTimes(1);
  });
});

describe("旧格式正文回退与 RTF", () => {
  it("RTF 直接显示正文，保留段落与 HTML 字面文本，不显示页数控件", async () => {
    mocks.isRtf.mockReturnValue(true);
    mocks.text.mockResolvedValue({ text: "第一段\n\n<script>原样正文</script>", truncated: true });
    render(<FileOfficePreview {...base} name="letter.rtf" />);
    await screen.findByText("fw.preview.office.textMode");
    expect(document.querySelector(".fw-preview-office-text")?.textContent).toBe("第一段\n\n<script>原样正文</script>");
    expect(document.querySelector(".fw-preview-office-text script")).toBeNull();
    expect(screen.getByText("fw.preview.office.textTruncated")).toBeTruthy();
    expect(screen.queryByLabelText("fw.preview.office.pageInput")).toBeNull();
    expect(mocks.mount).not.toHaveBeenCalled();
  });

  it("只有旧格式明确 unsupported-content 时才回退正文", async () => {
    const unsupported = Object.assign(new Error("unsupported"), { code: "unsupported-content" });
    mocks.mount.mockRejectedValue(unsupported);
    const view = render(<FileOfficePreview {...base} name="legacy.doc" />);
    await screen.findByText("fw.preview.office.textMode");
    expect(mocks.text).toHaveBeenCalledTimes(1);
    view.rerender(<FileOfficePreview {...base} name="modern.docx" />);
    await screen.findByText("fw.preview.office.unsupported");
    expect(mocks.text).toHaveBeenCalledTimes(1);
  });

  it("空正文给出可理解的提示；关闭后迟到正文不会回填", async () => {
    mocks.isRtf.mockReturnValue(true);
    mocks.text.mockResolvedValueOnce({ text: " \n", truncated: false });
    const view = render(<FileOfficePreview {...base} name="empty.rtf" />);
    await screen.findByText("fw.preview.office.emptyText");
    const pending = deferred<{ text: string; truncated: boolean }>();
    mocks.text.mockReturnValueOnce(pending.promise);
    view.rerender(<FileOfficePreview {...base} name="next.rtf" />);
    await waitFor(() => expect(mocks.text).toHaveBeenCalledTimes(2));
    view.unmount();
    await act(async () => pending.resolve({ text: "旧正文", truncated: false }));
    expect(screen.queryByText("旧正文")).toBeNull();
  });
});
