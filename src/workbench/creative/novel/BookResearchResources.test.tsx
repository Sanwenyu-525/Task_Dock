/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WorkspaceProject, WorkspaceResourceLink, WorkspaceResourcePage } from "../../../lib/bridge";
import { ProjectContextProvider, type ProjectContextValue } from "../../ProjectContext";

const api = vi.hoisted(() => ({ list: vi.fn(), invoke: vi.fn() }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: api.list }));
vi.mock("../../../lib/errors", async (original) => ({ ...await original<object>(), invokeCommand: api.invoke }));
import { BookResearchResources } from "./BookResearchResources";
import { ManuscriptCrossModuleActions } from "./ManuscriptChapterNavigation";

const props = { projectId: "p1", projectName: "春山", open: true, onClose: vi.fn() };
function link(id = "n1", patch: Partial<WorkspaceResourceLink> = {}): WorkspaceResourceLink {
  return { id: `link-${id}`, projectId: "p1", kind: "note", target: id, label: `调研${id}`,
    note: "", targetExists: true, createdAt: "2026-12-07T10:00:00Z", updatedAt: "2026-12-07T10:00:00Z", ...patch };
}
function page(links = [link()], offset = 0, hasMore = false): WorkspaceResourcePage {
  return { links, total: hasMore || offset ? 21 : links.length, offset, limit: 20, hasMore };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function chooseKind(label: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "资料类型" }));
  fireEvent.click(screen.getByRole("option", { name: label }));
}
function project(patch: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return { id: "p1", name: "春山", kind: "novel", status: "active", rootPath: "", rootExists: false,
    devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
    createdAt: "t", updatedAt: "t", ...patch };
}
function context(selectedProject: WorkspaceProject | null = project(), projectId = selectedProject?.id ?? null): ProjectContextValue {
  return { projectId, selectedProject, projects: selectedProject ? [selectedProject] : [], projectsLoading: false,
    projectsError: null, selectProject: vi.fn(), refreshProjects: vi.fn() };
}
const actions = { chapterId: "c1", archived: false, disabled: false };
beforeEach(() => {
  vi.clearAllMocks();
  api.list.mockReset();
  api.list.mockResolvedValue(page());
  api.invoke.mockReset();
  api.invoke.mockImplementation(async (command) => command === "notes_get"
    ? { id: "n1", title: "当前调研笔记", content: "已关联笔记的完整原文" } : null);
});
afterEach(cleanup);

it("关闭时不读取，打开后只查本书笔记，并过滤其他项目或类型", async () => {
  api.list.mockResolvedValue(page([link(), link("other", { projectId: "p2" }), link("session", { kind: "agent_session" })]));
  const view = render(<BookResearchResources {...props} open={false} />);
  expect(api.list).not.toHaveBeenCalled();
  view.rerender(<BookResearchResources {...props} />);
  expect(await screen.findByRole("button", { name: "查看原笔记 调研n1" })).toBeTruthy();
  expect(api.list).toHaveBeenCalledExactlyOnceWith("p1", "note", 0, 20);
  expect(screen.queryByText("调研other")).toBeNull();
  expect(screen.queryByText("调研session")).toBeNull();
  expect(screen.queryByRole("button", { name: /解除与/ })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("从本书本地文本写调研，保存后回本书笔记，并按原关联显示失效来源", async () => {
  const artifact = link("file", { kind: "artifact", target: "C:\\research.txt" });
  api.list.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([artifact])).mockResolvedValueOnce(page());
  api.invoke.mockImplementation(async (command: string) => {
    if (command === "novel_file_research_preview") {
      return { title: "research.txt", text: "可核对的一行原文", sha256: "a".repeat(64), truncated: false };
    }
    if (command === "novel_file_research_note_create") {
      return { noteId: "n1", noteLinkId: "link-n1", title: "当场保存的调研" };
    }
    if (command === "notes_get") return { id: "n1", title: "当场保存的调研", content: "我的观察" };
    return { sourceLabel: "research.txt", sourceLink: null };
  });
  render(<BookResearchResources {...props} />);
  await screen.findByText(/本书还没有关联笔记/);
  chooseKind("本地资料");
  fireEvent.click(await screen.findByRole("button", { name: "记调研笔记 调研file" }));
  const editor = await screen.findByRole("dialog", { name: "从资料记调研笔记" });
  await within(editor).findByRole("textbox", { name: "本地资料原文" });
  fireEvent.change(within(editor).getByRole("textbox", { name: "笔记标题" }), { target: { value: "当场保存的调研" } });
  fireEvent.change(within(editor).getByRole("textbox", { name: "调研结论" }), { target: { value: "我的观察" } });
  fireEvent.click(within(editor).getByRole("button", { name: "保存笔记并关联本书" }));
  await screen.findByText(/已保存并关联「当场保存的调研」/);
  expect(api.list).toHaveBeenLastCalledWith("p1", "note", 0, 20);
  fireEvent.click(await screen.findByRole("button", { name: "查看原笔记 调研n1" }));
  await screen.findByText("调研原件：research.txt");
  expect(screen.getByText("当前不可用")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看原文件" })).toBeNull();
  expect(api.invoke).toHaveBeenCalledWith("novel_file_research_note_source", { projectId: "p1", noteId: "n1" });
});

it("分页按当前类型读取，切换到本地资料从首页开始，重复选择当前类型不悬空", async () => {
  api.list.mockResolvedValueOnce(page([link()], 0, true))
    .mockResolvedValueOnce(page([link("n2")], 20))
    .mockResolvedValueOnce(page([link("file", { kind: "artifact", target: "C:\\research.txt" })]));
  render(<BookResearchResources {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "下一页资料" }));
  await screen.findByRole("button", { name: "查看原笔记 调研n2" });
  expect(api.list).toHaveBeenLastCalledWith("p1", "note", 20, 20);
  expect(screen.queryByText("调研n1")).toBeNull();
  chooseKind("本地资料");
  expect(await screen.findByRole("button", { name: "打开资料 调研file" })).toBeTruthy();
  expect(api.list).toHaveBeenLastCalledWith("p1", "artifact", 0, 20);
  expect(screen.queryByRole("group", { name: "本书资料分页" })).toBeNull();
  expect(screen.getByText(/通过选择器关联/)).toBeTruthy();
  chooseKind("本地资料");
  expect(screen.getByRole("button", { name: "打开资料 调研file" })).toBeTruthy();
  expect(api.list).toHaveBeenCalledTimes(3);
});

it("空列表给出关联路径；失效资料明确不可用且不能打开", async () => {
  api.list.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([link("lost", { targetExists: false })]));
  render(<BookResearchResources {...props} />);
  expect(await screen.findByText(/本书还没有关联笔记/)).toBeTruthy();
  expect(screen.queryByRole("group", { name: "本书资料分页" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "刷新本书资料" }));
  expect(await screen.findByText("当前不可用")).toBeTruthy();
  expect(screen.getByText(/请到项目资源中检查关联/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看原笔记 调研lost" })).toBeNull();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("读取失败不伪装空态，可重试；翻页失败仍可刷新当前页", async () => {
  api.list.mockRejectedValueOnce(new Error("暂时无法读取"))
    .mockResolvedValueOnce(page([link()], 0, true))
    .mockRejectedValueOnce(new Error("下一页失败"))
    .mockResolvedValueOnce(page([link("n2")], 20));
  render(<BookResearchResources {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain("暂时无法读取");
  expect(screen.queryByText(/本书还没有关联/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取本书资料" }));
  fireEvent.click(await screen.findByRole("button", { name: "下一页资料" }));
  expect((await screen.findByRole("alert")).textContent).toContain("下一页失败");
  fireEvent.click(screen.getByRole("button", { name: "刷新本书资料" }));
  await screen.findByRole("button", { name: "查看原笔记 调研n2" });
  expect(api.list).toHaveBeenLastCalledWith("p1", "note", 20, 20);
});

it("切书立即清掉旧列表和在途响应，只展示新书数据", async () => {
  const old = deferred<WorkspaceResourcePage>();
  const next = deferred<WorkspaceResourcePage>();
  api.list.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  const view = render(<BookResearchResources {...props} />);
  view.rerender(<BookResearchResources {...props} projectId="p2" projectName="秋水" />);
  await act(async () => { old.resolve(page()); });
  expect(screen.queryByText("调研n1")).toBeNull();
  await act(async () => { next.resolve(page([link("new", { projectId: "p2" })])); });
  expect(screen.getByRole("button", { name: "查看原笔记 调研new" })).toBeTruthy();
  expect(api.list).toHaveBeenLastCalledWith("p2", "note", 0, 20);
});

it("关闭时作废在途请求，重开重新读取", async () => {
  const old = deferred<WorkspaceResourcePage>();
  api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([link("new")]));
  const view = render(<BookResearchResources {...props} />);
  view.rerender(<BookResearchResources {...props} open={false} />);
  await act(async () => { old.resolve(page()); });
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<BookResearchResources {...props} />);
  expect(await screen.findByRole("button", { name: "查看原笔记 调研new" })).toBeTruthy();
  expect(screen.queryByText("调研n1")).toBeNull();
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("资料类型切换会作废上种类型的旧响应", async () => {
  const old = deferred<WorkspaceResourcePage>();
  api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce(page([link("file", { kind: "artifact" })]));
  render(<BookResearchResources {...props} />);
  chooseKind("本地资料");
  await screen.findByRole("button", { name: "打开资料 调研file" });
  await act(async () => { old.resolve(page()); });
  expect(screen.queryByText("调研n1")).toBeNull();
  expect(screen.getByRole("button", { name: "打开资料 调研file" })).toBeTruthy();
});

it("正文入口必须来自匹配的小说项目上下文，归档书仍可查阅", async () => {
  const view = render(<ManuscriptCrossModuleActions {...actions} />);
  expect(screen.queryByRole("button", { name: "本书资料" })).toBeNull();
  for (const value of [context(project({ kind: "general" })), context(project(), "p2"), context(null)]) {
    view.rerender(<ProjectContextProvider value={value}><ManuscriptCrossModuleActions {...actions} /></ProjectContextProvider>);
    expect(screen.queryByRole("button", { name: "本书资料" })).toBeNull();
  }
  view.rerender(<ProjectContextProvider value={context(project({ status: "archived" }))}>
    <ManuscriptCrossModuleActions {...actions} archived />
  </ProjectContextProvider>);
  const button = screen.getByRole("button", { name: "本书资料" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  expect(await screen.findByRole("dialog", { name: "本书资料" })).toBeTruthy();
});

it("正文打开资料保持原选区，关闭嵌套笔记再续写时归还焦点", async () => {
  render(<ProjectContextProvider value={context()}>
    <textarea aria-label="正文草稿" defaultValue="尚未保存的正文草稿" />
    <ManuscriptCrossModuleActions {...actions} />
  </ProjectContextProvider>);
  const editor = screen.getByRole("textbox", { name: "正文草稿" }) as HTMLTextAreaElement;
  editor.focus(); editor.setSelectionRange(2, 6);
  const button = screen.getByRole("button", { name: "本书资料" });
  expect(fireEvent.mouseDown(button, { button: 0 })).toBe(false);
  fireEvent.click(button);
  fireEvent.click(await screen.findByRole("button", { name: "查看原笔记 调研n1" }));
  const source = await screen.findByRole("dialog", { name: "原笔记 调研n1" });
  expect((await screen.findByRole("textbox", { name: "笔记原文" }) as HTMLTextAreaElement).value).toBe("已关联笔记的完整原文");
  fireEvent.click(within(source).getByRole("button", { name: "返回资料列表" }));
  expect(screen.getByRole("dialog", { name: "本书资料" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "回正文续写" }));
  await waitFor(() => expect(document.activeElement).toBe(editor));
  expect([editor.selectionStart, editor.selectionEnd, editor.value]).toEqual([2, 6, "尚未保存的正文草稿"]);
});

it("正文切书时关闭资料，回到旧书也不会自动重开", async () => {
  const view = render(<ProjectContextProvider value={context()}><ManuscriptCrossModuleActions {...actions} /></ProjectContextProvider>);
  fireEvent.click(screen.getByRole("button", { name: "本书资料" }));
  await screen.findByRole("button", { name: "查看原笔记 调研n1" });
  view.rerender(<ProjectContextProvider value={context(project({ id: "p2", name: "秋水" }))}>
    <ManuscriptCrossModuleActions {...actions} />
  </ProjectContextProvider>);
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(<ProjectContextProvider value={context()}><ManuscriptCrossModuleActions {...actions} /></ProjectContextProvider>);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.list).toHaveBeenCalledTimes(1);
});
