/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useRef, useState } from "react";
import { createHash, webcrypto } from "node:crypto";
import type { AnnotationWrite } from "./annotationIpc";
import { ManuscriptAnnotations, type AnnotationCapture } from "./ManuscriptAnnotations";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { issue, round } from "./reviewCliFixtures";
import { ManuscriptSelectionActions } from "./ManuscriptSelectionActions";

const api = vi.hoisted(() => ({
  read: vi.fn(), load: vi.fn(), create: vi.fn(), save: vi.fn(), annotations: vi.fn(), annotationWrite: vi.fn(), annotationKindVersion: vi.fn(),
  flush: vi.fn(), notify: vi.fn(), resume: vi.fn(), open: vi.fn(), locate: vi.fn(),
}));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: api.read }));
vi.mock("./annotationIpc", () => ({
  novelAnnotationKindVersion: api.annotationKindVersion, novelAnnotationList: api.annotations, novelAnnotationWrite: api.annotationWrite,
}));
vi.mock("./reviewIpc", () => ({
  novelReviewSnapshot: api.load, novelReviewRoundSave: api.create, novelReviewIssueSave: api.save,
}));

const chapter = { id: "ch1", projectId: "p1", title: "第二卷 / 第一章", volumeId: "v2" };
const quote = "雨夜𠮷舟\n返航";
const content = "🌊" + quote + "。";
function Writer({ draft = content, readOnly = false, id = chapter.id, emptyGuide = false }) {
  const editor = useRef<HTMLTextAreaElement>(null);
  const [panel, setPanel] = useState<{ id: string; capture: AnnotationCapture | null } | null>(null);
  return <>
    <ManuscriptSelectionActions key={id} chapter={{ ...chapter, id }} editor={editor} draft={draft}
      disabled={false} readOnly={readOnly} emptyGuide={emptyGuide} flush={{ current: api.flush }} onNotice={api.notify}
      onResume={api.resume} onOpenIssue={api.open} onLocateIssue={api.locate}
      annotationsOpen={panel?.id === id} onOpenAnnotations={capture => setPanel({ id, capture })} />
    {panel?.id === id && <ManuscriptAnnotations key={"annotations:"+id} projectId={chapter.projectId} chapterId={id}
      chapterTitle={chapter.title} draft={draft} capture={panel.capture} readOnly={readOnly}
      onClose={() => setPanel(null)} />}
    <textarea aria-label="正文" ref={editor} defaultValue={draft} readOnly={readOnly} />
  </>;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.load.mockResolvedValue({ rounds: [round] });
  api.read.mockResolvedValue({ chapter: { ...chapter, content: content.replace("\n", "\r\n") } });
  api.flush.mockResolvedValue(true);
  api.annotations.mockResolvedValue([]);
  api.annotationKindVersion.mockResolvedValue(2);
  api.create.mockResolvedValue(round);
  api.save.mockResolvedValue(issue({ title: "核对人名", evidence: quote }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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

it("正文工具和新增摘录使用不同语义的图标，保留统一尺寸和可访问名称", () => {
  render(<Writer />);
  const entries = [
    ["记为审校问题", "lucide-file-plus2"],
    ["本章批注", "lucide-message-square-text"],
    ["摘录选中文字", "lucide-quote"],
    ["本章问题", "lucide-list-checks"],
  ];
  for (const [name, iconClass] of entries) {
    const tool = button(name);
    const icon = tool.querySelector("svg");
    expect(icon?.classList.contains(iconClass)).toBe(true);
    expect(icon?.getAttribute("width")).toBe("14");
    expect(icon?.getAttribute("height")).toBe("14");
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(tool.getAttribute("data-tip")).toBeTruthy();
  }
});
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

it("定位后按原筛选跨轮逐条核对，重新按当前草稿算偏移，首尾停止且退出不改变问题", async () => {
  const other = { ...round, id: "round-2", name: "二校" };
  api.load.mockResolvedValue({ rounds: [round, other], issues: [
    issue({ title: "核灯 · 蓝", evidence: "蓝", severity: "critical" }),
    issue({ id: "skip", title: "检查地名", evidence: "港口" }),
    issue({ id: "green", title: "核灯 · 绿", evidence: "绿", severity: "low",
      roundId: other.id, roundName: other.name, status: "fixed" }),
  ] });
  const view = render(<Writer draft="蓝，港口，绿" />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByText("全部 3"));
  fireEvent.change(screen.getByLabelText("搜索本章问题"), { target: { value: "核灯" } });
  fireEvent.click(button("定位原文 核灯 · 蓝 · " + round.name));
  expect(button("上一条本章问题")).toHaveProperty("disabled", true);
  expect(button("本章问题").textContent).toContain("1/2");
  const changed = "灯光已改，港口，绿";
  view.rerender(<Writer draft={changed} />);
  editor().value = changed;
  fireEvent.click(button("下一条本章问题"));
  expect(api.resume).toHaveBeenLastCalledWith({ start: changed.length - 1, end: changed.length, text: "绿" });
  expect(api.locate).toHaveBeenLastCalledWith("ch1", "green");
  expect(button("下一条本章问题")).toHaveProperty("disabled", true);
  expect(api.load).toHaveBeenCalledOnce();
  fireEvent.click(button("本章问题"));
  await screen.findByDisplayValue("核灯");
  expect(button("全部 3").getAttribute("aria-pressed")).toBe("true");
  expect(button("打开问题 核灯 · 绿 · 二校").getAttribute("aria-current")).toBe("true");
  expect(document.activeElement).toBe(button("定位原文 核灯 · 绿 · 二校"));
  fireEvent.click(button("返回正文"));
  fireEvent.click(button("上一条本章问题"));
  expect(screen.getByText(/当前正文中未找到这段原文/)).toBeTruthy();
  fireEvent.click(button("返回正文"));
  expect(api.locate).toHaveBeenCalledTimes(2);
  expect(button("本章问题").textContent).toContain("2/2");
  fireEvent.click(button("结束本章核对"));
  expect(screen.queryByRole("group", { name: "本章逐条核对" })).toBeNull();
  fireEvent.click(button("本章问题"));
  await screen.findByText("未关闭 2");
  expect(screen.getByLabelText("搜索本章问题")).toHaveProperty("value", "");
  expect(api.flush).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
});

it("无原文与重复证据不替作者选择，明确定位后更新返回对象，换章即退出", async () => {
  api.load.mockResolvedValue({ rounds: [round], issues: [
    issue({ evidence: "甲" }), issue({ id: "none", evidence: "", title: "无原文" }),
    issue({ id: "many", evidence: "乙", title: "多处" }),
  ] });
  const view = render(<Writer draft="甲乙乙" />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: locateLabel }));
  fireEvent.click(button("下一条本章问题"));
  expect(screen.getByText(/没有原文证据/)).toBeTruthy();
  fireEvent.click(button("下一条问题"));
  expect(api.locate).toHaveBeenCalledOnce();
  fireEvent.click(button("定位第 2 处"));
  expect(api.locate).toHaveBeenLastCalledWith("ch1", "many");
  expect(api.resume).toHaveBeenLastCalledWith({ start: 2, end: 3, text: "乙" });
  expect(button("本章问题").textContent).toContain("3/3");
  view.rerender(<Writer id="ch2" draft="甲乙乙" />);
  expect(screen.queryByRole("button", { name: "上一条本章问题" })).toBeNull();
  expect(api.load).toHaveBeenCalledOnce();
});

it("重读时当前问题已关闭，不把原序号交给另一条，也不再次选中正文", async () => {
  const rest = issue({ id: "other", evidence: "乙", title: "另一个问题" });
  api.load.mockResolvedValueOnce({ rounds: [round], issues: [issue({ evidence: "甲" }), rest] })
    .mockResolvedValueOnce({ rounds: [round], issues: [issue({ evidence: "甲", status: "fixed" }), rest] });
  render(<Writer draft="甲乙" />);
  fireEvent.click(button("本章问题"));
  fireEvent.click(await screen.findByRole("button", { name: locateLabel }));
  fireEvent.click(button("本章问题"));
  await screen.findByText("另一个问题");
  expect(screen.queryByRole("button", { current: true })).toBeNull();
  fireEvent.click(button("返回正文"));
  expect(screen.queryByRole("group", { name: "本章逐条核对" })).toBeNull();
  expect(api.locate).toHaveBeenCalledOnce();
});

it("本章批注工具入口沿用当前项目和章节，切章关闭旧批注而不启动审校流程", async () => {
  const view = render(<Writer draft="原文" />);
  editor().setSelectionRange(0, 2);
  fireEvent.click(button("本章批注"));
  expect(await screen.findByRole("region", { name: "本章批注" })).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "本章批注" })).toBeNull();
  await screen.findByText("本章暂无批注或摘录");
  expect(api.annotations).toHaveBeenCalledWith("p1", "ch1");
  expect(api.load).not.toHaveBeenCalled();
  view.rerender(<Writer id="ch2" draft="另一章" />);
  expect(screen.queryByRole("region", { name: "本章批注" })).toBeNull();
  fireEvent.click(button("本章批注"));
  await waitFor(() => expect(api.annotations).toHaveBeenLastCalledWith("p1", "ch2"));
});

it("选中文字后摘录在同一右侧检查器编辑，空想法通过实际同步写入口保存一次，正文不改写", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const draft = "第一段\n\n摘录文本";
  const quote = "摘录文本";
  api.annotationWrite.mockImplementationOnce(async (request: AnnotationWrite) => {
    api.annotations.mockResolvedValue([{ entity: "novel_annotation", id: request.id, rev: 1,
      deleted: false, updated_at: request.fields.timestamp, fields: request.fields }]);
    return { ack: [request.operationId], conflicts: [] };
  });
  render(<Writer draft={draft} />);
  editor().setSelectionRange(draft.indexOf(quote), draft.length);
  fireEvent.click(button("摘录选中文字"));
  expect(await screen.findByRole("textbox", { name: "摘录想法（可选）" })).toHaveProperty("value", "");
  expect(screen.getByRole("region", { name: "本章批注" })).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.annotationWrite).not.toHaveBeenCalled();
  fireEvent.click(button("保存摘录"));
  await screen.findByText("第 2 段 · 摘录");
  expect(api.annotationWrite).toHaveBeenCalledTimes(1);
  expect(api.annotationWrite.mock.calls[0][0]).toMatchObject({projectId:"p1",chapterId:"ch1",baseRevision:0,deleted:false,
    fields:{projectId:"p1",chapterId:"ch1",paragraphIndex:1,excerpt:quote,note:"",kind:"excerpt",
      anchorHash:createHash("sha256").update(quote).digest("hex"),
      chapterHash:createHash("sha256").update(draft).digest("hex")}});
  expect(editor().value).toBe(draft);
  expect(api.load).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "AI 修改" })).toBeNull();
});

it("不可核对选段不会打开摘录编辑器或写入；归档保持只读", () => {
  const draft = "第一段\n" + "字".repeat(121);
  const view = render(<Writer draft={draft} />);
  editor().setSelectionRange(0, 0);
  fireEvent.click(button("摘录选中文字"));
  editor().setSelectionRange(0, draft.length);
  fireEvent.click(button("摘录选中文字"));
  editor().setSelectionRange(4, draft.length);
  fireEvent.click(button("摘录选中文字"));
  expect(api.notify).toHaveBeenCalledTimes(3);
  expect(api.annotations).not.toHaveBeenCalled();
  expect(api.annotationWrite).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "本章批注" })).toBeNull();
  view.rerender(<Writer draft={draft} readOnly />);
  expect(screen.queryByRole("button", { name: "摘录选中文字" })).toBeNull();
});

it("顶栏摘录遇到重复引文明确提示，扩大到唯一上下文后仍走原同步摘录编辑器", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const text = "重复原文，重复原文！";
  render(<Writer draft={text} />);
  editor().setSelectionRange(0, 4);
  fireEvent.click(button("摘录选中文字"));
  expect(api.notify).toHaveBeenCalledWith("info", expect.stringContaining("引文在本段重复出现"));
  expect(api.annotationWrite).not.toHaveBeenCalled();
  expect(screen.queryByRole("region", { name: "本章批注" })).toBeNull();

  editor().setSelectionRange(5, 10);
  fireEvent.click(button("摘录选中文字"));
  await screen.findByRole("textbox", { name: "摘录想法（可选）" });
  expect(api.annotationWrite).not.toHaveBeenCalled();
  expect(editor().value).toBe(text);
});
