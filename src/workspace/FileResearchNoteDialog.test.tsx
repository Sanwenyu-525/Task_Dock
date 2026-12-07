/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceResourceLink } from "../lib/bridge";
import { dirtyModuleGuard } from "../lib/moduleGuard";
import { FileResearchNoteDialog } from "./FileResearchNoteDialog";
import { fileResearchNoteCreate, fileResearchPreview } from "./fileResearchNoteApi";

vi.mock("./fileResearchNoteApi", () => ({
  fileResearchPreview: vi.fn(),
  fileResearchNoteCreate: vi.fn(),
}));

const link: WorkspaceResourceLink = {
  id: "link-file", projectId: "book-1", kind: "artifact", target: "D:\资料\港口.txt", label: "港口现场记录",
  note: "", targetExists: true, createdAt: "2026-12-07", updatedAt: "2026-12-07",
};
const original = "船铃响了三声。\n\n守夜人按潮水换班。\n原件末尾保留。";
const preview = { title: "港口.txt", text: original, sha256: "sha-original", truncated: false };
const saved = { noteId: "note-new", noteLinkId: "link-note-new", title: "港口考据" };
const props = { link, onClose: vi.fn(), onSaved: vi.fn() };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

function fillConclusion(value = "潮水决定换班时间。\n第二段仍是作者判断。") {
  fireEvent.change(screen.getByRole("textbox", { name: "调研结论" }), { target: { value } });
}

function adopt(start: number, end: number) {
  const source = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "本地资料原文" });
  source.setSelectionRange(start, end);
  fireEvent.select(source);
  fireEvent.click(screen.getByRole("button", { name: "采用选中文字" }));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(fileResearchPreview).mockResolvedValue(preview);
  vi.mocked(fileResearchNoteCreate).mockResolvedValue(saved);
});
afterEach(cleanup);

it("读取当前关联的原文，采用真实选区并与作者结论一起明确保存", async () => {
  render(<FileResearchNoteDialog {...props} />);
  const source = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "本地资料原文" });
  expect(fileResearchPreview).toHaveBeenCalledExactlyOnceWith("book-1", "link-file");
  expect(source.readOnly).toBe(true);
  expect(source.value).toBe(original);
  expect(screen.getByText(/已读取完整原文/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存笔记并关联本书" }).disabled).toBe(true);
  adopt(0, 7);
  const excerpt = screen.getByRole<HTMLTextAreaElement>("textbox", { name: /原文摘录/ });
  expect(excerpt.readOnly).toBe(true);
  expect(excerpt.value).toBe(original.slice(0, 7));
  fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: " 港口考据 " } });
  fillConclusion();
  expect(dirtyModuleGuard()?.label()).toBe("调研笔记草稿");
  fireEvent.click(screen.getByRole("button", { name: "保存笔记并关联本书" }));
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledExactlyOnceWith(saved));
  expect(fileResearchNoteCreate).toHaveBeenCalledWith("book-1", "link-file", {
    requestId: expect.any(String), title: "港口考据", excerpt: original.slice(0, 7),
    observation: "潮水决定换班时间。\n第二段仍是作者判断。", expectedSha256: "sha-original",
  });
  expect(dirtyModuleGuard()).toBeNull();
});

it("保存失败保留全文和选区摘录，同载荷重试复用请求 ID，改稿后才换请求", async () => {
  vi.mocked(fileResearchNoteCreate).mockRejectedValueOnce(new Error("笔记暂时无法保存"))
    .mockRejectedValueOnce(new Error("仍未保存"))
    .mockResolvedValueOnce(saved);
  render(<FileResearchNoteDialog {...props} />);
  await screen.findByRole("textbox", { name: "本地资料原文" });
  adopt(0, 7);
  fillConclusion("作者的第一版判断");
  const save = screen.getByRole("button", { name: "保存笔记并关联本书" });
  fireEvent.click(save);
  await screen.findByText(/笔记暂时无法保存/);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "调研结论" }).value).toBe("作者的第一版判断");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: /原文摘录/ }).value).toBe(original.slice(0, 7));
  fireEvent.click(save);
  await screen.findByText(/仍未保存/);
  const firstId = vi.mocked(fileResearchNoteCreate).mock.calls[0][2].requestId;
  expect(vi.mocked(fileResearchNoteCreate).mock.calls[1][2].requestId).toBe(firstId);
  fillConclusion("作者修订后的判断");
  fireEvent.click(save);
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledOnce());
  expect(vi.mocked(fileResearchNoteCreate).mock.calls[2][2].requestId).not.toBe(firstId);
});

it("只写调研结论也能保存，提交中阻止重复写入和关闭", async () => {
  const pending = deferred<typeof saved>();
  vi.mocked(fileResearchNoteCreate).mockReturnValue(pending.promise);
  render(<FileResearchNoteDialog {...props} />);
  await screen.findByRole("textbox", { name: "本地资料原文" });
  fillConclusion("只记作者判断");
  const save = screen.getByRole("button", { name: "保存笔记并关联本书" });
  fireEvent.click(save);
  fireEvent.click(save);
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(fileResearchNoteCreate).toHaveBeenCalledOnce();
  expect(props.onClose).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "调研结论" }).disabled).toBe(true);
  await act(async () => pending.resolve(saved));
  expect(vi.mocked(fileResearchNoteCreate).mock.calls[0][2].excerpt).toBe("");
  expect(props.onSaved).toHaveBeenCalledExactlyOnceWith(saved);
});

it("原文读取失败可重试，截断状态明确，重新读取发生变化时只清除旧摘录", async () => {
  vi.mocked(fileResearchPreview).mockRejectedValueOnce(new Error("原件暂时不可读"))
    .mockResolvedValueOnce({ ...preview, truncated: true })
    .mockResolvedValueOnce({ ...preview, text: "已经改变的原文", sha256: "sha-new" });
  render(<FileResearchNoteDialog {...props} />);
  await screen.findByText("原件暂时不可读");
  fireEvent.click(screen.getByRole("button", { name: "重试读取原文" }));
  await screen.findByRole("textbox", { name: "本地资料原文" });
  expect(screen.getByText(/当前显示文件前段/)).toBeTruthy();
  adopt(0, 7);
  fillConclusion("保留作者结论");
  fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: "保留标题" } });
  fireEvent.click(screen.getByRole("button", { name: "重新读取原文" }));
  await screen.findByText(/原文件已更新/);
  expect(screen.queryByRole("textbox", { name: /原文摘录/ })).toBeNull();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "笔记标题" }).value).toBe("保留标题");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "调研结论" }).value).toBe("保留作者结论");
});

it("关闭草稿要求明确放弃，继续编辑保留输入，归档时禁止新建", async () => {
  const view = render(<FileResearchNoteDialog {...props} />);
  await screen.findByRole("textbox", { name: "本地资料原文" });
  fillConclusion("还没保存");
  fireEvent.click(screen.getByRole("button", { name: "返回资料列表" }));
  expect(props.onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "调研结论" }).value).toBe("还没保存");
  fireEvent.click(screen.getByRole("button", { name: "返回资料列表" }));
  fireEvent.click(screen.getByRole("button", { name: "放弃调研草稿并关闭" }));
  expect(props.onClose).toHaveBeenCalledOnce();
  view.unmount();
  render(<FileResearchNoteDialog {...props} archived />);
  await screen.findByRole("textbox", { name: "本地资料原文" });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "采用选中文字" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存笔记并关联本书" }).disabled).toBe(true);
  expect(dirtyModuleGuard()).toBeNull();
});

it("限制按字符计算，超限结论与选区不能提交，也不能手工改写摘录", async () => {
  vi.mocked(fileResearchPreview).mockResolvedValue({ ...preview, text: "🌊".repeat(20_001) });
  render(<FileResearchNoteDialog {...props} />);
  const source = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "本地资料原文" });
  source.setSelectionRange(0, source.value.length);
  fireEvent.select(source);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "采用选中文字" }).disabled).toBe(true);
  fillConclusion("🌊".repeat(20_001));
  expect(screen.getByText(/调研结论最多 20,000 字，当前 20001 字/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存笔记并关联本书" }).disabled).toBe(true);
  fillConclusion("🌊".repeat(20_000));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存笔记并关联本书" }).disabled).toBe(false);
  fireEvent.change(screen.getByRole("textbox", { name: "笔记标题" }), { target: { value: "章".repeat(201) } });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存笔记并关联本书" }).disabled).toBe(true);
});

it("切换资料作废迟到预览，切换项目或卸载后不会回传旧的保存结果", async () => {
  const oldRead = deferred<typeof preview>();
  vi.mocked(fileResearchPreview).mockReturnValueOnce(oldRead.promise).mockResolvedValue(preview);
  const oldSave = deferred<typeof saved>();
  vi.mocked(fileResearchNoteCreate).mockReturnValue(oldSave.promise);
  const view = render(<FileResearchNoteDialog {...props} />);
  view.rerender(<FileResearchNoteDialog {...props} link={{ ...link, id: "second-file" }} />);
  const source = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "本地资料原文" });
  await act(async () => oldRead.resolve({ ...preview, text: "过期原文" }));
  expect(source.value).toBe(original);
  fillConclusion();
  fireEvent.click(screen.getByRole("button", { name: "保存笔记并关联本书" }));
  view.rerender(<FileResearchNoteDialog {...props} link={{ ...link, projectId: "book-2" }} />);
  await screen.findByRole("textbox", { name: "本地资料原文" });
  await act(async () => oldSave.resolve(saved));
  expect(props.onSaved).not.toHaveBeenCalled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "调研结论" }).value).toBe("");
  view.unmount();
  expect(dirtyModuleGuard()).toBeNull();
});
