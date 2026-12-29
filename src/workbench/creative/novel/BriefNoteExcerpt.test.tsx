/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceResourceLink, WorkspaceResourcePage } from "../../../lib/contracts/models";
import type { NovelStoryBrief } from "./storyPlanning";

const api = vi.hoisted(() => ({ list: vi.fn(), invoke: vi.fn(), save: vi.fn(), saveWithAdoptions: vi.fn() }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: api.list }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));
vi.mock("./ipc", () => ({ novelStoryBriefSave: api.save }));
vi.mock("./storyBriefIpc", async (original) => ({ ...await original<object>(), novelStoryBriefSaveWithAdoptions: api.saveWithAdoptions }));
import { BriefForm } from "./StoryBriefForm";

const brief: NovelStoryBrief = {
  projectId: "p1", title: "本书企划", genre: [], audience: "原读者", premise: "原卖点", synopsis: "原梗概",
  logline: "", theme: "", tone: "", povStrategy: "", tense: "", plannedDeadline: null, constraints: [],
  status: "draft", createdAt: "t", updatedAt: "t",
};
const props = { projectId: "p1", brief, projectName: "本书", revision: 3, archived: false, onSaved: vi.fn(), onNotice: vi.fn() };
function link(id = "n1", targetExists = true): WorkspaceResourceLink {
  return { id: `link-${id}`, projectId: "p1", kind: "note", target: id, label: `关联笔记${id}`,
    note: "", targetExists, createdAt: "t", updatedAt: "t" };
}
function page(links = [link()], offset = 0, hasMore = false): WorkspaceResourcePage {
  return { links, total: hasMore || offset ? 21 : links.length, offset, limit: 20, hasMore };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}
function start() {
  const view = render(<BriefForm {...props} />);
  fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  return view;
}
async function selectNote(id = "n1") {
  fireEvent.click(await screen.findByRole("button", { name: `关联笔记${id}` }));
  await screen.findByLabelText(`笔记原文：原文${id}`);
}
function selectField(name: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "追加到企划字段" }));
  fireEvent.click(screen.getByRole("option", { name }));
}
function writeExcerpt(text = "作者的新结论") {
  fireEvent.change(screen.getByLabelText("摘录或我的结论"), { target: { value: text } });
}
function confirm() { return screen.getByRole("button", { name: "确认追加到草稿" }) as HTMLButtonElement; }
beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockResolvedValue(page());
  api.invoke.mockImplementation((_command, { id }) => Promise.resolve({ id, title: `原文${id}`, content: `完整笔记${id}\n第二段`, revision: 2 }));
  api.save.mockResolvedValue(brief);
  api.saveWithAdoptions.mockResolvedValue(brief);
  props.onSaved.mockResolvedValue(undefined);
});
afterEach(cleanup);

it.each([
  ["目标读者", "audience", "原读者"], ["核心卖点", "premise", "原卖点"], ["故事梗概", "synopsis", "原梗概"],
])("从编辑入口选择笔记，确认追加%s后沿原版本保存，原笔记和其他字段保留", async (label, field, original) => {
  const note = { id: "n1", title: "原文n1", content: "原始笔记，保持不变", revision: 8 };
  api.invoke.mockResolvedValue(note);
  render(<BriefForm {...props} />);
  expect(screen.queryByRole("button", { name: "从本书笔记摘录" })).toBeNull();
  expect(api.list).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await screen.findByRole("button", { name: "关联笔记n1" });
  expect(api.list).toHaveBeenCalledWith("p1", "note", 0, 20);
  expect(api.invoke).not.toHaveBeenCalled();
  await selectNote();
  expect(api.invoke).toHaveBeenCalledWith("notes_get", { id: "n1" });
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("combobox", { name: "追加到企划字段" }).textContent).toContain("请选择字段");
  expect(confirm().disabled).toBe(true);
  selectField(label);
  writeExcerpt();
  const combined = `${original}${field === "audience" ? "；" : "\n\n"}作者的新结论`;
  expect((screen.getByLabelText(`${label}追加后预览`) as HTMLTextAreaElement).value).toBe(combined);
  fireEvent.click(confirm());
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.saveWithAdoptions).toHaveBeenCalledWith("p1", expect.objectContaining({
    ...briefDraft(), [field]: combined,
  }), 3, [{ noteId: "n1", linkId: "link-n1", noteRevision: 8, field, sourceExcerpts: [], appliedText: "作者的新结论" }]));
  expect(api.save).not.toHaveBeenCalled();
  expect(note.content).toBe("原始笔记，保持不变");
  expect(api.invoke).toHaveBeenCalledTimes(1);
});

function briefDraft() {
  const { projectId: _id, createdAt: _created, updatedAt: _updated, ...draft } = brief;
  return draft;
}

it("空态说明项目设置关联路径，不读取全局或默认笔记", async () => {
  api.list.mockResolvedValue(page([]));
  start();
  expect(await screen.findByText(/项目设置 → 项目资源/)).toBeTruthy();
  expect(api.invoke).not.toHaveBeenCalled();
  expect(confirm().disabled).toBe(true);
  expect(screen.getByRole("button", { name: "刷新关联笔记" })).toBeTruthy();
});

it("笔记改版导致保存失败时保留草稿及来源，明确移除来源后才走普通保存", async () => {
  api.saveWithAdoptions.mockRejectedValue(new Error("笔记已更新，请重新确认来源"));
  start();
  await selectNote();
  selectField("核心卖点");
  writeExcerpt();
  fireEvent.click(confirm());
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  expect((await screen.findByRole("alert")).textContent).toContain("笔记已更新");
  expect(screen.getByRole("region", { name: "待保存的摘录来源" }).textContent).toContain("原文n1");
  expect((screen.getByLabelText(/^核心卖点选填/) as HTMLTextAreaElement).value).toBe("原卖点\n\n作者的新结论");
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "仅保留字段文字" }));
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledWith("p1", expect.objectContaining({ premise: "原卖点\n\n作者的新结论" }), 3));
});

it("单页笔记完整呈现长标题并隐藏翻页信息，刷新仍然可用", async () => {
  const label = "同类作品的结局与读者观察，以及主角动机与叙事节奏的详细调研记录".repeat(3);
  api.list.mockResolvedValue(page([{ ...link(), label }]));
  start();
  expect(await screen.findByRole("button", { name: label })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "上一页笔记" })).toBeNull();
  expect(screen.queryByRole("button", { name: "下一页笔记" })).toBeNull();
  expect(screen.queryByText(/第 1 页/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "刷新关联笔记" }));
  await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
});

it("分页保留明确范围，翻页清除选中；列表失败可以重试", async () => {
  api.list.mockRejectedValueOnce(new Error("读取失败"))
    .mockResolvedValueOnce(page([link()], 0, true)).mockResolvedValueOnce(page([link("n2")], 20));
  start();
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试读取关联笔记" }));
  await selectNote();
  fireEvent.click(screen.getByRole("button", { name: "下一页笔记" }));
  await screen.findByRole("button", { name: "关联笔记n2" });
  expect(api.list).toHaveBeenLastCalledWith("p1", "note", 20, 20);
  expect(screen.queryByLabelText("笔记原文：原文n1")).toBeNull();
  expect(api.invoke).toHaveBeenCalledTimes(1);
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "上一页笔记" }));
  await waitFor(() => expect(api.list).toHaveBeenLastCalledWith("p1", "note", 0, 20));
});

it("失效笔记不可选，读取时删除会显示失败并支持原文重试", async () => {
  api.list.mockResolvedValue(page([link("missing", false), link()]));
  api.invoke.mockRejectedValueOnce(new Error("笔记不存在"))
    .mockResolvedValueOnce({ id: "n1", title: "原文n1", content: "恢复后完整原文", revision: 2 });
  start();
  const missing = await screen.findByRole("button", { name: /关联笔记missing/ }) as HTMLButtonElement;
  expect(missing.disabled).toBe(true);
  fireEvent.click(missing);
  expect(api.invoke).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "关联笔记n1" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("笔记可能已删除"));
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重试读取原文" }));
  expect((await screen.findByLabelText("笔记原文：原文n1") as HTMLTextAreaElement).value).toBe("恢复后完整原文");
});

it("超长摘录完整保留并阻止追加，切换可容纳的字段后才允许确认", async () => {
  start();
  await selectNote();
  selectField("目标读者");
  const text = "完整长结论".repeat(60);
  writeExcerpt(text);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("不会截断内容"));
  expect(confirm().disabled).toBe(true);
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe(text);
  selectField("故事梗概");
  expect(confirm().disabled).toBe(false);
  expect((screen.getByLabelText("故事梗概追加后预览") as HTMLTextAreaElement).value).toBe(`原梗概\n\n${text}`);
});

it("目标读者用分号保留多行结论的分隔，含连接符的长度沿用正式校验", async () => {
  start();
  await selectNote();
  selectField("目标读者");
  writeExcerpt("第一类\n\n第二类\r\n第三类");
  expect((screen.getByLabelText("目标读者追加后预览") as HTMLTextAreaElement).value).toBe("原读者；第一类；第二类；第三类");
  writeExcerpt("读".repeat(196));
  expect(confirm().disabled).toBe(false);
  writeExcerpt("读".repeat(197));
  expect(confirm().disabled).toBe(true);
});

it("显式追加原文实际选区，保留作者结论；无选区、换笔记、刷新或归档不串用", async () => {
  api.list.mockResolvedValue(page([link(), link("n2")]));
  const view = start();
  await selectNote();
  selectField("故事梗概");
  writeExcerpt("我已写的结论");
  const add = () => screen.getByRole("button", { name: "追加选中文字" }) as HTMLButtonElement;
  expect(add().disabled).toBe(true);
  const original = screen.getByLabelText("笔记原文：原文n1") as HTMLTextAreaElement;
  const content = original.value;
  fireEvent.focus(original);
  original.setSelectionRange(2, 6);
  fireEvent.select(original);
  expect(add().disabled).toBe(false);
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("我已写的结论");
  fireEvent.click(add());
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe(`我已写的结论\n\n${content.slice(2, 6)}`);
  expect(original.value).toBe(content);
  expect(api.save).not.toHaveBeenCalled();
  original.setSelectionRange(0, 0);
  fireEvent.select(original);
  expect(add().disabled).toBe(true);
  original.setSelectionRange(0, 2);
  fireEvent.select(original);
  await selectNote("n2");
  expect(add().disabled).toBe(true);
  const next = screen.getByLabelText("笔记原文：原文n2") as HTMLTextAreaElement;
  fireEvent.focus(next);
  next.setSelectionRange(0, 2);
  fireEvent.select(next);
  expect(add().disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "刷新关联笔记" }));
  await screen.findByLabelText("笔记原文：原文n2");
  expect(add().disabled).toBe(true);
  const refreshed = screen.getByLabelText("笔记原文：原文n2") as HTMLTextAreaElement;
  fireEvent.focus(refreshed);
  refreshed.setSelectionRange(0, 3);
  fireEvent.select(refreshed);
  view.rerender(<BriefForm {...props} archived />);
  expect(add().disabled).toBe(true);
  fireEvent.click(add());
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("");
});

it("A/B 笔记分别保留结论和目标字段，回切找回各自草稿，确认只追加当前 B 的字段", async () => {
  api.list.mockResolvedValue(page([link(), link("n2")]));
  start();
  await selectNote();
  selectField("核心卖点");
  writeExcerpt("A 的卖点判断");
  await selectNote("n2");
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("");
  expect(screen.getByRole("combobox", { name: "追加到企划字段" }).textContent).toContain("请选择字段");
  expect(confirm().disabled).toBe(true);
  selectField("目标读者");
  writeExcerpt("B 的读者判断");
  await selectNote();
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("A 的卖点判断");
  expect(screen.getByRole("combobox", { name: "追加到企划字段" }).textContent).toContain("核心卖点");
  expect((screen.getByLabelText("核心卖点追加后预览") as HTMLTextAreaElement).value).toBe("原卖点\n\nA 的卖点判断");
  await selectNote("n2");
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("B 的读者判断");
  expect(screen.getByRole("combobox", { name: "追加到企划字段" }).textContent).toContain("目标读者");
  fireEvent.click(confirm());
  expect((screen.getByLabelText(/^目标读者选填/) as HTMLInputElement).value).toBe("原读者；B 的读者判断");
  expect((screen.getByLabelText(/^核心卖点选填/) as HTMLTextAreaElement).value).toBe("原卖点");
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.saveWithAdoptions).toHaveBeenCalledWith("p1", expect.objectContaining({
    audience: "原读者；B 的读者判断", premise: "原卖点", synopsis: "原梗概",
  }), 3, [expect.objectContaining({ noteId: "n2", field: "audience", appliedText: "B 的读者判断" })]));
});

it("所读笔记 ID 与关联目标不符时阻止确认，重试和回切不污染各自结论", async () => {
  api.list.mockResolvedValue(page([link(), link("n2")]));
  start();
  await selectNote();
  selectField("核心卖点");
  writeExcerpt("A 的独立判断");
  api.invoke.mockResolvedValueOnce({ id: "n1", title: "错误来源", content: "不属于 B 的原文" });
  fireEvent.click(screen.getByRole("button", { name: "关联笔记n2" }));
  expect((await screen.findByRole("alert")).textContent).toContain("返回的笔记与所选来源不一致");
  expect(screen.queryByLabelText("笔记原文：错误来源")).toBeNull();
  expect(screen.queryByLabelText("摘录或我的结论")).toBeNull();
  expect(confirm().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重试读取原文" }));
  await screen.findByLabelText("笔记原文：原文n2");
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("");
  await selectNote();
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("A 的独立判断");
  expect(api.save).not.toHaveBeenCalled();
});

it("关联列表混入其他项目笔记时不展示或读取，只提供本书来源", async () => {
  api.list.mockResolvedValue(page([{ ...link("foreign"), projectId: "p2" }, link()]));
  start();
  await screen.findByRole("button", { name: "关联笔记n1" });
  expect(screen.queryByRole("button", { name: "关联笔记foreign" })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
  await selectNote();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("notes_get", { id: "n1" });
});

it("取消不会追加或保存，关闭后重开不默认选中也不保留上次结论", async () => {
  start();
  await selectNote();
  selectField("核心卖点");
  writeExcerpt();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "取消" }));
  expect((screen.getByLabelText(/^核心卖点选填/) as HTMLTextAreaElement).value).toBe("原卖点");
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await screen.findByRole("button", { name: "关联笔记n1" });
  expect(screen.queryByLabelText("摘录或我的结论")).toBeNull();
  expect(api.invoke).toHaveBeenCalledTimes(1);
});

it("快速换笔记后迟到的原文不覆盖当前选择", async () => {
  const old = deferred<{ id: string; title: string; content: string }>();
  api.list.mockResolvedValue(page([link(), link("n2")]));
  api.invoke.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ id: "n2", title: "原文n2", content: "第二条", revision: 2 });
  start();
  fireEvent.click(await screen.findByRole("button", { name: "关联笔记n1" }));
  await selectNote("n2");
  selectField("故事梗概");
  writeExcerpt("B 的结论不被旧读取替换");
  await act(async () => old.resolve({ id: "n1", title: "旧原文", content: "迟到" }));
  expect((screen.getByLabelText("笔记原文：原文n2") as HTMLTextAreaElement).value).toBe("第二条");
  expect((screen.getByLabelText("摘录或我的结论") as HTMLTextAreaElement).value).toBe("B 的结论不被旧读取替换");
  expect((screen.getByLabelText("故事梗概追加后预览") as HTMLTextAreaElement).value).toBe("原梗概\n\nB 的结论不被旧读取替换");
  expect(screen.queryByLabelText("笔记原文：旧原文")).toBeNull();
});

it("切项目关闭摘录弹窗，旧列表和原文的迟到结果不会进入新项目", async () => {
  const old = deferred<{ id: string; title: string; content: string }>();
  api.invoke.mockReturnValueOnce(old.promise);
  const view = start();
  fireEvent.click(await screen.findByRole("button", { name: "关联笔记n1" }));
  view.rerender(<BriefForm {...props} projectId="p2" brief={{ ...brief, projectId: "p2" }} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  await act(async () => old.resolve({ id: "n1", title: "旧原文", content: "旧项目内容" }));
  api.list.mockResolvedValue(page([{ ...link("new"), projectId: "p2" }]));
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await screen.findByRole("button", { name: "关联笔记new" });
  expect(api.list).toHaveBeenLastCalledWith("p2", "note", 0, 20);
  expect(screen.queryByLabelText("笔记原文：旧原文")).toBeNull();
  expect(confirm().disabled).toBe(true);
});

it("切项目后迟到的关联列表不能暴露旧项目的笔记", async () => {
  const old = deferred<WorkspaceResourcePage>();
  api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([]));
  const view = start();
  view.rerender(<BriefForm {...props} projectId="p2" brief={{ ...brief, projectId: "p2" }} />);
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await screen.findByText(/本书还没有关联笔记/);
  await act(async () => old.resolve(page([link("old")])));
  expect(screen.queryByRole("button", { name: "关联笔记old" })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("首次创建可从笔记填写空字段，仍需以零版本保存；刷新发现解绑后禁止追加", async () => {
  render(<BriefForm {...props} brief={null} revision={0} />);
  fireEvent.click(screen.getByRole("button", { name: /创建企划/ }));
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await selectNote();
  selectField("核心卖点");
  writeExcerpt("新卖点");
  fireEvent.click(confirm());
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.saveWithAdoptions).toHaveBeenCalledWith("p1", expect.objectContaining({ premise: "新卖点" }), 0,
    [expect.objectContaining({ noteId: "n1", field: "premise" })]));
  fireEvent.click(screen.getByRole("button", { name: /创建企划/ }));
  fireEvent.click(screen.getByRole("button", { name: "从本书笔记摘录" }));
  await selectNote();
  selectField("核心卖点");
  writeExcerpt();
  api.list.mockResolvedValueOnce(page([]));
  fireEvent.click(screen.getByRole("button", { name: "刷新关联笔记" }));
  await screen.findByText(/本书还没有关联笔记/);
  expect(confirm().disabled).toBe(true);
  expect(screen.queryByLabelText("笔记原文：原文n1")).toBeNull();
});

it("已打开弹窗期间归档或版本冲突会阻止追加，原企划草稿不变", async () => {
  const view = start();
  await selectNote();
  selectField("核心卖点");
  writeExcerpt();
  view.rerender(<BriefForm {...props} archived />);
  expect(confirm().disabled).toBe(true);
  fireEvent.click(confirm());
  expect((screen.getByLabelText(/^核心卖点选填/) as HTMLTextAreaElement).value).toBe("原卖点");
  view.rerender(<BriefForm {...props} revision={4} />);
  expect(confirm().disabled).toBe(true);
  expect(api.save).not.toHaveBeenCalled();
});

it("笔记版本更新后旧作者草稿及原文选区仍可查看复制，绝不绑定到新版本", async () => {
  start();
  await selectNote();
  selectField("故事梗概");
  const original = screen.getByLabelText("笔记原文：原文n1") as HTMLTextAreaElement;
  const chosenText = original.value.slice(0, 4);
  original.focus(); original.setSelectionRange(0, 4); fireEvent.select(original);
  fireEvent.click(screen.getByRole("button", { name: "追加选中文字" }));
  writeExcerpt("原版本的完整作者结论");
  api.invoke.mockResolvedValueOnce({ id: "n1", title: "原文n1", revision: 3, content: "已更新的新笔记" });
  fireEvent.click(screen.getByRole("button", { name: "刷新关联笔记" }));
  await waitFor(() => expect(screen.getByLabelText("笔记原文：原文n1")).toHaveProperty("value", "已更新的新笔记"));
  expect(confirm().disabled).toBe(true);
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", "");
  fireEvent.click(screen.getByText("其他来源或版本的未提交草稿（1）"));
  expect(screen.getByText("原文n1 · 笔记 v2")).toBeTruthy();
  expect(screen.getByLabelText("旧草稿说明")).toHaveProperty("value", "原版本的完整作者结论");
  expect(screen.getByLabelText("旧草稿说明")).toHaveProperty("readOnly", true);
  expect(screen.getByLabelText("旧草稿选中的原文")).toHaveProperty("value", chosenText);
  selectField("故事梗概");writeExcerpt("基于新版本重新确认的结论");
  fireEvent.click(confirm());
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.saveWithAdoptions).toHaveBeenCalledWith("p1", expect.objectContaining({
    synopsis: "原梗概\n\n基于新版本重新确认的结论",
  }), 3, [expect.objectContaining({ noteId: "n1", noteRevision: 3, sourceExcerpts: [], appliedText: "基于新版本重新确认的结论" })]));
});

it("原关联解绑并以新ID关联同一笔记时，原草稿保留但不会被悄悄归入新来源", async () => {
  start(); await selectNote(); selectField("核心卖点"); writeExcerpt("旧关联下的判断");
  api.list.mockResolvedValueOnce(page([{ ...link(), id: "replacement-link" }]));
  fireEvent.click(screen.getByRole("button", { name: "刷新关联笔记" }));
  await screen.findByText("其他来源或版本的未提交草稿（1）");
  expect(confirm().disabled).toBe(true);
  await selectNote();
  expect(screen.getByLabelText("摘录或我的结论")).toHaveProperty("value", "");
  fireEvent.click(screen.getByText("其他来源或版本的未提交草稿（1）"));
  expect(screen.getByLabelText("旧草稿说明")).toHaveProperty("value", "旧关联下的判断");
  expect(confirm().disabled).toBe(true);
  expect(api.saveWithAdoptions).not.toHaveBeenCalled();
});
