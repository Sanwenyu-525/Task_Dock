/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

const volumes = [{ id: "v1", title: "潮起", sortOrder: 0 }, { id: "v2", title: "潮落", sortOrder: 1 }];
const chapters = ["v1", "v1", "v2"].map((volumeId, index) => ({
  id: "c" + index, projectId: "book", volumeId, title: "渡口", sortOrder: index, wordCount: 9,
  createdAt: record.createdAt, updatedAt: record.createdAt,
}));

function openHistory() {
  fireEvent.click(screen.getByRole("button", { name: "本书正文调研记录" }));
  return within(screen.getByRole("dialog", { name: "本书正文调研记录" }));
}

async function expandRecord(dialog: ReturnType<typeof within>, location: RegExp) {
  const row = (await dialog.findByText(location)).closest("details")!;
  fireEvent.click(row.querySelector("summary")!);
  return within(row);
}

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
  render(<ChapterResearchHistory projectId="book" chapterId={null} chapters={chapters} volumes={volumes} onOpenChapter={vi.fn()} onNotice={vi.fn()} />);
  openHistory();
  fireEvent.click(await screen.findByText("正文选段 · 海潮笔记"));
  expect(screen.getByText(/章节已删除/)).toBeTruthy();
  expect((screen.getByLabelText("登记时的正文选段") as HTMLTextAreaElement).value).toBe(anchor.text);
  expect(screen.queryByRole("button", { name: "定位正文选段" })).toBeNull();
  expect(screen.queryByRole("button", { name: /打开(当前|章节)正文/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_chapter_research_list", {
    projectId: "book", chapterId: null, limit: 12, offset: 0,
  });
});

it("全书摘要区分同卷与跨卷同名章，旧选段和整章记录只提供对应操作", async () => {
  const items = chapters.map(({ id }, index) => ({
    ...record, id: "r" + index, chapterId: id, locationCurrent: index !== 1, anchor: index === 2 ? null : anchor,
  }));
  api.invoke.mockResolvedValue({ items, hasMore: false });
  const open = vi.fn().mockResolvedValue(true);
  const view = render(<ChapterResearchHistory projectId="book" chapterId={null} chapters={chapters} volumes={volumes} onOpenChapter={open} onNotice={vi.fn()} />);
  const dialog = openHistory();
  const current = await expandRecord(dialog, /潮起 \/ 渡口（目录第 1 项）/);
  expect(current.getByRole("button", { name: "定位正文选段" })).toBeTruthy();
  const stale = await expandRecord(dialog, /潮起 \/ 渡口（目录第 2 项）/);
  expect(stale.getByText(/正文版本已变化/)).toBeTruthy();
  expect(stale.queryByRole("button", { name: "定位正文选段" })).toBeNull();
  expect(stale.getByRole("button", { name: "打开当前正文" })).toBeTruthy();
  const whole = await expandRecord(dialog, /潮落 \/ 渡口/);
  view.rerender(<ChapterResearchHistory projectId="book" chapterId={null} chapters={chapters}
    volumes={[volumes[0], { ...volumes[1], title: "回潮" }]} onOpenChapter={open} onNotice={vi.fn()} />);
  await whole.findByText(/回潮 \/ 渡口/);
  fireEvent.click(whole.getByRole("button", { name: "打开章节正文" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(open).toHaveBeenCalledExactlyOnceWith(items[2], expect.any(AbortSignal));
});

it("打开失败保留原记录，支持重试；等待时连点只产生一次请求", async () => {
  api.invoke.mockResolvedValue({ items: [record], hasMore: false });
  let settle!: (opened: boolean) => void;
  const open = vi.fn().mockImplementationOnce(() => new Promise<boolean>(resolve => { settle = resolve; }))
    .mockRejectedValueOnce(new Error("当前章节尚未保存")).mockResolvedValueOnce(true);
  render(<ChapterResearchHistory projectId="book" chapterId={null} onOpenChapter={open} onNotice={vi.fn()} />);
  const row = await expandRecord(openHistory(), /第一章 · 笔记/);
  const button = row.getByRole("button", { name: "定位正文选段" }) as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(open).toHaveBeenCalledTimes(1);
  await act(async () => settle(false));
  expect(row.getByRole("alert").textContent).toMatch(/请重试/);
  fireEvent.click(button);
  expect((await row.findByRole("alert")).textContent).toContain("当前章节尚未保存");
  expect((row.getByLabelText("登记时的正文选段") as HTMLTextAreaElement).value).toBe(anchor.text);
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("另选章节或切书会取消上一次打开，迟到的成功或报错不会关闭新记录", async () => {
  const first = { ...record, chapterId: "c0" };
  const second = { ...record, id: "r2", chapterId: "c2", anchor: null };
  api.invoke.mockResolvedValue({ items: [first, second], hasMore: false });
  let resolveFirst!: (opened: boolean) => void;
  let rejectSecond!: (cause: Error) => void;
  const open = vi.fn().mockImplementationOnce(() => new Promise<boolean>(resolve => { resolveFirst = resolve; }))
    .mockImplementationOnce(() => new Promise<boolean>((_, reject) => { rejectSecond = reject; }));
  const props = { chapterId: null, chapters, volumes, onOpenChapter: open, onNotice: vi.fn() };
  const view = render(<ChapterResearchHistory projectId="book" {...props} />);
  const dialog = openHistory();
  const a = await expandRecord(dialog, /潮起 \/ 渡口/);
  const b = await expandRecord(dialog, /潮落 \/ 渡口/);
  fireEvent.click(a.getByRole("button", { name: "定位正文选段" }));
  const firstSignal = open.mock.calls[0][1] as AbortSignal;
  fireEvent.click(b.getByRole("button", { name: "打开章节正文" }));
  expect(firstSignal.aborted).toBe(true);
  await act(async () => resolveFirst(true));
  expect(b.getByRole("button", { name: "正在打开正文…" })).toBeTruthy();
  expect(a.getByRole("button", { name: "定位正文选段" })).toBeTruthy();
  const secondSignal = open.mock.calls[1][1] as AbortSignal;
  view.rerender(<ChapterResearchHistory projectId="other" {...props} />);
  expect(secondSignal.aborted).toBe(true);
  await expandRecord(openHistory(), /潮落 \/ 渡口/);
  await act(async () => rejectSecond(new Error("旧书读取失败")));
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("归档后仍可从本章调研记录定位已有选段", async () => {
  api.invoke.mockResolvedValue({ items: [record], hasMore: false });
  const writer = { capture: vi.fn(), save: vi.fn(), locate: vi.fn(() => true) };
  render(<ChapterResearchPanel projectId="book" chapterId="chapter" writer={writer} canRecord={false} onNotice={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "本章调研记录" }));
  const dialog = within(screen.getByRole("dialog", { name: "本章调研记录" }));
  const row = await expandRecord(dialog, /第一章 · 笔记/);
  fireEvent.click(row.getByRole("button", { name: "定位正文选段" }));
  expect(writer.locate).toHaveBeenCalledExactlyOnceWith(record);
  expect(screen.queryByRole("dialog")).toBeNull();
});
