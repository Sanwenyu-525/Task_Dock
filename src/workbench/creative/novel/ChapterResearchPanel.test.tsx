/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChapterResearchHistory, ChapterResearchPanel } from "./ChapterResearchPanel";
import { chapterResearchWriter } from "./chapterResearchManuscript";
import type { ChapterResearchRecord } from "./chapterResearchIpc";

const api = vi.hoisted(() => ({ workspaceResourceList: vi.fn(), invoke: vi.fn() }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: api.workspaceResourceList }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

const anchor = { start: 5, end: 8, text: "🌊潮" };
const body = "风\r\n前🌊潮\r\n后";
const link = { id: "link-1", projectId: "book", kind: "note", target: "note-1", label: "海潮笔记", targetExists: true };
const note = { id: "note-1", title: link.label, revision: 5, content: "原文\n从这里记录潮位。" };
const source = { linkId: link.id, noteId: note.id, noteRevision: 5, sourceExcerpts: ["从这里记录潮位。"], appliedText: "主角在退潮时过河。" };
const record: ChapterResearchRecord = {
  ...source, id: "record-1", noteTitle: note.title, chapterId: "chapter", chapterTitle: "第一章",
  chapterAvailable: true, locationCurrent: true, contentSha256: "sha-after", anchor,
  sourceAvailable: true, createdAt: "2026-12-07T04:20:00Z",
};

function editor() {
  const element = document.createElement("textarea");
  element.value = body;
  const start = element.value.indexOf(anchor.text);
  element.setSelectionRange(start, start + anchor.text.length);
  const scope = {
    projectId: "book", chapterId: "chapter", projectRef: { current: "book" }, chapterRef: { current: "chapter" },
    current: { current: body }, persisted: { current: "" }, sha: { current: "sha-before" },
    editor: { current: element }, flush: { current: vi.fn().mockResolvedValue(true) },
    archived: { current: false }, mounted: { current: true }, resume: vi.fn(),
  };
  return { scope, writer: chapterResearchWriter(scope), actualAnchor: { ...anchor, start, end: start + anchor.text.length } };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.workspaceResourceList.mockResolvedValue({ links: [link], limit: 20, offset: 0, total: 1, hasMore: false });
  api.invoke.mockImplementation(async (command) => command === "notes_get" ? note : record);
});
afterEach(cleanup);

it("正文先保存，随后用新 SHA 保存准确 UTF-16 选段，调研记录不提交正文", async () => {
  const { scope, writer, actualAnchor } = editor();
  const target = writer.capture();
  expect(target.anchor).toEqual(actualAnchor);
  scope.flush.current.mockImplementationOnce(async () => {
    scope.persisted.current = body;
    scope.sha.current = "sha-after";
    return true;
  });
  await writer.save(target, source, actualAnchor);
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_chapter_research_save", {
    projectId: "book", chapterId: "chapter", expectedContentSha256: "sha-after", source, anchor: actualAnchor,
  });
  expect(writer.locate({ ...record, anchor: actualAnchor })).toBe(true);
  expect(scope.resume).toHaveBeenCalledExactlyOnceWith(actualAnchor);
  scope.current.current = body + "未保存";
  expect(writer.locate({ ...record, anchor: actualAnchor })).toBe(false);
});

it("保存过程中切章或正文冲突时不写来源，也不向新章节提交", async () => {
  const { scope, writer, actualAnchor } = editor();
  const target = writer.capture();
  scope.flush.current.mockResolvedValueOnce(false);
  await expect(writer.save(target, source, actualAnchor)).rejects.toThrow(/尚未保存/);
  scope.flush.current.mockImplementationOnce(async () => { scope.chapterRef.current = "other"; return true; });
  await expect(writer.save(target, source, actualAnchor)).rejects.toThrow(/版本已变化/);
  expect(api.invoke).not.toHaveBeenCalled();
});

it("保存失败保留调研说明和来源，作者可明确改为关联整章", async () => {
  const writer = {
    capture: vi.fn(() => ({ manuscript: body, anchor })),
    save: vi.fn().mockRejectedValueOnce(new Error("来源笔记版本已变化")).mockResolvedValueOnce(undefined),
    locate: vi.fn(),
  };
  render(<ChapterResearchPanel projectId="book" chapterId="chapter" writer={writer} canRecord onNotice={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "记录调研来源" }));
  const dialog = screen.getByRole("dialog", { name: "记录调研来源" });
  expect((within(dialog).getByLabelText("关联正文选段") as HTMLTextAreaElement).value).toBe(anchor.text);
  fireEvent.click(await within(dialog).findByRole("button", { name: note.title }));
  const input = await within(dialog).findByLabelText("笔记原文：" + note.title) as HTMLTextAreaElement;
  fireEvent.focus(input);
  input.setSelectionRange(input.value.indexOf(source.sourceExcerpts[0]), input.value.length);
  fireEvent.select(input);
  fireEvent.click(within(dialog).getByRole("button", { name: "追加选中文字" }));
  const conclusion = within(dialog).getByLabelText("摘录或我的结论") as HTMLTextAreaElement;
  fireEvent.change(conclusion, { target: { value: source.appliedText } });
  const save = () => fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  save();
  await within(dialog).findByRole("alert");
  expect(conclusion.value).toBe(source.appliedText);
  expect(writer.save).toHaveBeenNthCalledWith(1, { manuscript: body, anchor }, source, anchor);
  fireEvent.click(within(dialog).getByRole("checkbox", { name: "关联整章" }));
  save();
  await screen.findByText(/已保存.海潮笔记/);
  expect(writer.save).toHaveBeenNthCalledWith(2, { manuscript: body, anchor }, source, null);
});

it("整本历史保留已删除章节的选段，禁用失效位置与已解除关联的原笔记", async () => {
  api.invoke.mockResolvedValue({ items: [{ ...record, chapterAvailable: false, locationCurrent: false, sourceAvailable: false }], hasMore: false });
  render(<ChapterResearchHistory projectId="book" chapterId={null} onNotice={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "本书正文调研记录" }));
  fireEvent.click(await screen.findByText("正文选段 · 海潮笔记"));
  expect(screen.getByText(/章节已删除/)).toBeTruthy();
  expect((screen.getByLabelText("登记时的正文选段") as HTMLTextAreaElement).value).toBe(anchor.text);
  expect(screen.queryByRole("button", { name: "定位正文选段" })).toBeNull();
  expect(screen.queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_chapter_research_list", {
    projectId: "book", chapterId: null, limit: 12, offset: 0,
  });
});
