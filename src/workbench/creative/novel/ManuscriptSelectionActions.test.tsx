/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { issue, round } from "./reviewCliFixtures";
import { ManuscriptSelectionActions } from "./ManuscriptSelectionActions";

const api = vi.hoisted(() => ({
  read: vi.fn(), load: vi.fn(), create: vi.fn(), save: vi.fn(),
  flush: vi.fn(), notify: vi.fn(), resume: vi.fn(), open: vi.fn(), locate: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./reviewIpc", () => ({
  novelReviewSnapshot: api.load, novelReviewRoundSave: api.create, novelReviewIssueSave: api.save,
}));

const chapter = { id: "ch1", projectId: "p1", title: "第二卷 / 第一章", volumeId: "v2" };
const quote = "雨夜𠮷舟\n返航";
const content = "🌊" + quote + "。";
function Writer({ draft = content, readOnly = false, id = chapter.id, emptyGuide = false }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  return <>
    <ManuscriptSelectionActions key={id} chapter={{ ...chapter, id }} editor={editor} draft={draft}
      disabled={false} readOnly={readOnly} emptyGuide={emptyGuide} flush={{ current: api.flush }} onNotice={api.notify}
      onResume={api.resume} onOpenIssue={api.open} onLocateIssue={api.locate} />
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

it("按需汇总各轮本章问题，排除他书、同名他章和失效轮次，按风险排序并按 ID 打开", async () => {
  const second = { ...round, id: "r2", name: "全书二校", scopeKind: "book" };
  api.load.mockResolvedValueOnce({ rounds: [round, second], issues: [
    issue({ status: "accepted" }),
    issue({ id: "other", chapterId: "ch2" }),
    issue({ id: "outside", projectId: "p2" }),
    issue({ id: "lost", roundId: "deleted" }),
    issue({ id: "closed", title: "旧稿问题", status: "fixed", severity: "critical" }),
    issue({ id: "urgent", roundId: second.id, roundName: second.name, severity: "critical",
      evidence: "甲板的灯", status: "in_progress" }),
  ] });
  render(<Writer />);
  expect(api.load).not.toHaveBeenCalled();
  fireEvent.click(button("本章问题"));
  await screen.findByText("未关闭 2");
  expect(api.load).toHaveBeenCalledWith("p1");
  const ids = () => screen.queryAllByRole("button", { name: /^打开问题 / }).map(el => el.getAttribute("data-issue-id"));
  expect(ids()).toEqual(["urgent", "issue-1"]);
  const search = screen.getByLabelText("搜索本章问题");
  fireEvent.change(search, { target: { value: " 甲板 " } });
  expect(ids()).toEqual(["urgent"]);
  fireEvent.change(search, { target: { value: "旧稿" } });
  expect(screen.getByText("没有匹配的问题")).toBeTruthy();
  fireEvent.click(button("全部 3"));
  expect(ids()).toEqual(["closed"]);
  fireEvent.change(search, { target: { value: "" } });
  expect(ids()).toEqual(["urgent", "issue-1", "closed"]);
  fireEvent.click(button("打开问题 灯的颜色不一致 · 全书二校"));
  await waitFor(() => expect(api.open).toHaveBeenCalledWith("urgent"));
  expect(api.flush).toHaveBeenCalledOnce();
  expect(api.save).not.toHaveBeenCalled();
});

it("空白稿和只读稿可查阅，读取失败可重试，全部已关闭时能查看历史", async () => {
  api.load.mockRejectedValueOnce(new Error("读取失败"))
    .mockResolvedValueOnce({ rounds: [], issues: [] })
    .mockResolvedValueOnce({ rounds: [round], issues: [issue({ status: "wont_fix" })] });
  render(<Writer draft="" emptyGuide readOnly />);
  expect(screen.queryByRole("button", { name: "记为审校问题" })).toBeNull();
  fireEvent.click(button("本章问题"));
  await screen.findByText("读取失败");
  fireEvent.click(button("重试"));
  await screen.findByText("本章暂无审校问题");
  expect(screen.queryByText(/选中文字/)).toBeNull();
  fireEvent.click(button("刷新"));
  await screen.findByText("本章问题已全部关闭");
  fireEvent.click(button("查看全部"));
  expect(screen.getByText("灯的颜色不一致")).toBeTruthy();
  fireEvent.click(button("返回正文"));
  expect(api.flush).not.toHaveBeenCalled();
  expect(api.resume).toHaveBeenCalledOnce();
});

it("保存冲突留在本章，换章后迟到的保存成功不得跳回上一章问题", async () => {
  let finish!: (saved: boolean) => void;
  api.load.mockResolvedValue({ rounds: [round], issues: [issue()] });
  api.flush.mockResolvedValueOnce(false).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<Writer />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByText("灯的颜色不一致"));
  await screen.findByText(/正文尚未保存/);
  expect(api.open).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("灯的颜色不一致"));
  expect(button("返回正文")).toHaveProperty("disabled", true);
  view.rerender(<Writer id="ch2" />);
  await act(async () => finish(true));
  expect(api.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

const locateLabel = "定位原文 灯的颜色不一致 · " + round.name;

it("定位只查当前草稿，保留 Unicode 选区并绑定返回问题，不为查找读库或提交正文", async () => {
  api.load.mockResolvedValueOnce({ rounds: [round], issues: [
    issue({ evidence: quote.replace("\n", "\r\n") }),
    issue({ id: "empty", title: "无原句", evidence: "  " }),
  ] });
  render(<Writer draft={"尚未保存" + content} />);
  fireEvent.click(button("本章问题"));
  const locate = await screen.findByRole("button", { name: locateLabel });
  expect(screen.getAllByRole("button", { name: /^定位原文 / })).toHaveLength(1);
  fireEvent.click(locate);
  expect(api.resume).toHaveBeenCalledWith({ start: 6, end: 6 + quote.length, text: quote });
  expect(api.locate).toHaveBeenCalledWith(chapter.id, "issue-1");
  expect(api.flush).not.toHaveBeenCalled();
  expect(api.read).not.toHaveBeenCalled();
  expect(api.open).not.toHaveBeenCalled();
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("重复原句由作者分页选择，末页单项也不会自动定位，归档书仍可查找", async () => {
  api.load.mockResolvedValueOnce({ rounds: [round], issues: [issue({ evidence: "甲甲" })] });
  render(<Writer draft={"甲".repeat(22)} readOnly />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: locateLabel }));
  fireEvent.click(button("下一页"));
  expect(api.resume).not.toHaveBeenCalled();
  expect(api.locate).not.toHaveBeenCalled();
  fireEvent.click(button("定位第 21 处"));
  expect(api.resume).toHaveBeenCalledWith({ start: 20, end: 22, text: "甲甲" });
  expect(api.save).not.toHaveBeenCalled();
});

it("待选择时正文变化，旧偏移即使仍命中相同字样也须重新查找", async () => {
  api.load.mockResolvedValueOnce({ rounds: [round], issues: [issue({ evidence: "甲" })] });
  const view = render(<Writer draft="甲甲" />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: locateLabel }));
  view.rerender(<Writer draft="甲甲乙" />);
  editor().value = "甲甲乙";
  fireEvent.click(button("定位第 2 处"));
  expect(screen.getByRole("alert").textContent).toContain("正文已变化");
  expect(api.resume).not.toHaveBeenCalled();
  expect(api.locate).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button(locateLabel));
  fireEvent.click(button(locateLabel));
  fireEvent.click(button("定位第 2 处"));
  expect(api.resume).toHaveBeenCalledWith({ start: 1, end: 2, text: "甲" });
});

it("找不到原句时可返回原筛选并恢复焦点，也能打开问题详情", async () => {
  api.load.mockResolvedValueOnce({ rounds: [round], issues: [issue({ evidence: "旧稿原句", status: "fixed" })] });
  render(<Writer />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByText("查看全部"));
  fireEvent.change(screen.getByLabelText("搜索本章问题"), { target: { value: "旧稿" } });
  fireEvent.click(button(locateLabel));
  expect(screen.getByText(/当前正文中未找到这段原文/)).toBeTruthy();
  fireEvent.click(button("返回问题列表"));
  expect(screen.getByDisplayValue("旧稿")).toBeTruthy();
  expect(document.activeElement).toBe(button(locateLabel));
  expect(api.resume).not.toHaveBeenCalled();
  fireEvent.click(button(locateLabel));
  fireEvent.click(button("查看问题详情"));
  await waitFor(() => expect(api.open).toHaveBeenCalledWith("issue-1"));
  expect(api.locate).not.toHaveBeenCalled();
});
