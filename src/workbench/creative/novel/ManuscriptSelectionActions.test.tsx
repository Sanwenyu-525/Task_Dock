/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { issue, round } from "./reviewCliFixtures";
import { ManuscriptSelectionActions } from "./ManuscriptSelectionActions";

const api = vi.hoisted(() => ({
  read: vi.fn(), load: vi.fn(), create: vi.fn(), save: vi.fn(),
  flush: vi.fn(), notify: vi.fn(), resume: vi.fn(), open: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./reviewIpc", () => ({
  novelReviewSnapshot: api.load, novelReviewRoundSave: api.create, novelReviewIssueSave: api.save,
}));

const chapter = { id: "ch1", projectId: "p1", title: "第二卷 / 第一章", volumeId: "v2" };
const quote = "雨夜𠮷舟\n返航";
const content = "🌊" + quote + "。";
function Writer({ draft = content, readOnly = false, id = chapter.id }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  return <>
    <ManuscriptSelectionActions key={id} chapter={{ ...chapter, id }} editor={editor} draft={draft}
      disabled={false} readOnly={readOnly} flush={{ current: api.flush }} onNotice={api.notify}
      onResume={api.resume} onOpenIssue={api.open} />
    <textarea aria-label="正文" ref={editor} defaultValue={draft} readOnly={readOnly} />
  </>;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.load.mockResolvedValue({ rounds: [round] });
  api.read.mockResolvedValue({ chapter: { ...chapter, content: content.replace("\n", "\r\n") } });
  api.flush.mockResolvedValue(true);
  api.create.mockResolvedValue(round);
  api.save.mockResolvedValue(issue({ title: "核对人名", evidence: quote }));
});
afterEach(cleanup);

const button = (name: string) => screen.getByRole("button", { name });
const editor = () => screen.getByLabelText<HTMLTextAreaElement>("正文");
const title = () => screen.getByRole<HTMLInputElement>("textbox", { name: "问题标题" });
const submit = () => fireEvent.click(button("登记问题"));
function start() {
  editor().setSelectionRange(2, 2 + quote.length);
  fireEvent.click(button("记为审校问题"));
  fireEvent.change(title(), { target: { value: "核对人名" } });
}
async function ready() {
  start();
  await screen.findByRole("combobox", { name: "审校轮次" });
}

it("先选择非空正文，证据按 Unicode 字符计数，超长时不截断也不请求轮次", async () => {
  const draft = "𠮷".repeat(4001);
  render(<Writer draft={draft} />);
  fireEvent.click(button("记为审校问题"));
  expect(api.notify).toHaveBeenCalledWith("info", expect.stringContaining("先在正文中选中"));
  editor().select();
  fireEvent.click(button("记为审校问题"));
  expect(api.notify).toHaveBeenCalledWith("info", expect.stringContaining("4000"));
  expect(api.load).not.toHaveBeenCalled();
  editor().setSelectionRange(0, 8000);
  fireEvent.click(button("记为审校问题"));
  expect(await screen.findByDisplayValue("𠮷".repeat(4000))).toBeTruthy();
  await screen.findByRole("combobox", { name: "审校轮次" });
});

it("只列出可登记的本书、本卷和本章轮次，多个可用时须明确选择", async () => {
  const rows = [
    round, { scopeKind: "book" }, { scopeKind: "volume", scopeVolumeId: "v2" },
    { projectId: "p2" }, { scopeValid: false }, { status: "completed" }, { status: "cancelled" },
    { scopeChapterId: "ch2" }, { scopeKind: "volume", scopeVolumeId: "v3" }, { scopeKind: "scene" },
  ].map((extra, i) => ({ ...round, ...extra, id: "r" + i, name: "轮次" + i }));
  api.load.mockResolvedValueOnce({ rounds: rows });
  render(<Writer />);
  await ready();
  expect(button("登记问题")).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("combobox", { name: "审校轮次" }));
  const options = await screen.findAllByRole("option");
  expect(options).toHaveLength(3);
  fireEvent.click(screen.getByRole("option", { name: /轮次2/ }));
  submit();
  await screen.findByRole("dialog", { name: "已登记审校问题" });
  expect(api.save).toHaveBeenCalledWith("p1", expect.objectContaining({
    roundId: "r2", chapterId: "ch1", title: "核对人名", evidence: quote,
    source: "human", status: "open", issueType: "proofread", severity: "medium", revisionId: null,
  }));
  expect(dirtyModuleGuard()).toBeNull();
  fireEvent.click(button("查看审校问题"));
  expect(api.open).toHaveBeenCalledWith("issue-1");
});

it("无轮次时就地新建，失败后可重试，未丢失标题与原文，回正文恢复原始选区", async () => {
  api.load.mockResolvedValueOnce({ rounds: [] });
  api.create.mockRejectedValueOnce(new Error("创建未成功"));
  render(<Writer />);
  start();
  await screen.findByText(/暂无可用轮次/);
  expect(dirtyModuleGuard()?.label()).toBe("选段审校问题");
  fireEvent.click(button("新建审校轮次"));
  const nested = within(screen.getByRole("dialog", { name: "新建审校轮次" }));
  fireEvent.change(nested.getByRole("textbox"), { target: { value: "二校" } });
  fireEvent.click(nested.getByRole("button", { name: "创建并选中" }));
  await nested.findByText(/创建未成功/);
  fireEvent.click(nested.getByRole("button", { name: "创建并选中" }));
  await screen.findByRole("combobox", { name: "审校轮次" });
  expect(api.create).toHaveBeenLastCalledWith("p1", expect.objectContaining({ name: "二校", scopeKind: "chapter", scopeChapterId: "ch1" }));
  expect(title().value).toBe("核对人名");
  const evidence = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "原文摘录" });
  expect(evidence.readOnly).toBe(true);
  expect(evidence.value).toBe(quote);
  expect(api.save).not.toHaveBeenCalled();
  submit();
  fireEvent.click(await screen.findByRole("button", { name: "回正文续写" }));
  expect(api.resume).toHaveBeenCalledWith({ start: 2, end: 2 + quote.length, text: quote });
});

it("保存冲突、外部改稿、移卷或切书都不能将旧选段登记到其他稿件", async () => {
  api.flush.mockResolvedValueOnce(false);
  api.read.mockResolvedValueOnce({ chapter: { ...chapter, content: "外部修改" } })
    .mockResolvedValueOnce({ chapter: { ...chapter, content, volumeId: "v3" } })
    .mockResolvedValueOnce({ chapter: { ...chapter, content, projectId: "p2" } });
  render(<Writer />);
  await ready();
  submit();
  await screen.findByText(/正文尚未保存/);
  expect(api.read).not.toHaveBeenCalled();
  for (let i = 0; i < 3; i++) {
    submit();
    await screen.findByText(/章节或原文已经变化/);
  }
  expect(api.read).toHaveBeenCalledTimes(3);
  expect(api.save).not.toHaveBeenCalled();
  expect(title().value).toBe("核对人名");
});

it("轮次读取失败重试保留标题，重复点击只触发一次保存，换章后丢弃迟到读取", async () => {
  let finish!: (value: unknown) => void;
  api.load.mockRejectedValueOnce(new Error("轮次读取失败"));
  api.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<Writer />);
  start();
  fireEvent.click(await screen.findByRole("button", { name: "重新读取轮次" }));
  await screen.findByRole("combobox", { name: "审校轮次" });
  expect(title().value).toBe("核对人名");
  const form = title().closest("form")!;
  fireEvent.submit(form);
  fireEvent.submit(form);
  await waitFor(() => expect(api.read).toHaveBeenCalledOnce());
  expect(api.flush).toHaveBeenCalledOnce();
  view.rerender(<Writer id="ch2" />);
  await act(async () => finish({ chapter: { ...chapter, content } }));
  expect(api.save).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(dirtyModuleGuard()).toBeNull();
});

it("只读稿不提供登记，已开表单遇到归档不允许提交", async () => {
  const view = render(<Writer readOnly />);
  expect(screen.queryByRole("button", { name: "记为审校问题" })).toBeNull();
  view.rerender(<Writer />);
  await ready();
  view.rerender(<Writer readOnly />);
  expect(button("登记问题")).toHaveProperty("disabled", true);
  expect(button("新建审校轮次")).toHaveProperty("disabled", true);
  expect(api.save).not.toHaveBeenCalled();
});
