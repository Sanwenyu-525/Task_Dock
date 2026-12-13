/**
 * @vitest-environment jsdom
 */
//! 知识库通栏工具区、作用域空态与新建归属的用户流程回归。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityKnowledgeStats: vi.fn(),
  capabilityKbList: vi.fn(),
  capabilityKbCreate: vi.fn(),
  capabilityDocumentList: vi.fn(),
  capabilityDocumentGet: vi.fn(),
  capabilityDocumentCheckSource: vi.fn(),
  capabilityDocumentUpdateFromSource: vi.fn(),
  capabilityDocumentImportFile: vi.fn(),
  workspaceProjectList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));

import KnowledgeSection from "./KnowledgeSection";
import { ProjectContextProvider, type ProjectContextValue } from "../../workbench/ProjectContext";
import { useUiStore } from "../../store/useUiStore";
import type { KnowledgeBase, KnowledgeDocument, KnowledgeImportReport } from "../../lib/bridge";

const base: KnowledgeBase = {
  id: "global-kb",
  name: "全局参考资料",
  description: "项目外已有资料",
  kind: "personal",
  ownership: "global",
  projectId: null,
  workspaceId: null,
  favorite: false,
  docCount: 1,
  indexedCount: 1,
  failedCount: 0,
  createdAt: "2026-12-06T00:00:00Z",
  updatedAt: "2026-12-06T00:00:00Z",
};

const doc: KnowledgeDocument = {
  id: "global-doc",
  kbId: base.id,
  title: "参考资料.md",
  sourceKind: "file",
  sourceMode: "reference",
  sourcePath: "D:\\docs\\reference.md",
  mime: "text/markdown",
  sizeBytes: 12,
  contentHash: "reference-hash",
  status: "indexed",
  error: "",
  chunkCount: 1,
  indexedAt: base.createdAt,
  createdAt: base.createdAt,
  updatedAt: base.updatedAt,
};

function projectContext(): ProjectContextValue {
  return {
    projectId: "p1", selectedProject: null, projects: [], projectsLoading: false, projectsError: null,
    selectProject: async () => true, refreshProjects: async () => [],
  };
}

function renderProject() {
  render(<ProjectContextProvider value={projectContext()}><KnowledgeSection /></ProjectContextProvider>);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function selectButton(name: string) {
  return within(document.querySelector(".kb-nav-slot") as HTMLElement).getByRole("button", {
    name: new RegExp(name),
  });
}

function expectSingleEmptyState() {
  expect(document.querySelectorAll(".kb-scope-empty")).toHaveLength(1);
  expect(document.querySelector(".kb-nav-slot")).toBeNull();
  expect(document.querySelector(".kb-nav-stats")).toBeNull();
  expect(screen.queryByRole("button", { name: "折叠侧栏" })).toBeNull();
  expect(screen.queryByRole("button", { name: "展开侧栏" })).toBeNull();
  expect(screen.getAllByRole("button", { name: "新建知识库" })).toHaveLength(1);
}

beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityKnowledgeStats.mockResolvedValue({
    kbCount: 1, docCount: 1, indexedCount: 1, failedCount: 0, chunkCount: 1,
  });
  api.capabilityKbList.mockResolvedValue([base]);
  api.capabilityDocumentList.mockResolvedValue({
    documents: [doc], total: 1, offset: 0, limit: 50, hasMore: false,
  });
  api.capabilityDocumentGet.mockResolvedValue({ ...doc, content: "参考资料正文", truncated: false, links: [] });
  api.capabilityDocumentCheckSource.mockImplementation(async (docId: string) => ({
    docId, sourceKind: "file", sourceMode: "reference", status: "current", checkedAt: doc.updatedAt,
    indexedAt: doc.indexedAt, sourceHash: doc.contentHash, indexedHash: doc.contentHash, reasonCode: "current", reason: "",
  }));
  api.workspaceProjectList.mockResolvedValue({ projects: [{ id: "p1", name: "项目 A" }] });
  useUiStore.setState({ toast: null, toasts: [] });
});

afterEach(() => {
  cleanup();
  useUiStore.setState({ toast: null, toasts: [] });
});

describe("知识库通栏导航与空态", () => {
  it.each([["全部", "全局"], ["全局", "全部"]])("%s 切到 %s 时同一全局库的列表和正文持续显示", async (from, to) => {
    render(<KnowledgeSection />);
    await screen.findByText(doc.title);
    if (from === "全局") {
      const fromButton = screen.getByRole("button", { name: from });
      fireEvent.click(fromButton);
      await waitFor(() => expect(fromButton.getAttribute("aria-pressed")).toBe("true"));
    }
    const docTitle = screen.getByText(doc.title);
    const docsSlot = docTitle.closest(".kb-docs-slot") as HTMLElement;
    fireEvent.click(docTitle);
    const reader = await screen.findByText("参考资料正文");
    const toggle = screen.getByRole("button", { name: "折叠侧栏" });
    const list = deferred<KnowledgeBase[]>();
    api.capabilityKbList.mockReturnValueOnce(list.promise);

    fireEvent.click(screen.getByRole("button", { name: to }));
    expect(screen.getByRole("button", { name: "折叠侧栏" })).toBe(toggle);
    expect(within(docsSlot).getByText(doc.title)).toBe(docTitle);
    expect(screen.getByText("参考资料正文")).toBe(reader);

    await act(async () => list.resolve([base]));
    expect(screen.getByRole("button", { name: to }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("参考资料正文")).toBe(reader);
  });

  it("全部的项目库只在全部仍被选中时可见，全局结果确认后只替换库清单", async () => {
    const project = { ...base, id: "project-kb", name: "仅项目资料", ownership: "project" as const, kind: "project" as const, projectId: "p1" };
    api.capabilityKbList.mockResolvedValue([base, project]);
    render(<KnowledgeSection />);
    fireEvent.click(await screen.findByText(doc.title));
    const reader = await screen.findByText("参考资料正文");
    const list = deferred<KnowledgeBase[]>();
    api.capabilityKbList.mockReturnValueOnce(list.promise);

    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(project.name)).toBeTruthy();
    await act(async () => list.resolve([base]));
    expect(screen.getByRole("button", { name: "全局" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(project.name)).toBeNull();
    expect(screen.getByText("参考资料正文")).toBe(reader);
  });

  it("全局清单返回空时清除当前正文并显示全局空态", async () => {
    render(<KnowledgeSection />);
    fireEvent.click(await screen.findByText(doc.title));
    await screen.findByText("参考资料正文");
    api.capabilityKbList.mockResolvedValueOnce([]);

    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await screen.findByRole("heading", { name: "暂无全局知识库" });
    expect(screen.queryByText("参考资料正文")).toBeNull();
    expectSingleEmptyState();
  });

  it("返回当前作用域可取消在途切换，迟到的目标清单不会移除正文", async () => {
    render(<KnowledgeSection />);
    fireEvent.click(await screen.findByText(doc.title));
    const reader = await screen.findByText("参考资料正文");
    const list = deferred<KnowledgeBase[]>();
    api.capabilityKbList.mockReturnValueOnce(list.promise);

    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    await act(async () => list.resolve([]));
    expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("参考资料正文")).toBe(reader);
  });

  it("作用域确认时可接续同一个库尚未返回的详情请求", async () => {
    const detail = { ...doc, content: "延迟返回的正文", truncated: false, links: [] };
    const request = deferred<typeof detail>();
    api.capabilityDocumentGet.mockReturnValueOnce(request.promise);
    render(<KnowledgeSection />);
    fireEvent.click(await screen.findByText(doc.title));
    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "全局" }).getAttribute("aria-pressed")).toBe("true"));

    await act(async () => request.resolve(detail));
    expect(await screen.findByText(detail.content)).toBeTruthy();
    expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(1);
  });

  it("等待全局首读期间完成的导入会刷新同库的新文档", async () => {
    const imported = deferred<KnowledgeImportReport>();
    api.capabilityDocumentImportFile.mockReturnValueOnce(imported.promise);
    render(<KnowledgeSection />);
    await screen.findByText(doc.title);
    fireEvent.click(screen.getByRole("button", { name: "导入文件" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), { target: { value: "D:\\docs\\new.md" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));
    expect(api.capabilityDocumentImportFile).toHaveBeenCalled();

    const firstGlobal = deferred<KnowledgeBase[]>();
    api.capabilityKbList.mockReturnValueOnce(firstGlobal.promise);
    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await act(async () => imported.resolve({ imported: 1, skipped: 0, duplicates: 0, failed: 0, items: [], documents: [] }));
    expect(api.capabilityKbList).toHaveBeenCalledTimes(2);
    const newDoc = { ...doc, id: "new-doc", title: "刚导入.md" };
    api.capabilityDocumentList.mockResolvedValue({ documents: [doc, newDoc], total: 2, offset: 0, limit: 50, hasMore: false });
    await act(async () => firstGlobal.resolve([base]));

    expect(await screen.findByText(newDoc.title)).toBeTruthy();
    expect(api.capabilityKbList.mock.calls.map(([, , scope]) => scope)).toEqual(["all", "global", "global"]);
  });

  it("当前项目无库时只显示一处项目空态，查看全部能自动选择已有全局库", async () => {
    api.capabilityKbList.mockImplementation(async (_page, _size, scope) => scope === "project" ? [] : [base]);
    renderProject();
    await screen.findByRole("heading", { name: "「项目 A」还没有知识库" });
    expectSingleEmptyState();
    const scopes = screen.getByRole("group", { name: "知识库作用域" });
    expect(within(scopes).getAllByRole("button")).toHaveLength(4);
    expect(within(scopes).getByRole("button", { name: "当前项目" }).getAttribute("aria-pressed")).toBe("true");
    expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "project", "p1");
    expect(api.capabilityDocumentList).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "查看全部知识库" }));
    await screen.findByText(doc.title);
    expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "all", undefined);
    expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(base.id, expect.objectContaining({ projectId: undefined }));
    expect(selectButton(base.name).getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector(".kb-scope-empty")).toBeNull();
    expect(screen.getAllByRole("button", { name: "新建知识库" })).toHaveLength(1);
  });

  it("首次使用无库时保留单一引导和通栏新建入口", async () => {
    api.capabilityKnowledgeStats.mockResolvedValue({ kbCount: 0, docCount: 0, indexedCount: 0, failedCount: 0, chunkCount: 0 });
    api.capabilityKbList.mockResolvedValue([]);
    render(<KnowledgeSection />);
    await screen.findByRole("heading", { name: "建立你的第一个知识库" });
    expectSingleEmptyState();
    expect(screen.getByRole("group", { name: "知识库作用域" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it.each([
    ["全局", "暂无全局知识库"],
    ["未归属", "暂无未归属知识库"],
  ])("%s 无库时显示对应作用域，不残留上一个库", async (scope, heading) => {
    api.capabilityKbList.mockImplementation(async (_page, _size, value) => value === "all" ? [base] : []);
    render(<KnowledgeSection />);
    await screen.findByText(doc.title);
    fireEvent.click(screen.getByRole("button", { name: scope }));

    await screen.findByRole("heading", { name: heading });
    expectSingleEmptyState();
    expect(screen.queryByText(doc.title)).toBeNull();
    expect(screen.getByRole("button", { name: "查看全部知识库" })).toBeTruthy();
  });

  it("折叠与展开保留当前库、正文、工具区入口和按钮焦点", async () => {
    const other = { ...base, id: "second-kb", name: "第二资料库" };
    const otherDoc = { ...doc, id: "second-doc", kbId: other.id, title: "第二库文档.md" };
    api.capabilityKbList.mockResolvedValue([base, other]);
    api.capabilityDocumentList.mockImplementation(async (kbId) => ({
      documents: kbId === other.id ? [otherDoc] : [doc], total: 1, offset: 0, limit: 50, hasMore: false,
    }));
    api.capabilityDocumentGet.mockResolvedValue({ ...otherDoc, content: "第二资料库正文", truncated: false, links: [] });
    render(<KnowledgeSection />);
    await screen.findByText(doc.title);
    fireEvent.click(selectButton(other.name));
    fireEvent.click(await screen.findByText(otherDoc.title));
    await screen.findByText("第二资料库正文");
    const docsCalls = api.capabilityDocumentList.mock.calls.length;
    const detailCalls = api.capabilityDocumentGet.mock.calls.length;
    const toggle = screen.getByRole("button", { name: "折叠侧栏" });
    toggle.focus();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "展开侧栏" })).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(toggle);
    const toolbar = document.querySelector(".kb-workspace-toolbar") as HTMLElement;
    expect(within(toolbar).getByRole("group", { name: "知识库作用域" })).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "新建知识库" })).toBeTruthy();
    expect(screen.getByText("第二资料库正文")).toBeTruthy();

    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "折叠侧栏" })).toBe(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    expect(selectButton(other.name).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("第二资料库正文")).toBeTruthy();
    expect(api.capabilityDocumentList).toHaveBeenCalledTimes(docsCalls);
    expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(detailCalls);
    expect(document.querySelector("button button")).toBeNull();
  });

  it("当前项目空态的新建默认绑定当前项目，保存后仍在项目视图并选中新库", async () => {
    const created: KnowledgeBase = { ...base, id: "project-kb", name: "项目 A 资料", kind: "project", ownership: "project", projectId: "p1" };
    api.capabilityKbList.mockResolvedValueOnce([]).mockResolvedValue([created]);
    api.capabilityKbCreate.mockResolvedValue(created);
    api.capabilityDocumentList.mockResolvedValue({ documents: [], total: 0, offset: 0, limit: 50, hasMore: false });
    renderProject();
    await screen.findByRole("heading", { name: "「项目 A」还没有知识库" });
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("combobox", { name: "知识库类型" }).textContent).toContain("项目");
    expect(within(dialog).getByRole("combobox", { name: "项目" }).textContent).toContain("项目 A");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: created.name } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(api.capabilityKbCreate).toHaveBeenCalledWith({
      name: created.name, description: "", kind: "project", projectId: "p1", workspaceId: null,
    }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "project", "p1");
    expect(selectButton(created.name).getAttribute("aria-pressed")).toBe("true");
    expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(created.id, expect.objectContaining({ projectId: "p1" }));
  });
});
