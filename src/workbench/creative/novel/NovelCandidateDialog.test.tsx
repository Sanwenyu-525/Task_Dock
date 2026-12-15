// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelCandidateDialog } from "./NovelCandidateDialog";
import type { NovelCandidate } from "./candidateIpc";

const api = vi.hoisted(() => ({ get: vi.fn(), save: vi.fn(), adopt: vi.fn(), list: vi.fn(),
  invoke: vi.fn(), open: vi.fn(), projectContext: vi.fn(), setTab: vi.fn() }));
vi.mock("./candidateIpc", () => ({ getCandidate: api.get, saveCandidate: api.save, adoptCandidate: api.adopt }));
vi.mock("../../../lib/bridge", () => ({ notesList: api.list }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));
vi.mock("../../../lib/workbenchNav", () => ({ openWorkbenchAndWait: api.open }));
vi.mock("../../ProjectContext", () => ({ useOptionalProjectContext: api.projectContext }));
vi.mock("../../../store/useUiStore", () => ({ useUiStore: { getState: () => ({ setTab: api.setTab }) } }));
const base: NovelCandidate = { noteId: "idea", researchNoteIds: [], sample: "", status: "candidate", reason: "",
  revision: 0, projectId: null, history: [] };
function enter(label: string, text: string) { fireEvent.change(screen.getByLabelText(label), { target: { value: text } }); }
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
async function show() {
  const close = vi.fn();
  render(<NovelCandidateDialog noteId="idea" title="钟楼" original="最早的灵感" onClose={close} />);
  await screen.findByLabelText("试写样稿");
  return close;
}
beforeEach(() => {
  vi.resetAllMocks();
  api.get.mockResolvedValue(null);
  api.list.mockResolvedValue([]);
  api.save.mockImplementation(async (draft) => ({ ...base, ...draft, revision: draft.expectedRevision + 1 }));
  api.adopt.mockImplementation(async (draft) => ({ ...base, ...draft, projectId: "book", status: "adopted", revision: 2 }));
});
afterEach(cleanup);

it("在当前工作台刷新并选中刚创建的项目，以同窗导航打开正文工作区", async () => {
  const refreshProjects = vi.fn().mockResolvedValue([{ id: "book" }]);
  const selectProject = vi.fn().mockResolvedValue(true);
  api.get.mockResolvedValue({ ...base, projectId: "book", status: "adopted" });
  api.projectContext.mockReturnValue({ projects: [], refreshProjects, selectProject });
  api.setTab.mockImplementation((_tab, options) => { options.after(); return "switched"; });
  const close = await show();
  click("打开小说项目");
  await waitFor(() => expect(close).toHaveBeenCalledOnce());
  expect(refreshProjects).toHaveBeenCalledOnce();
  expect(selectProject).toHaveBeenCalledWith("book");
  expect(api.setTab).toHaveBeenCalledWith("workspace", expect.anything());
  expect(api.open).not.toHaveBeenCalled();
});

it("在主窗口等工作台导航成功后才关闭选题", async () => {
  api.get.mockResolvedValue({ ...base, projectId: "book", status: "adopted" });
  api.open.mockResolvedValue({ ok: false, error: "导航已取消" });
  const close = await show();
  click("打开小说项目");
  await screen.findByRole("alert");
  expect(api.open).toHaveBeenCalledWith({ tab: "workspace", projectId: "book" });
  expect(close).not.toHaveBeenCalled();
});

it("写样稿不会改原想法，采用时先保存已编辑样稿，再用新版本建书", async () => {
  await show();
  const save = screen.getByRole("button", { name: "保存试写" });
  const back = screen.getByRole("button", { name: "返回笔记" });
  expect(save.compareDocumentPosition(back) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  enter("试写样稿", "  钟声响了。\n\n第二段");
  expect((screen.getByRole("button", { name: "采用并立项" }) as HTMLButtonElement).disabled).toBe(true);
  enter("决定原因", "开篇冲突清楚");
  enter("立项书名", "雨夜的钟楼");
  click("采用并立项");
  await screen.findByRole("button", { name: "打开小说项目" });
  expect(api.save).toHaveBeenCalledWith({ noteId: "idea", sample: "  钟声响了。\n\n第二段", researchNoteIds: [],
    status: "candidate", reason: "", expectedRevision: 0 });
  expect(api.adopt).toHaveBeenCalledWith({ noteId: "idea", projectName: "雨夜的钟楼", reason: "开篇冲突清楚", expectedRevision: 1 });
});

it("搁置须填写原因，保存失败保留样稿，并允许确认后放弃", async () => {
  api.save.mockRejectedValue(new Error("选题已变化"));
  const close = await show();
  expect((screen.getByRole("button", { name: "搁置想法" }) as HTMLButtonElement).disabled).toBe(true);
  enter("试写样稿", "仍可复制的试写");
  enter("决定原因", "暂缺动机");
  click("搁置想法");
  await screen.findByRole("alert");
  expect((screen.getByLabelText("试写样稿") as HTMLTextAreaElement).value).toBe("仍可复制的试写");
  expect(api.adopt).not.toHaveBeenCalled();
  click("关闭");
  expect(close).not.toHaveBeenCalled();
  click("放弃修改并关闭");
  expect(close).toHaveBeenCalledOnce();
});

it("立项失败后按已保存的版本重试，不重复保存样稿", async () => {
  api.adopt.mockRejectedValueOnce(new Error("创建失败"));
  await show();
  enter("试写样稿", "一段样稿");
  enter("决定原因", "采用");
  click("采用并立项");
  await screen.findByRole("alert");
  click("采用并立项");
  await waitFor(() => expect(api.adopt).toHaveBeenCalledTimes(2));
  expect(api.save).toHaveBeenCalledTimes(1);
  expect(api.adopt.mock.calls[0]).toEqual(api.adopt.mock.calls[1]);
});

it("后续调研笔记页失败后可原页重试，空页只提示返回并保留已有选择", async () => {
  const first = Array.from({ length: 13 }, (_, index) => ({
    id: `research-${index + 1}`, title: `调研记录 ${index + 1}`, excerpt: "",
  }));
  api.list.mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("暂时无法读取调研笔记"))
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(first.slice(0, 12));
  api.invoke.mockResolvedValue({ title: "调研记录 1", content: "保留这条调研关联。" });

  await show();
  fireEvent.click(screen.getByText("选择调研笔记"));
  fireEvent.click(await screen.findByRole("checkbox", { name: "调研记录 1" }));
  expect(await screen.findByRole("button", { name: "移除关联 调研记录 1" })).toBeTruthy();
  click("下一页");
  expect(await screen.findByText("暂时无法读取调研笔记")).toBeTruthy();
  expect(screen.getByRole("button", { name: "移除关联 调研记录 1" })).toBeTruthy();

  click("重试");
  expect(await screen.findByText("本页已没有匹配的调研笔记，可返回上一页。")).toBeTruthy();
  expect(screen.queryByText(/在笔记中使用「同类作品与读者观察」模板/)).toBeNull();
  expect(screen.getByRole("button", { name: "移除关联 调研记录 1" })).toBeTruthy();
  expect(api.list.mock.calls.map(([options]) => options.offset)).toEqual([0, 12, 12]);

  click("上一页");
  expect(await screen.findByRole("checkbox", { name: "调研记录 1" })).toHaveProperty("checked", true);
  expect(api.list).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, limit: 13 }));
  click("保存试写");
  await waitFor(() => expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ researchNoteIds: ["research-1"] })));
});

it("可就地展开调研笔记完整原文，收起时保留未保存的样稿和决定", async () => {
  const content = `${"同类作品的背景摘记。".repeat(22)}\n\n调研结论：重复使用时间能力会削弱人物选择。`;
  api.get.mockResolvedValue({ ...base, researchNoteIds: ["research"] });
  api.invoke.mockResolvedValue({ title: "时间题材读者观察", content });
  await show();
  await screen.findByText("时间题材读者观察");
  enter("试写样稿", "未保存的试写");
  enter("决定原因", "先看调研结论");
  click("查看调研原文：时间题材读者观察");
  const source = screen.getByLabelText("调研原文：时间题材读者观察") as HTMLTextAreaElement;
  expect(source.value).toBe(content);
  expect(source.readOnly).toBe(true);
  click("收起调研原文：时间题材读者观察");
  expect(screen.queryByLabelText("调研原文：时间题材读者观察")).toBeNull();
  expect((screen.getByLabelText("试写样稿") as HTMLTextAreaElement).value).toBe("未保存的试写");
  expect((screen.getByLabelText("决定原因") as HTMLTextAreaElement).value).toBe("先看调研结论");
  expect(api.invoke).toHaveBeenCalledWith("notes_get", { id: "research" });
  expect(api.save).not.toHaveBeenCalled();
});
