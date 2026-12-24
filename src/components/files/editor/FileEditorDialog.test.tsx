/** @vitest-environment jsdom */
import { useEffect, useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readEditorFile, saveEditorFile } from "../../../lib/bridge";
import { Dialog } from "../../ui/Dialog";
import FileEditorDialog, { type EditorHandle, type FileEditorRequest } from "./FileEditorDialog";

const serialize = vi.hoisted(() => vi.fn<(value: string) => Promise<Uint8Array>>());
vi.mock("../../../lib/bridge", () => ({ readEditorFile: vi.fn(), saveEditorFile: vi.fn() }));
vi.mock("./TextFileEditor", () => ({
  default: function MockTextEditor({ bytes, onReady, onChange, readOnly, autoFocus = true }: {
    bytes: Uint8Array;
    onReady: (handle: EditorHandle) => void; onChange: () => void; readOnly: boolean; autoFocus?: boolean;
  }) {
    const draft = useRef(new TextDecoder().decode(bytes));
    const input = useRef<HTMLTextAreaElement>(null);
    useEffect(() => {
      onReady({ getBytes: () => serialize(draft.current) });
      const current = document.activeElement;
      const panel = input.current?.closest("[role='dialog']");
      if (autoFocus && (current === document.body || current === panel)) input.current?.focus();
    }, []);
    return <textarea ref={input} aria-label="文本编辑区域" defaultValue={draft.current} readOnly={readOnly}
      onChange={(event) => { draft.current = event.target.value; onChange(); }} />;
  },
}));
vi.mock("./DocxFileEditor", () => ({
  default: function MockDocxEditor({ bytes, onReady, onChange, readOnly }: {
    bytes: Uint8Array;
    onReady: (handle: EditorHandle) => void; onChange: () => void; readOnly: boolean;
  }) {
    const draft = useRef(new TextDecoder().decode(bytes));
    useEffect(() => { onReady({ getBytes: () => serialize(draft.current) }); }, []);
    return <div><button type="button">DOCX 工具栏</button><textarea aria-label="DOCX 编辑区域" defaultValue={draft.current}
      readOnly={readOnly} onChange={(event) => { draft.current = event.target.value; onChange(); }} /></div>;
  },
}));

const request: FileEditorRequest = { requestId: "edit-1", path: "D:\\test\\你好.txt", kind: "text" };
const read = vi.mocked(readEditorFile);
const write = vi.mocked(saveEditorFile);

beforeEach(() => {
  vi.resetAllMocks();
  serialize.mockImplementation(async (value) => new TextEncoder().encode(value));
  read.mockResolvedValue({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: false });
  write.mockResolvedValue({ path: request.path, size: 6, revision: "v2" });
});

const files: NonNullable<FileEditorRequest["files"]> = [
  { path: "D:\\test\\前一份.txt", kind: "text" },
  { path: request.path, kind: "text" },
  { path: "D:\\test\\后一份.docx", kind: "docx" },
];
const browseRequest = { ...request, files };
function mockQueue() {
  read.mockImplementation(async (path) => ({
    path, kind: path.endsWith(".docx") ? "docx" : "text", size: 6, base64: "5Y6f5paH",
    revision: `${path}-v1`, readonly: false,
  }));
}
function next() { return screen.getByRole("button", { name: /^下一个文件/ }); }
function previous() { return screen.getByRole("button", { name: /^上一个文件/ }); }
function defer<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => { resolve = finish; });
  return { promise, resolve };
}

it("只在快速预览交接时跳过遮罩和编辑面板的进场动画", async () => {
  const props = { onClose: vi.fn() };
  const { rerender } = render(<FileEditorDialog {...props} request={request} />);
  const mask = () => screen.getByRole("dialog").closest(".fw-editor-mask");
  expect(mask()?.classList.contains("fw-editor-mask--preview-handoff")).toBe(false);
  rerender(<FileEditorDialog {...props} request={{ ...request, requestId: "handoff", fromPreview: true }} />);
  expect(mask()?.classList.contains("fw-editor-mask--preview-handoff")).toBe(true);
  await screen.findByLabelText("文本编辑区域");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
});

describe("编辑文件队列与未保存保护", () => {
  beforeEach(mockQueue);

  it("点击遮罩关闭干净会话", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await screen.findByLabelText("文本编辑区域");
    const mask = screen.getByRole("dialog", { name: "编辑文件 你好.txt" }).closest(".fw-editor-mask")!;
    fireEvent.mouseDown(mask);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("脏会话点击遮罩先确认，遮罩点确认框只取消确认并保留草稿", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    const input = await screen.findByLabelText("文本编辑区域");
    fireEvent.change(input, { target: { value: "修改后的正文" } });
    fireEvent.mouseDown(screen.getByRole("dialog", { name: "编辑文件 你好.txt" }).closest(".fw-editor-mask")!);
    expect(close).not.toHaveBeenCalled();
    const guard = screen.getByRole("dialog", { name: "未保存的更改" });
    fireEvent.mouseDown(guard.closest(".ui-dialog-mask")!);
    expect(screen.queryByRole("dialog", { name: "未保存的更改" })).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText("文本编辑区域")).toBe(input);
    expect(screen.getByText("未保存")).toBeTruthy();
  });

  it("只按遮罩自身命中触发关闭，点击对话框面板不关闭", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await screen.findByLabelText("文本编辑区域");
    const panel = screen.getByRole("dialog", { name: "编辑文件 你好.txt" });
    fireEvent.mouseDown(panel);
    expect(close).not.toHaveBeenCalled();
  });

  it("按路径从队列中间开始，按钮显示邻接文件，端点不循环，混合类型各自加载", async () => {
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    await screen.findByLabelText("文本编辑区域");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenLastCalledWith(request.path);
    expect(screen.getByText("文件 2 / 3")).toBeTruthy();
    expect(previous()).toHaveProperty("disabled", false);
    expect(next()).toHaveProperty("disabled", false);
    expect(next().getAttribute("data-tip")).toContain("后一份.docx");
    fireEvent.click(next());
    await screen.findByLabelText("DOCX 编辑区域");
    expect(screen.getByText("文件 3 / 3")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "编辑文件 后一份.docx" })).toBeTruthy();
    expect(next()).toHaveProperty("disabled", true);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.click(previous());
    await screen.findByLabelText("文本编辑区域");
    fireEvent.click(previous());
    await waitFor(() => expect(read).toHaveBeenLastCalledWith(files[0].path));
    expect(previous()).toHaveProperty("disabled", true);
    expect(screen.getByText("文件 1 / 3")).toBeTruthy();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("切换箭头位于正文两侧独立区域，序号留在标题右端，DOCX 工具栏保留在正文内", async () => {
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    const text = await screen.findByLabelText("文本编辑区域");
    const dialog = screen.getByRole("dialog", { name: "编辑文件 你好.txt" });
    const header = dialog.querySelector(".ui-dialog-head") as HTMLElement;
    const stage = dialog.querySelector(".fw-editor-stage-shell") as HTMLElement;
    const document = stage.querySelector(".fw-editor-document") as HTMLElement;
    expect(within(header).queryByRole("button", { name: /^下一个文件/ })).toBeNull();
    expect(within(header).getByText("文件 2 / 3")).toBeTruthy();
    const identity = within(header).getByText("你好.txt").parentElement!;
    expect(identity.hasAttribute("data-tip")).toBe(false);
    Object.defineProperty(within(identity).getByText(request.path), "scrollWidth", { value: 400 });
    fireEvent.focus(identity);
    expect(identity.getAttribute("data-tip")).toBe(request.path);
    expect(identity.tabIndex).toBe(0);
    expect(previous().closest(".fw-file-browse-rail")?.classList.contains("is-left")).toBe(true);
    expect(next().closest(".fw-file-browse-rail")?.classList.contains("is-right")).toBe(true);
    expect(document.contains(text)).toBe(true);
    expect(document.contains(previous())).toBe(false);
    expect(document.contains(next())).toBe(false);
    fireEvent.click(next());
    const docx = await screen.findByLabelText("DOCX 编辑区域");
    const docxDocument = docx.closest(".fw-editor-document") as HTMLElement;
    expect(within(docxDocument).getByRole("button", { name: "DOCX 工具栏" })).toBeTruthy();
    expect(next().closest(".fw-file-browse-rail")?.classList.contains("is-right")).toBe(true);
  });

  it.each(["pointer", "keyboard"] as const)("首次打开聚焦正文，%s 切换后方向键可连续浏览，主动进入正文后归还按键", async (source) => {
    const textFiles = files.map((file) => ({ path: file.path.replace(/\.docx$/, ".txt"), kind: "text" as const }));
    render(<FileEditorDialog request={{ ...request, files: textFiles }} onClose={vi.fn()} />);
    const initial = await screen.findByLabelText("文本编辑区域");
    await waitFor(() => expect(document.activeElement).toBe(initial));
    act(() => previous().focus());
    if (source === "pointer") fireEvent.click(previous());
    else fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    await screen.findByText("文件 1 / 3");
    const first = await screen.findByLabelText("文本编辑区域");
    expect(document.activeElement).not.toBe(first);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    await screen.findByText("文件 2 / 3");
    const second = await screen.findByLabelText("文本编辑区域");
    expect(document.activeElement).not.toBe(second);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    await screen.findByText("文件 3 / 3");
    const last = await screen.findByLabelText("文本编辑区域");
    expect(document.activeElement).not.toBe(last);
    act(() => last.focus());
    fireEvent.keyDown(last, { key: "ArrowLeft" });
    expect(read).toHaveBeenCalledTimes(4);
    expect(document.activeElement).toBe(last);
  });

  it("读取文件期间用户已选择其他控件时，加载完成保留该焦点", async () => {
    const pending = defer<Awaited<ReturnType<typeof readEditorFile>>>();
    read.mockReturnValueOnce(pending.promise);
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    const close = screen.getAllByRole("button", { name: /^关闭$/ })[0];
    act(() => close.focus());
    await act(async () => pending.resolve({ path: request.path, kind: "text", size: 6,
      base64: "5Y6f5paH", revision: "v1", readonly: false }));
    await screen.findByLabelText("文本编辑区域");
    expect(document.activeElement).toBe(close);
  });

  it("请求目标缺失时仅打开指定文件，单文件不提供无效箭头", async () => {
    render(<FileEditorDialog request={{ ...request, files: [files[2]] }} onClose={vi.fn()} />);
    await screen.findByLabelText("文本编辑区域");
    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(request.path);
    expect(screen.getByText("文件 1 / 1")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^下一个文件/ })).toBeNull();
  });

  it("脏文件切换先确认，继续编辑保留内容，显式丢弃后目标没有旧脏状态", async () => {
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    await edit();
    fireEvent.click(next());
    const guard = screen.getByRole("dialog", { name: "切换文件前处理未保存的更改" });
    expect(within(guard).getByText("即将打开「后一份.docx」。要保存对「你好.txt」的更改吗？")).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByLabelText("文本编辑区域")).toHaveProperty("value", "修改稿");
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "不保存并切换" }));
    await screen.findByLabelText("DOCX 编辑区域");
    expect(screen.queryByText("未保存")).toBeNull();
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(previous());
    expect(await screen.findByLabelText("文本编辑区域")).toHaveProperty("value", "原文");
  });

  it("保存并切换先写当前文件，DOCX 的后续保存使用目标文件自己的版本", async () => {
    const onSaved = vi.fn();
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} onSaved={onSaved} />);
    await edit();
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "保存并切换" }));
    const docx = await screen.findByLabelText("DOCX 编辑区域");
    expect(write).toHaveBeenCalledWith({ path: request.path, base64: "5L+u5pS556i/", expectedRevision: `${request.path}-v1` });
    expect(onSaved).toHaveBeenCalledWith(request.path);
    fireEvent.change(docx, { target: { value: "DOCX 草稿" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ path: files[2].path, expectedRevision: `${files[2].path}-v1` })));
    expect(onSaved).toHaveBeenLastCalledWith(files[2].path);
  });

  it.each([new Error("磁盘已满"), { code: "CONFLICT", message: "外部修改" }])("保存并切换失败保留文件和草稿（%j）", async (failure) => {
    write.mockRejectedValueOnce(failure);
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    await edit();
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "保存并切换" }));
    await screen.findByRole("alert");
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText("文件 2 / 3")).toBeTruthy();
    expect(screen.getByLabelText("文本编辑区域")).toHaveProperty("value", "修改稿");
    expect(screen.getByText("未保存")).toBeTruthy();
  });

  it.each(["switch", "close"] as const)("保存中禁用导航与关闭，写入中新增修改会取消原定操作（%s）", async (action) => {
    const pending = defer<Awaited<ReturnType<typeof saveEditorFile>>>();
    write.mockReturnValueOnce(pending.promise);
    const close = vi.fn();
    render(<FileEditorDialog request={browseRequest} onClose={close} />);
    await edit();
    if (action === "switch") fireEvent.click(next()); else fireEvent.keyDown(window, { key: "Escape" });
    const activeGuard = screen.getByRole("dialog", { name: action === "switch" ? "切换文件前处理未保存的更改" : "未保存的更改" });
    fireEvent.click(within(activeGuard).getByRole("button", { name: action === "switch" ? "保存并切换" : "保存" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(next()).toHaveProperty("disabled", true);
    expect(previous()).toHaveProperty("disabled", true);
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "Escape" });
    await edit("保存时继续编辑");
    await act(async () => pending.resolve({ path: request.path, size: 6, revision: "v2" }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    expect(screen.getByLabelText("文本编辑区域")).toHaveProperty("value", "保存时继续编辑");
    expect(screen.getByText("未保存")).toBeTruthy();
    fireEvent.click(next());
    expect(screen.getByRole("dialog", { name: "切换文件前处理未保存的更改" })).toBeTruthy();
  });

  it("异步序列化期间修改内容同样取消保存后的切换", async () => {
    const pending = defer<Uint8Array>();
    serialize.mockReturnValueOnce(pending.promise);
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    await edit();
    fireEvent.click(next());
    fireEvent.click(screen.getByRole("button", { name: "保存并切换" }));
    await edit("序列化时继续修改");
    await act(async () => pending.resolve(new TextEncoder().encode("修改稿")));
    expect(write).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByText("未保存")).toBeTruthy();
  });

  it("旧文件读取迟到不能替换已切换的目标内容", async () => {
    const pending = defer<Awaited<ReturnType<typeof readEditorFile>>>();
    read.mockReturnValueOnce(pending.promise);
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    fireEvent.click(next());
    await screen.findByLabelText("DOCX 编辑区域");
    await act(async () => pending.resolve({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "old", readonly: false }));
    expect(screen.queryByLabelText("文本编辑区域")).toBeNull();
    expect(screen.getByRole("dialog", { name: "编辑文件 后一份.docx" })).toBeTruthy();
  });

  it("被新请求替换的会话忽略迟到保存回包，不给目标写入旧版本或通知", async () => {
    const pending = defer<Awaited<ReturnType<typeof saveEditorFile>>>();
    write.mockReturnValueOnce(pending.promise);
    const close = vi.fn();
    const onSaved = vi.fn();
    const view = render(<FileEditorDialog request={browseRequest} onClose={close} onSaved={onSaved} />);
    await edit();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    view.rerender(<FileEditorDialog request={{ requestId: "edit-2", ...files[2], files }} onClose={close} onSaved={onSaved} />);
    const docx = await screen.findByLabelText("DOCX 编辑区域");
    await act(async () => pending.resolve({ path: request.path, size: 6, revision: "old-save" }));
    expect(onSaved).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(screen.queryByText("已保存到原文件")).toBeNull();
    fireEvent.change(docx, { target: { value: "新文件草稿" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ path: files[2].path, expectedRevision: `${files[2].path}-v1` })));
  });

  it("旧会话的异步序列化迟到时不再发起写入", async () => {
    const pending = defer<Uint8Array>();
    serialize.mockReturnValueOnce(pending.promise);
    const onSaved = vi.fn();
    const view = render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} onSaved={onSaved} />);
    await edit();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    view.rerender(<FileEditorDialog request={{ requestId: "edit-2", ...files[2], files }} onClose={vi.fn()} onSaved={onSaved} />);
    await screen.findByLabelText("DOCX 编辑区域");
    await act(async () => pending.resolve(new TextEncoder().encode("旧草稿")));
    expect(write).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByText("文件 3 / 3")).toBeTruthy();
  });

  it("文本、DOCX 工具栏、搜索、IME 及确认弹层内方向键不触发文件导航", async () => {
    render(<FileEditorDialog request={browseRequest} onClose={vi.fn()} />);
    const text = await screen.findByLabelText("文本编辑区域");
    fireEvent.keyDown(text, { key: "ArrowRight" });
    const search = document.createElement("input");
    search.type = "search";
    text.parentElement!.append(search);
    fireEvent.keyDown(search, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowRight", isComposing: true });
    fireEvent.keyDown(window, { key: "ArrowRight", keyCode: 229 });
    fireEvent.keyDown(window, { key: "ArrowRight", ctrlKey: true });
    expect(read).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await screen.findByLabelText("DOCX 编辑区域");
    fireEvent.keyDown(screen.getByRole("button", { name: "DOCX 工具栏" }), { key: "ArrowLeft" });
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText("DOCX 编辑区域"), { target: { value: "DOCX 草稿" } });
    fireEvent.click(previous());
    fireEvent.keyDown(screen.getByRole("button", { name: "继续编辑" }), { key: "ArrowLeft" });
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByLabelText("DOCX 编辑区域")).toHaveProperty("value", "DOCX 草稿");
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function edit(value = "修改稿") {
  fireEvent.change(await screen.findByLabelText("文本编辑区域"), { target: { value } });
}

describe("独立文件编辑器对话框", () => {
  it("上层对话框打开时，保存快捷键不会写入下层文件", async () => {
    const renderEditor = (covered: boolean) => <>
      <FileEditorDialog request={request} onClose={vi.fn()} />
      <Dialog open={covered} onClose={vi.fn()} title="上层对话框" ariaLabel="上层对话框">
        <button type="button">上层操作</button>
      </Dialog>
    </>;
    const view = render(renderEditor(false));
    await edit();
    view.rerender(renderEditor(true));
    const upper = screen.getByRole("button", { name: "上层操作" });
    expect(fireEvent.keyDown(upper, { key: "s", ctrlKey: true })).toBe(true);
    expect(serialize).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    view.rerender(renderEditor(false));
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
  });

  it("完整读取后，Ctrl+S 以原版本保存并显示保存结果", async () => {
    const onSaved = vi.fn();
    render(<FileEditorDialog request={request} onClose={vi.fn()} onSaved={onSaved} />);
    await edit();
    expect(screen.getByText("未保存")).toBeTruthy();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledWith({ path: request.path, base64: "5L+u5pS556i/", expectedRevision: "v1" }));
    expect(await screen.findByText("已保存到原文件")).toBeTruthy();
    expect(onSaved).toHaveBeenCalledWith(request.path);
    await edit("再次编辑");
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith(expect.objectContaining({ expectedRevision: "v2" })));
  });

  it("关闭脏会话先确认，继续编辑保留草稿，显式丢弃才关闭", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await edit();
    fireEvent.click(screen.getAllByRole("button", { name: /^关闭$/ })[0]);
    expect(screen.getByRole("dialog", { name: "未保存的更改" })).toBeTruthy();
    const guard = within(screen.getByRole("dialog", { name: "未保存的更改" }));
    const save = guard.getByRole("button", { name: "保存" });
    expect(guard.queryByRole("button", { name: "继续编辑" })).toBeNull();
    const discard = guard.getByRole("button", { name: "不保存" });
    expect(save.compareDocumentPosition(discard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(guard.getByRole("button", { name: "关闭" }));
    expect((screen.getByLabelText("文本编辑区域") as HTMLTextAreaElement).value).toBe("修改稿");
    fireEvent.click(screen.getAllByRole("button", { name: /^关闭$/ })[0]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "未保存的更改" })).getByRole("button", { name: "不保存" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it("保存失败不关闭，保留草稿并允许重试", async () => {
    write.mockRejectedValueOnce(new Error("磁盘已满"));
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await edit();
    fireEvent.click(screen.getAllByRole("button", { name: /^关闭$/ })[0]);
    fireEvent.click(within(screen.getByRole("dialog", { name: "未保存的更改" })).getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("保存失败"));
    expect((screen.getByLabelText("文本编辑区域") as HTMLTextAreaElement).value).toBe("修改稿");
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    expect(await screen.findByText("已保存到原文件")).toBeTruthy();
  });

  it("外部冲突保留草稿，不自动覆盖；重新读取先要求显式丢弃", async () => {
    write.mockRejectedValueOnce({ code: "CONFLICT", message: "文件被外部修改" });
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    await edit();
    fireEvent.click(screen.getByRole("button", { name: /^保存$/ }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("当前编辑内容仍保留"));
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(write).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(read).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "确认重新读取文件" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect((screen.getByLabelText("文本编辑区域") as HTMLTextAreaElement).value).toBe("修改稿");
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    fireEvent.click(screen.getByRole("button", { name: "丢弃并重新读取" }));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(await screen.findByLabelText("文本编辑区域")).toHaveProperty("value", "原文");
  });

  it("保存过程中新增的编辑仍标记未保存，连续 Ctrl+S 不重复写入", async () => {
    let finish!: (value: { path: string; size: number; revision: string }) => void;
    write.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    await edit();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await edit("保存时继续编辑");
    await act(async () => finish({ path: request.path, size: 9, revision: "v2" }));
    expect(screen.getByText("未保存")).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("只读文件可查看，不能保存", async () => {
    read.mockResolvedValueOnce({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: true });
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    const editor = await screen.findByLabelText("文本编辑区域");
    expect(editor).toHaveProperty("readOnly", true);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(write).not.toHaveBeenCalled();
  });

  it("中文输入法组合中的 Ctrl+S 不保存未完成的候选文本", async () => {
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    await edit();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true, isComposing: true });
    expect(write).not.toHaveBeenCalled();
    expect(screen.getByText("未保存")).toBeTruthy();
  });

  it("保存成功但版本无法核对时，明确成功并阻止再次保存", async () => {
    write.mockResolvedValueOnce({ path: request.path, size: 9, revision: null });
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    await edit();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(await screen.findByText("已保存，需重新读取")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    await edit("后续草稿");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("连续 Escape 只关闭确认层，后续仍保护底层编辑草稿", async () => {
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await edit();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "未保存的更改" })).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "未保存的更改" })).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "未保存的更改" })).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
  });
});
