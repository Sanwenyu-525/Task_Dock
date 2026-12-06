/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readEditorFile, saveEditorFile } from "../../../lib/bridge";
import FileEditorDialog, { type FileEditorRequest } from "./FileEditorDialog";

vi.mock("../../../lib/bridge", () => ({ readEditorFile: vi.fn(), saveEditorFile: vi.fn() }));
vi.mock("./TextFileEditor", () => ({ default: () => <textarea aria-label="文本编辑区域" /> }));
vi.mock("./DocxFileEditor", () => ({ default: () => <textarea aria-label="DOCX 编辑区域" /> }));

const request: FileEditorRequest = { requestId: "shortcut-edit", path: "D:\\test\\笔记.txt", kind: "text" };
const read = vi.mocked(readEditorFile);

beforeEach(() => {
  vi.clearAllMocks();
  read.mockResolvedValue({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: false });
});
afterEach(cleanup);

describe("编辑文件快捷键说明", () => {
  it("可写文件显示保存与关闭，单文件不提示切换", async () => {
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    await screen.findByLabelText("文本编辑区域");
    expect(screen.getByRole("dialog").querySelector(".fw-editor-shortcut")?.textContent).toBe("Ctrl+S 保存到原文件 · Esc 关闭");
  });

  it("只读队列保留切换与关闭说明，不承诺 Ctrl+S 保存", async () => {
    read.mockResolvedValueOnce({ path: request.path, kind: "text", size: 6, base64: "5Y6f5paH", revision: "v1", readonly: true });
    render(<FileEditorDialog request={{ ...request, files: [request, { path: "D:\\test\\另一份.txt", kind: "text" }] }} onClose={vi.fn()} />);
    await screen.findByLabelText("文本编辑区域");
    expect(screen.getByRole("dialog").querySelector(".fw-editor-shortcut")?.textContent).toBe("正文外 ← → 切换文件 · Esc 关闭");
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    expect(saveEditorFile).not.toHaveBeenCalled();
  });

  it("读取完成前只提示关闭，避免尚不明确权限时承诺保存", () => {
    read.mockReturnValueOnce(new Promise(() => {}));
    render(<FileEditorDialog request={request} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog").querySelector(".fw-editor-shortcut")?.textContent).toBe("Esc 关闭");
  });
});
