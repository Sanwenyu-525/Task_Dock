/** @vitest-environment jsdom */
import { useEffect, useRef } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readEditorFile, saveEditorFile } from "../../../lib/bridge";
import FileEditorDialog, { type EditorHandle, type FileEditorRequest } from "./FileEditorDialog";

vi.mock("../../../lib/bridge", () => ({ readEditorFile: vi.fn(), saveEditorFile: vi.fn() }));
vi.mock("./TextFileEditor", () => ({
  default: function MockTextEditor({ onReady, onChange, readOnly }: {
    onReady: (handle: EditorHandle) => void; onChange: () => void; readOnly: boolean;
  }) {
    const draft = useRef("原文");
    useEffect(() => { onReady({ getBytes: async () => new TextEncoder().encode(draft.current) }); }, []);
    return <textarea aria-label="文本编辑区域" defaultValue="原文" readOnly={readOnly}
      onChange={(event) => { draft.current = event.target.value; onChange(); }} />;
  },
}));
vi.mock("./DocxFileEditor", () => ({ default: () => <div>DOCX 编辑器</div> }));

const request: FileEditorRequest = { requestId: "edit-1", path: "D:\\test\\你好.txt", kind: "text" };
const read = vi.mocked(readEditorFile);
const write = vi.mocked(saveEditorFile);

beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: false });
  write.mockResolvedValue({ path: request.path, size: 6, revision: "v2" });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function edit(value = "修改稿") {
  fireEvent.change(await screen.findByLabelText("文本编辑区域"), { target: { value } });
}

describe("独立文件编辑器对话框", () => {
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
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect((screen.getByLabelText("文本编辑区域") as HTMLTextAreaElement).value).toBe("修改稿");
    fireEvent.click(screen.getAllByRole("button", { name: /^关闭$/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "不保存并关闭" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(write).not.toHaveBeenCalled();
  });

  it("保存失败不关闭，保留草稿并允许重试", async () => {
    write.mockRejectedValueOnce(new Error("磁盘已满"));
    const close = vi.fn();
    render(<FileEditorDialog request={request} onClose={close} />);
    await edit();
    fireEvent.click(screen.getAllByRole("button", { name: /^关闭$/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "保存并关闭" }));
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
