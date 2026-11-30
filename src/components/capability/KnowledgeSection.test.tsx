/**
 * @vitest-environment jsdom
 */
//! 知识库工作台（D1 整改）：作用域下推、真实检索、导入部分失败、索引诊断、
//! 关联选择器（不手输 ID）、空态入口与统计口径标注。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityKnowledgeStats: vi.fn(),
  capabilityKbList: vi.fn(),
  capabilityKbCreate: vi.fn(),
  capabilityKbUpdate: vi.fn(),
  capabilityKbDelete: vi.fn(),
  capabilityKbSetFavorite: vi.fn(),
  capabilityKbRebuild: vi.fn(),
  capabilityDocumentList: vi.fn(),
  capabilityDocumentGet: vi.fn(),
  capabilityDocumentImportFile: vi.fn(),
  capabilityDocumentImportFolder: vi.fn(),
  capabilityDocumentImportNote: vi.fn(),
  capabilityDocumentImportCapture: vi.fn(),
  capabilityDocumentCreateText: vi.fn(),
  capabilityDocumentReindex: vi.fn(),
  capabilityDocumentDelete: vi.fn(),
  capabilityKnowledgeSearch: vi.fn(),
  capabilityKnowledgeLinkAdd: vi.fn(),
  capabilityKnowledgeLinkRemove: vi.fn(),
  capabilityKnowledgeLinks: vi.fn(),
  workspaceProjectList: vi.fn(),
  capabilityPickerOptions: vi.fn(),
  notesList: vi.fn(),
  quickCaptureList: vi.fn(),
  workflowList: vi.fn(),
}));

vi.mock("../../lib/bridge", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));

import KnowledgeSection from "./KnowledgeSection";

const base = {
  id: "kb1",
  name: "资料库",
  description: "项目资料",
  kind: "personal" as const,
  ownership: "global" as const,
  projectId: null,
  workspaceId: null,
  favorite: false,
  docCount: 2,
  indexedCount: 1,
  failedCount: 1,
  createdAt: "2026-11-18T00:00:00Z",
  updatedAt: "2026-11-18T00:00:00Z",
};

const indexedDoc = {
  id: "d1",
  kbId: "kb1",
  title: "设定.md",
  sourceKind: "file" as const,
  sourceMode: "reference" as const,
  sourcePath: "D:\\docs\\setting.md",
  mime: "text/markdown",
  sizeBytes: 10,
  contentHash: "h1",
  status: "indexed" as const,
  error: "",
  chunkCount: 1,
  indexedAt: "2026-11-18T00:00:00Z",
  createdAt: "2026-11-18T00:00:00Z",
  updatedAt: "2026-11-18T00:00:00Z",
};

const failedDoc = {
  ...indexedDoc,
  id: "d2",
  title: "丢失.md",
  status: "failed" as const,
  error: "[source_missing] 原始文件不存在",
  chunkCount: 0,
  indexedAt: null,
};

const projects = [
  { id: "p1", name: "项目 A", kind: "general", rootPath: "", status: "active" },
  { id: "p2", name: "项目 B", kind: "novel", rootPath: "", status: "active" },
];

function resetMocks() {
  for (const fn of Object.values(api)) fn.mockReset();
  api.capabilityKnowledgeStats.mockResolvedValue({
    kbCount: 1,
    docCount: 2,
    indexedCount: 1,
    failedCount: 1,
    chunkCount: 1,
  });
  api.capabilityKbList.mockResolvedValue([base]);
  api.capabilityKbCreate.mockResolvedValue({ ...base, id: "kb2", name: "新库" });
  api.capabilityKbUpdate.mockResolvedValue(base);
  api.capabilityKbDelete.mockResolvedValue({ deletedDocs: 2, deletedCopies: 0 });
  api.capabilityKbRebuild.mockResolvedValue({ indexed: 1, failed: 1, skipped: 0 });
  api.capabilityDocumentList.mockResolvedValue({
    documents: [indexedDoc, failedDoc],
    total: 2,
    offset: 0,
    limit: 50,
    hasMore: false,
  });
  api.capabilityDocumentGet.mockImplementation(async (id: string) => ({
    ...(id === "d2" ? failedDoc : indexedDoc),
    content: "正文",
    truncated: false,
    links: [],
  }));
  api.capabilityDocumentImportFile.mockResolvedValue({
    imported: 1,
    skipped: 0,
    duplicates: 0,
    failed: 0,
    items: [],
    documents: [indexedDoc],
  });
  api.capabilityDocumentReindex.mockResolvedValue(indexedDoc);
  api.capabilityDocumentDelete.mockResolvedValue({ deletedCopy: false });
  api.workspaceProjectList.mockResolvedValue({ projects });
  api.capabilityPickerOptions.mockResolvedValue({
    knowledgeBases: [],
    skills: [],
    mcpTools: [],
    tasks: [{ id: "t1", title: "任务一", status: "active" }],
  });
  api.notesList.mockResolvedValue([]);
  api.quickCaptureList.mockResolvedValue([]);
  api.workflowList.mockResolvedValue([]);
}

beforeEach(resetMocks);
afterEach(cleanup);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("KnowledgeSection D1", () => {
  it("统计口径同时标注当前视图与全局统计", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    expect(screen.getByText("当前视图")).toBeTruthy();
    expect(screen.getByText("全局统计")).toBeTruthy();
  });

  it("作用域切换把 scope/projectId 下推后端，不做前端过滤", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "all", undefined);

    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await waitFor(() =>
      expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "global", undefined),
    );

    fireEvent.click(screen.getByRole("button", { name: "未归属" }));
    await waitFor(() =>
      expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "unowned", undefined),
    );
  });

  it("检索结果展示 rank、片段与来源，点击命中直接定位文档", async () => {
    api.capabilityKnowledgeSearch.mockResolvedValue({
      query: "Alpha",
      total: 1,
      limit: 50,
      offset: 0,
      hasMore: false,
      hits: [
        {
          docId: "d1",
          kbId: "kb1",
          kbName: "资料库",
          title: "命中文档",
          sourceKind: "text",
          sourcePath: null,
          snippet: "Alpha 片段内容",
          chunkOffset: 3,
          rank: 0,
          status: "indexed",
          updatedAt: "",
        },
      ],
    });
    render(<KnowledgeSection />);
    await screen.findByText("设定.md");

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    await screen.findByText("命中文档");
    expect(screen.getByText("第 1 位")).toBeTruthy();
    const snippet = await screen.findByText((_, el) => el?.className === "cap-hit-snippet");
    expect(snippet.textContent).toContain("Alpha 片段内容");
    expect(screen.getByText(/分块偏移 3/)).toBeTruthy();

    fireEvent.click(screen.getByText("命中文档"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledWith("d1", undefined));
  });

  it("导入部分失败时逐条展示失败原因并提供重试入口，不只给 toast", async () => {
    api.capabilityDocumentImportFile.mockResolvedValue({
      imported: 1,
      skipped: 0,
      duplicates: 0,
      failed: 1,
      items: [
        { path: "a.md", status: "imported", reason: "" },
        { path: "b.md", status: "failed", reason: "[parse] 不支持的格式" },
      ],
      documents: [indexedDoc],
    });
    render(<KnowledgeSection />);
    await screen.findByText("设定.md");

    fireEvent.click(screen.getByRole("button", { name: "导入文件" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), {
      target: { value: "D:\\docs\\a.md" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));

    await screen.findByText(/不支持的格式/);
    expect(screen.getAllByText(/b\.md/).length).toBeGreaterThan(0);
    expect(within(dialog).getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("索引诊断展示分块数、失败原因与索引时间", async () => {
    render(<KnowledgeSection />);
    await screen.findByText("丢失.md");
    fireEvent.click(screen.getByText("丢失.md"));

    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledWith("d2", undefined));
    const errors = await screen.findAllByText("[source_missing] 原始文件不存在");
    expect(errors.length).toBeGreaterThan(0);
    // 诊断卡片标题与分块数
    expect(screen.getByText("索引诊断")).toBeTruthy();
    expect(screen.getByText("0")).toBeTruthy();
  });

  it("关联选择器只提供搜索选择器，不出现手输数据库 ID 输入框", async () => {
    render(<KnowledgeSection />);
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalled());

    const dialogInputs = document.querySelectorAll("input");
    const idInputs = Array.from(dialogInputs).filter((input) =>
      /目标 ID|ID 或文件路径|数据库 ID/i.test(input.placeholder ?? ""),
    );
    expect(idInputs).toHaveLength(0);
    // 关联类型选择与搜索选择器存在
    expect(screen.getByLabelText("关联目标")).toBeTruthy();
    expect(screen.getByPlaceholderText("搜索并选择关联目标")).toBeTruthy();
  });

  it("没有知识库时给出可执行的新建入口", async () => {
    api.capabilityKbList.mockResolvedValue([]);
    render(<KnowledgeSection />);
    await screen.findByText("还没有知识库");
    expect(screen.getAllByRole("button", { name: "新建知识库" }).length).toBeGreaterThan(0);
  });

  it("知识库为空时给出文件/文件夹/笔记/收集箱/文本导入入口", async () => {
    api.capabilityDocumentList.mockResolvedValue({
      documents: [],
      total: 0,
      offset: 0,
      limit: 50,
      hasMore: false,
    });
    render(<KnowledgeSection />);
    const emptyTitle = await screen.findByText("还没有文档");
    const emptyList = emptyTitle.closest(".cap-list") as HTMLElement;
    expect(within(emptyList).getByRole("button", { name: "导入文件" })).toBeTruthy();
    expect(within(emptyList).getByRole("button", { name: "导入文件夹" })).toBeTruthy();
    expect(within(emptyList).getByRole("button", { name: "从笔记导入" })).toBeTruthy();
    expect(within(emptyList).getByRole("button", { name: "从收集箱导入" })).toBeTruthy();
    expect(within(emptyList).getByRole("button", { name: "新建文本" })).toBeTruthy();
  });

  it("创建 personal 知识库时不绑定项目/工作区", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "新库" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityKbCreate).toHaveBeenCalledWith({
        name: "新库",
        description: "",
        kind: "personal",
        projectId: null,
        workspaceId: null,
      }),
    );
  });

  it("作用域切换后旧列表响应不覆盖新列表", async () => {
    const stale = deferred<(typeof base)[]>();
    api.capabilityKbList.mockImplementationOnce(() => stale.promise);
    render(<KnowledgeSection />);

    api.capabilityKbList.mockResolvedValueOnce([
      { ...base, id: "g1", name: "全局库", ownership: "global" },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await screen.findAllByText("全局库");

    stale.resolve([{ ...base, id: "old", name: "旧库", ownership: "global" }]);
    await waitFor(() => expect(screen.queryByText("旧库")).toBeNull());
    expect(screen.getAllByText("全局库").length).toBeGreaterThan(0);
  });
});
