/**
 * @vitest-environment jsdom
 */
//! 知识库工作台专项整改（2026-12-01）：
//! 作用域下推、列表/检索拆分、检索分页与去重、详情代次隔离、关闭详情、
//! 无空详情列、窄屏步骤、折叠 rail、收藏/恢复不触发选择、无嵌套按钮、
//! 导入/删除刷新与索引分块诊断。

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
  capabilityDocumentChunks: vi.fn(),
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
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({ pickFolder: vi.fn() }));

import KnowledgeSection from "./KnowledgeSection";
import { useUiStore } from "../../store/useUiStore";
import type { KnowledgeDocument, KnowledgeLink } from "../../lib/bridge";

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

const secondBase = {
  ...base,
  id: "kb2",
  name: "第二库",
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

function pageOf(documents: KnowledgeDocument[]) {
  return { documents, total: documents.length, offset: 0, limit: 50, hasMore: false };
}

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
  api.capabilityDocumentList.mockResolvedValue(pageOf([indexedDoc, failedDoc]));
  api.capabilityDocumentGet.mockImplementation(async (id: string) => ({
    ...(id === "d2" ? failedDoc : indexedDoc),
    content: "正文",
    truncated: false,
    links: [],
  }));
  api.capabilityDocumentChunks.mockResolvedValue({
    chunks: [],
    total: 0,
    offset: 0,
    limit: 50,
    hasMore: false,
  });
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
  api.capabilityKnowledgeSearch.mockResolvedValue({
    query: "",
    total: 0,
    limit: 50,
    offset: 0,
    hasMore: false,
    hits: [],
  });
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

beforeEach(() => {
  resetMocks();
  useUiStore.setState({ toast: null, toasts: [] });
});
afterEach(() => {
  cleanup();
  useUiStore.setState({ toast: null, toasts: [] });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function renderList() {
  render(<KnowledgeSection />);
  await screen.findAllByText("资料库");
}

function navSelectButton(name: string): HTMLElement {
  const label = screen.getAllByText(name)[0];
  const button = label.closest("button");
  if (!button) throw new Error(`未找到知识库选择按钮: ${name}`);
  return button;
}

describe("KnowledgeSection 专项整改", () => {
  it("统计口径同时标注当前视图与全局统计", async () => {
    await renderList();
    expect(screen.getByText("当前视图")).toBeTruthy();
    expect(screen.getByText("全局统计")).toBeTruthy();
  });

  it("作用域切换把 scope/projectId 下推后端，不做前端过滤", async () => {
    await renderList();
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

  it("检索结果展示匹配类别、片段与来源，点击命中直接定位文档", async () => {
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
    await renderList();

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    await screen.findByText("命中文档");
    expect(screen.getByText("标题完全匹配")).toBeTruthy();
    expect(screen.queryByText(/第 1 位/)).toBeNull();
    const snippet = await screen.findByText((_, el) => el?.className === "cap-hit-snippet");
    expect(snippet.textContent).toContain("Alpha 片段内容");
    expect(screen.getByText(/分块偏移 3/)).toBeTruthy();
    expect(screen.getByText(/只覆盖已索引文档/)).toBeTruthy();

    fireEvent.click(screen.getByText("命中文档"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledWith("d1", undefined));
  });

  it("输入搜索草稿不触发普通列表请求，Enter 才提交全文检索", async () => {
    await renderList();
    const callsBefore = api.capabilityDocumentList.mock.calls.length;

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    await waitFor(() =>
      expect(api.capabilityDocumentList.mock.calls.length).toBe(callsBefore),
    );
    expect(api.capabilityKnowledgeSearch).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByLabelText("搜索标题或正文"), { key: "Enter" });
    await waitFor(() => expect(api.capabilityKnowledgeSearch).toHaveBeenCalledTimes(1));
    expect(api.capabilityKnowledgeSearch).toHaveBeenCalledWith("Alpha", {
      kbIds: ["kb1"],
      sourceKind: undefined,
      projectId: undefined,
      limit: 50,
      offset: 0,
    });
  });

  it("sourceKind 下推检索，搜索模式隐藏状态筛选", async () => {
    api.capabilityKnowledgeSearch.mockResolvedValue({
      query: "Alpha",
      total: 0,
      limit: 50,
      offset: 0,
      hasMore: false,
      hits: [],
    });
    await renderList();

    fireEvent.click(screen.getByLabelText("来源类型"));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("文件"));

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    await waitFor(() =>
      expect(api.capabilityKnowledgeSearch).toHaveBeenCalledWith(
        "Alpha",
        expect.objectContaining({ sourceKind: "file" }),
      ),
    );
    expect(screen.queryByLabelText("索引状态")).toBeNull();
    expect(screen.getAllByRole("button", { name: "退出检索" }).length).toBeGreaterThan(0);
  });

  it("检索分页按 (docId, chunkOffset) 追加去重", async () => {
    const hitA = {
      docId: "d1",
      kbId: "kb1",
      kbName: "资料库",
      title: "命中A",
      sourceKind: "text" as const,
      sourcePath: null,
      snippet: "A",
      chunkOffset: 0,
      rank: 3,
      status: "indexed",
      updatedAt: "",
    };
    const hitB = { ...hitA, docId: "d2", title: "命中B", chunkOffset: 100 };
    api.capabilityKnowledgeSearch
      .mockResolvedValueOnce({
        query: "Alpha",
        total: 2,
        limit: 50,
        offset: 0,
        hasMore: true,
        hits: [hitA],
      })
      .mockResolvedValueOnce({
        query: "Alpha",
        total: 2,
        limit: 50,
        offset: 1,
        hasMore: false,
        hits: [hitA, hitB],
      });
    await renderList();

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("命中A");

    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
    await screen.findByText("命中B");
    expect(screen.getAllByText("命中A")).toHaveLength(1);
    expect(api.capabilityKnowledgeSearch).toHaveBeenLastCalledWith("Alpha", {
      kbIds: ["kb1"],
      sourceKind: undefined,
      projectId: undefined,
      limit: 50,
      offset: 1,
    });
  });

  it("新查询使旧分页响应失效，不混入新结果", async () => {
    const staleMore = deferred<{
      query: string;
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
      hits: unknown[];
    }>();
    const hitOld = {
      docId: "d1",
      kbId: "kb1",
      kbName: "资料库",
      title: "旧查询命中",
      sourceKind: "text" as const,
      sourcePath: null,
      snippet: "old",
      chunkOffset: 0,
      rank: 3,
      status: "indexed",
      updatedAt: "",
    };
    const hitNew = { ...hitOld, docId: "d2", title: "新查询命中", chunkOffset: 10 };
    api.capabilityKnowledgeSearch.mockImplementation((query: string, opts?: { offset?: number }) => {
      if (query === "旧") {
        if ((opts?.offset ?? 0) === 0) {
          return Promise.resolve({
            query: "旧",
            total: 2,
            limit: 50,
            offset: 0,
            hasMore: true,
            hits: [hitOld],
          });
        }
        return staleMore.promise;
      }
      return Promise.resolve({
        query: "新",
        total: 1,
        limit: 50,
        offset: 0,
        hasMore: false,
        hits: [hitNew],
      });
    });
    await renderList();

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "旧" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("旧查询命中");
    fireEvent.click(screen.getByRole("button", { name: "加载更多" }));

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "新" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("新查询命中");

    staleMore.resolve({
      query: "旧",
      total: 2,
      limit: 50,
      offset: 1,
      hasMore: false,
      hits: [hitOld],
    });
    await waitFor(() => expect(screen.queryByText("旧查询命中")).toBeNull());
    expect(screen.getByText("新查询命中")).toBeTruthy();
  });

  it("快速切换文档时旧详情响应不能覆盖新文档", async () => {
    const oldDetail = deferred<Record<string, unknown>>();
    const listDocs = [
      { ...indexedDoc, id: "d1", title: "文档一" },
      { ...indexedDoc, id: "d2", title: "文档二" },
    ];
    api.capabilityDocumentList.mockResolvedValue(pageOf(listDocs));
    api.capabilityDocumentGet.mockImplementation((id: string) => {
      if (id === "d1") return oldDetail.promise;
      return Promise.resolve({ ...listDocs[1], content: "新正文", truncated: false, links: [] });
    });
    await renderList();
    await screen.findByText("文档一");

    fireEvent.click(screen.getByText("文档一"));
    fireEvent.click(screen.getByText("文档二"));
    await screen.findByText("新正文");
    oldDetail.resolve({ ...listDocs[0], content: "旧正文", truncated: false, links: [] });

    await waitFor(() => expect(screen.queryByText("旧正文")).toBeNull());
    expect(screen.getByText("新正文")).toBeTruthy();
  });

  it("关闭详情后迟到响应不能重新打开", async () => {
    const stale = deferred<Record<string, unknown>>();
    api.capabilityDocumentGet.mockImplementation(() => stale.promise);
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    const slot = document.querySelector(".kb-detail-slot") as HTMLElement;
    expect(slot).toBeTruthy();
    fireEvent.click(within(slot).getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(document.querySelector(".kb-detail-slot")).toBeNull());

    stale.resolve({ ...indexedDoc, content: "迟到正文", truncated: false, links: [] });
    await waitFor(() => expect(document.querySelector(".kb-detail-slot")).toBeNull());
  });

  it("切换知识库清空旧详情且不保留空详情列", async () => {
    api.capabilityKbList.mockResolvedValue([base, secondBase]);
    api.capabilityDocumentList.mockImplementation(async (kbId: string) =>
      kbId === "kb1" ? pageOf([indexedDoc]) : pageOf([{ ...indexedDoc, id: "d3", title: "第二库文档" }]),
    );
    await renderList();

    expect(document.querySelector(".kb-detail-slot")).toBeNull();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(document.querySelector(".kb-detail-slot")).toBeTruthy());

    fireEvent.click(navSelectButton("第二库"));
    await screen.findByText("第二库文档");
    await waitFor(() => expect(document.querySelector(".kb-detail-slot")).toBeNull());
    expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(
      "kb2",
      expect.objectContaining({ offset: 0 }),
    );
  });

  it("索引诊断展示失败原因并提供真实分块读取入口", async () => {
    await renderList();
    await screen.findByText("丢失.md");
    fireEvent.click(screen.getByText("丢失.md"));

    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledWith("d2", undefined));
    fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
    await screen.findAllByText("[source_missing] 原始文件不存在");
    expect(screen.getByText("分块数")).toBeTruthy();
    await waitFor(() =>
      expect(api.capabilityDocumentChunks).toHaveBeenCalledWith("d2", undefined, 0, 50),
    );
    expect(screen.getByText(/没有可展示的分块/)).toBeTruthy();
  });

  it("关联选择器位于关联资源 Tab，不出现手输数据库 ID 输入框", async () => {
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("tab", { name: "关联资源" }));
    await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalled());

    const idInputs = Array.from(document.querySelectorAll("input")).filter((input) =>
      /目标 ID|ID 或文件路径|数据库 ID/i.test(input.placeholder ?? ""),
    );
    expect(idInputs).toHaveLength(0);
    expect(screen.getByLabelText("关联目标")).toBeTruthy();
    expect(screen.getByPlaceholderText("搜索并选择关联目标")).toBeTruthy();
  });

  it("窄屏按 nav/list/detail 分步切换，详情可返回文档列表", async () => {
    await renderList();
    const section = document.querySelector(".knowledge-section") as HTMLElement;
    expect(section.dataset.pane).toBe("nav");

    fireEvent.click(navSelectButton("资料库"));
    await waitFor(() => expect(section.dataset.pane).toBe("list"));

    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(section.dataset.pane).toBe("detail"));
    expect(screen.getByRole("button", { name: "返回文档列表" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "返回文档列表" }));
    await waitFor(() => expect(section.dataset.pane).toBe("list"));
    expect(document.querySelector(".kb-detail-slot")).toBeNull();
  });

  it("折叠导航后由兄弟 rail 重新展开", async () => {
    await renderList();
    fireEvent.click(screen.getByRole("button", { name: "折叠侧栏" }));
    const rail = await screen.findByRole("button", { name: "展开侧栏" });
    expect(document.querySelector(".kb-nav-slot button button")).toBeNull();

    fireEvent.click(rail);
    expect(screen.getByText("知识库导航")).toBeTruthy();
  });

  it("收藏与恢复是独立按钮，不触发知识库选择，也不存在嵌套按钮", async () => {
    api.capabilityKbList.mockResolvedValue([base, secondBase]);
    api.capabilityDocumentList.mockImplementation(async (kbId: string) =>
      kbId === "kb1" ? pageOf([indexedDoc]) : pageOf([{ ...indexedDoc, id: "d3", title: "第二库文档" }]),
    );
    await renderList();
    await waitFor(() => expect(api.capabilityDocumentList).toHaveBeenCalled());
    const before = api.capabilityDocumentList.mock.calls.length;

    const favorites = screen.getAllByRole("button", { name: "收藏知识库" });
    fireEvent.click(favorites[favorites.length - 1]);
    await waitFor(() => expect(api.capabilityKbSetFavorite).toHaveBeenCalledWith("kb2", true));    expect(api.capabilityDocumentList.mock.calls.length).toBe(before);

    expect(document.querySelector("button button")).toBeNull();
  });

  it("没有知识库时给出可执行的新建入口", async () => {
    api.capabilityKbList.mockResolvedValue([]);
    render(<KnowledgeSection />);
    await screen.findByText("还没有知识库");
    expect(screen.getAllByRole("button", { name: "新建知识库" }).length).toBeGreaterThan(0);
  });

  it("知识库为空时五种导入入口只出现一次，并显示库名与数量", async () => {
    api.capabilityDocumentList.mockResolvedValue(pageOf([]));
    await renderList();
    const emptyTitle = await screen.findByText("「资料库」还是空的");
    const empty = emptyTitle.closest(".kb-doc-empty") as HTMLElement;
    expect(within(empty).getByText("0 篇文档")).toBeTruthy();
    expect(within(empty).getAllByRole("button")).toHaveLength(5);
    expect(document.querySelectorAll(".kb-source-card")).toHaveLength(5);
    for (const name of ["导入文件", "导入文件夹", "从笔记导入", "从收集箱导入", "新建文本"]) {
      expect(screen.getAllByText(name)).toHaveLength(1);
      expect(within(empty).getByText(name)).toBeTruthy();
    }
    // 顶部导入组在空库时隐藏，避免与中央空状态重复五种按钮。
    expect(document.querySelector(".kb-import-group")).toBeNull();
  });

  it("筛选无结果时区分空库并提供清除筛选", async () => {
    api.capabilityDocumentList.mockResolvedValue(pageOf([]));
    await renderList();
    await screen.findByText("「资料库」还是空的");

    fireEvent.click(screen.getByLabelText("索引状态"));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("索引失败"));

    await screen.findByText("没有符合筛选条件的文档");
    expect(screen.queryByText("「资料库」还是空的")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    await screen.findByText("「资料库」还是空的");
  });

  it("导入部分失败时逐条展示失败原因并提供重试入口", async () => {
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
    await renderList();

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

  it("导入提交前校验必填参数", async () => {
    await renderList();
    fireEvent.click(screen.getByRole("button", { name: "导入文件" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));

    await within(dialog).findByText("请先填写或选择文件/文件夹路径");
    expect(api.capabilityDocumentImportFile).not.toHaveBeenCalled();
  });

  it("导入明细超过上限时提示明细截断且计数完整", async () => {
    api.capabilityDocumentImportFile.mockResolvedValue({
      imported: 250,
      skipped: 0,
      duplicates: 0,
      failed: 0,
      items: [{ path: "a.md", status: "imported", reason: "" }],
      documents: [indexedDoc],
    });
    await renderList();

    fireEvent.click(screen.getByRole("button", { name: "导入文件" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), {
      target: { value: "D:\\docs\\a.md" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));

    await within(dialog).findByText(/明细仅展示前 1 条/);
    expect(within(dialog).getByText(/本次共 250 项/)).toBeTruthy();
  });

  it("删除文档后关闭详情并刷新当前库", async () => {
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
    const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
    fireEvent.click(within(detail).getByRole("button", { name: "删除" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));

    await waitFor(() => expect(api.capabilityDocumentDelete).toHaveBeenCalledWith("d1"));
    await waitFor(() => expect(document.querySelector(".kb-detail-slot")).toBeNull());
    expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(
      "kb1",
      expect.objectContaining({ offset: 0 }),
    );
  });

  it("创建 personal 知识库时不绑定项目/工作区", async () => {
    await renderList();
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

  it("列表加载失败显示错误态而不是空库", async () => {
    api.capabilityKbList.mockRejectedValue(new Error("数据库不可用"));
    render(<KnowledgeSection />);
    await screen.findByText("加载失败，请重试");
    await screen.findByText("知识库列表加载失败");
    expect(screen.queryByText("还没有知识库")).toBeNull();
    expect(screen.getAllByRole("button", { name: "重试" }).length).toBeGreaterThan(0);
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

  it("成功反馈走全局 Toast，不创建知识库 Grid 行", async () => {
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalled());
    const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
    fireEvent.click(within(detail).getByRole("button", { name: "重建索引" }));

    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "索引已重建")).toBe(true),
    );
    const section = document.querySelector(".knowledge-section") as HTMLElement;
    expect(Array.from(section.children).map((node) => node.className)).toEqual([
      "kb-nav-slot",
      "kb-docs-slot",
      "kb-detail-slot",
    ]);
    expect(document.querySelector(".kb-notice")).toBeNull();
    expect(document.querySelector(".knowledge-section > .cap-warning")).toBeNull();
  });

  it("KbEditDialog 校验错误只出现一次，且不写页面级警告", async () => {
    await renderList();
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));

    await within(dialog).findByText("知识库名称不能为空");
    expect(screen.getAllByText("知识库名称不能为空")).toHaveLength(1);
    expect(document.querySelector(".knowledge-section > .cap-warning")).toBeNull();
  });

  it("服务端失败只发一条错误 Toast，弹窗保持打开", async () => {
    api.capabilityKbCreate.mockRejectedValue(new Error("知识库写入失败"));
    await renderList();
    fireEvent.click(screen.getByRole("button", { name: "新建知识库" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "失败库" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => {
      const errors = useUiStore.getState().toasts.filter((toast) => toast.kind === "error");
      expect(errors.map((toast) => toast.message)).toEqual(["知识库写入失败"]);
    });
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(document.querySelector(".knowledge-section > .cap-warning")).toBeNull();
  });

  it("切换作用域立即清空旧列表，不等新响应", async () => {
    await renderList();
    const slow = deferred<(typeof base)[]>();
    api.capabilityKbList.mockImplementationOnce(() => slow.promise);
    fireEvent.click(screen.getByRole("button", { name: "全局" }));

    await waitFor(() => expect(screen.queryByText("资料库")).toBeNull());
    expect(screen.queryByText("设定.md")).toBeNull();
    expect(document.querySelector(".kb-doc-empty")).toBeNull();
    slow.resolve([{ ...base, id: "g1", name: "全局库", ownership: "global" }]);
    await screen.findAllByText("全局库");
  });

  it("作用域请求失败时不回填旧作用域数据", async () => {
    await renderList();
    api.capabilityKbList.mockRejectedValueOnce(new Error("作用域查询失败"));
    fireEvent.click(screen.getByRole("button", { name: "全局" }));

    await screen.findByText("知识库列表加载失败");
    expect(screen.queryByText("资料库")).toBeNull();
    expect(screen.queryByText("设定.md")).toBeNull();
    expect(screen.getByText("加载失败，请重试")).toBeTruthy();
  });

  it("快速切换知识库时旧文档请求不覆盖新库列表", async () => {
    api.capabilityKbList.mockResolvedValue([base, secondBase]);
    const slowKb2 = deferred<ReturnType<typeof pageOf>>();
    api.capabilityDocumentList.mockImplementation((kbId: string) =>
      kbId === "kb2"
        ? slowKb2.promise
        : Promise.resolve(pageOf([indexedDoc])),
    );
    await renderList();
    await screen.findByText("设定.md");

    fireEvent.click(navSelectButton("第二库"));
    fireEvent.click(navSelectButton("资料库"));
    await screen.findByText("设定.md");

    slowKb2.resolve(pageOf([{ ...indexedDoc, id: "d3", title: "第二库文档" }]));
    await waitFor(() => expect(screen.queryByText("第二库文档")).toBeNull());
    expect(screen.getByText("设定.md")).toBeTruthy();
  });

  it("重建 KB 过程中切库，旧 KB 不覆盖新库文档列表", async () => {
    api.capabilityKbList.mockResolvedValue([base, secondBase]);
    api.capabilityDocumentList.mockImplementation((kbId: string) =>
      Promise.resolve(
        kbId === "kb1"
          ? pageOf([indexedDoc])
          : pageOf([{ ...indexedDoc, id: "d3", title: "第二库文档" }]),
      ),
    );
    const rebuild = deferred<{ indexed: number; failed: number; skipped: number }>();
    api.capabilityKbRebuild.mockReturnValue(rebuild.promise);
    await renderList();
    await screen.findByText("设定.md");

    fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
    fireEvent.click(navSelectButton("第二库"));
    await screen.findByText("第二库文档");
    const callsAfterSwitch = api.capabilityDocumentList.mock.calls.length;

    rebuild.resolve({ indexed: 1, failed: 0, skipped: 2 });
    await waitFor(() =>
      expect(
        useUiStore.getState().toasts.some((toast) => toast.message.includes("重建完成")),
      ).toBe(true),
    );
    expect(api.capabilityDocumentList.mock.calls.length).toBe(callsAfterSwitch);
    expect(screen.queryByText("设定.md")).toBeNull();
    expect(screen.getByText("第二库文档")).toBeTruthy();
  });

  it("重索引过程中切换文档，不会被强行切回旧文档", async () => {
    const docOne = { ...indexedDoc, id: "d1", title: "文档一" };
    const docTwo = { ...indexedDoc, id: "d2", title: "文档二" };
    api.capabilityDocumentList.mockResolvedValue(pageOf([docOne, docTwo]));
    api.capabilityDocumentGet.mockImplementation(async (id: string) => ({
      ...(id === "d1" ? docOne : docTwo),
      content: id === "d1" ? "旧正文" : "新正文",
      truncated: false,
      links: [],
    }));
    const reindex = deferred<typeof indexedDoc>();
    api.capabilityDocumentReindex.mockReturnValue(reindex.promise);
    await renderList();
    await screen.findByText("文档一");

    fireEvent.click(screen.getByText("文档一"));
    await screen.findByText("旧正文");
    const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
    fireEvent.click(within(detail).getByRole("button", { name: "重建索引" }));
    fireEvent.click(screen.getByText("文档二"));
    await screen.findByText("新正文");

    reindex.resolve(indexedDoc);
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "索引已重建")).toBe(true),
    );
    expect(screen.queryByText("旧正文")).toBeNull();
    expect(screen.getByText("新正文")).toBeTruthy();
    expect(api.capabilityDocumentGet).toHaveBeenLastCalledWith("d2", undefined);
  });

  it("关联添加失败保留用户选择与标签，且不会重复提交", async () => {
    let rejectLink!: (error: unknown) => void;
    const pending = new Promise<KnowledgeLink[]>((_, reject) => {
      rejectLink = reject;
    });
    api.capabilityKnowledgeLinkAdd.mockReturnValue(pending);
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("tab", { name: "关联资源" }));
    await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalled());

    const target = screen.getByRole("combobox", { name: "搜索并选择关联目标" });
    fireEvent.click(target);
    fireEvent.click(within(screen.getByRole("listbox")).getByText("任务一"));
    fireEvent.change(screen.getByLabelText("标签（可选）"), { target: { value: "自定义标签" } });
    const add = screen.getByRole("button", { name: "添加关联" });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(api.capabilityKnowledgeLinkAdd).toHaveBeenCalledTimes(1);

    rejectLink(new Error("关联写入失败"));
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "关联写入失败")).toBe(true),
    );
    expect((screen.getByRole("combobox", { name: "搜索并选择关联目标" }) as HTMLInputElement).value).toBe(
      "任务一",
    );
    expect((screen.getByLabelText("标签（可选）") as HTMLInputElement).value).toBe("自定义标签");
  });

  it("关联迟到响应不会污染新文档", async () => {
    const docTwo = { ...indexedDoc, id: "d2", title: "文档二" };
    api.capabilityDocumentList.mockResolvedValue(pageOf([indexedDoc, docTwo]));
    api.capabilityDocumentGet.mockImplementation(async (id: string) => ({
      ...(id === "d1" ? indexedDoc : docTwo),
      content: id === "d1" ? "旧正文" : "新正文",
      truncated: false,
      links: [],
    }));
    const pending = deferred<KnowledgeLink[]>();
    api.capabilityKnowledgeLinkAdd.mockReturnValue(pending.promise);
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await screen.findByText("旧正文");
    fireEvent.click(screen.getByRole("tab", { name: "关联资源" }));
    await waitFor(() => expect(api.capabilityPickerOptions).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("combobox", { name: "搜索并选择关联目标" }));
    fireEvent.click(within(screen.getByRole("listbox")).getByText("任务一"));
    fireEvent.click(screen.getByRole("button", { name: "添加关联" }));

    fireEvent.click(screen.getByText("文档二"));
    await screen.findByText("新正文");
    fireEvent.click(screen.getByRole("tab", { name: "关联资源" }));
    await screen.findByText("暂无关联资源，可在下方通过搜索选择器添加。");

    pending.resolve([
      {
        id: "l-old",
        docId: "d1",
        targetKind: "task",
        targetId: "t1",
        label: "旧文档关联",
        createdAt: "2026-12-01T00:00:00Z",
      },
    ]);
    await waitFor(() => expect(screen.queryByText(/旧文档关联/)).toBeNull());
    expect(screen.getByText("暂无关联资源，可在下方通过搜索选择器添加。")).toBeTruthy();
  });

  it("检索草稿与已提交查询有明确区别，头部统计使用检索 total", async () => {
    const hit = {
      docId: "d1",
      kbId: "kb1",
      kbName: "资料库",
      title: "Alpha 命中",
      sourceKind: "text" as const,
      sourcePath: null,
      snippet: "Alpha",
      chunkOffset: 0,
      rank: 0,
      status: "indexed",
      updatedAt: "",
    };
    api.capabilityKnowledgeSearch.mockResolvedValue({
      query: "Alpha",
      total: 3,
      limit: 50,
      offset: 0,
      hasMore: false,
      hits: [hit],
    });
    await renderList();
    expect(screen.getByText("文档 2")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    expect(screen.getByText(/检索草稿未提交/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("Alpha 命中");

    expect(screen.getByText("检索命中 3")).toBeTruthy();
    expect(screen.getByText("正在检索：《Alpha》")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Beta" } });
    expect(screen.getByText(/草稿与当前检索不一致/)).toBeTruthy();
    expect(screen.getByText("Alpha 命中")).toBeTruthy();
  });

  it("切换知识库清理旧检索与草稿", async () => {
    api.capabilityKbList.mockResolvedValue([base, secondBase]);
    api.capabilityDocumentList.mockImplementation((kbId: string) =>
      Promise.resolve(
        kbId === "kb1"
          ? pageOf([indexedDoc])
          : pageOf([{ ...indexedDoc, id: "d3", title: "第二库文档" }]),
      ),
    );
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
          title: "Alpha 命中",
          sourceKind: "text" as const,
          sourcePath: null,
          snippet: "Alpha",
          chunkOffset: 0,
          rank: 0,
          status: "indexed",
          updatedAt: "",
        },
      ],
    });
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("Alpha 命中");

    fireEvent.click(navSelectButton("第二库"));
    await screen.findByText("第二库文档");
    expect(screen.queryByText(/正在检索/)).toBeNull();
    expect(screen.queryByText("Alpha 命中")).toBeNull();
    expect((screen.getByLabelText("搜索标题或正文") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("文档 1")).toBeTruthy();
  });

  it("详情 loading 与 error 都不允许删除，error 只提供重试和返回", async () => {
    const pending = deferred<Record<string, unknown>>();
    api.capabilityDocumentGet.mockReturnValue(pending.promise);
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    const loadingDetail = document.querySelector(".kb-detail-slot") as HTMLElement;
    await screen.findByText("加载中…");
    expect(within(loadingDetail).queryByRole("button", { name: "删除" })).toBeNull();
    expect(within(loadingDetail).queryByRole("button", { name: "重建索引" })).toBeNull();

    cleanup();
    api.capabilityDocumentGet.mockRejectedValue(new Error("详情读取失败"));
    await renderList();
    await screen.findByText("设定.md");
    fireEvent.click(screen.getByText("设定.md"));
    await screen.findByText("文档详情加载失败");
    const errorDetail = document.querySelector(".kb-detail-slot") as HTMLElement;
    expect(within(errorDetail).queryByRole("button", { name: "删除" })).toBeNull();
    expect(within(errorDetail).queryByRole("button", { name: "重建索引" })).toBeNull();
    expect(within(errorDetail).getByRole("button", { name: "重试" })).toBeTruthy();
    expect(within(errorDetail).getAllByRole("button", { name: "返回文档列表" }).length).toBeGreaterThan(0);
    expect(api.capabilityDocumentDelete).not.toHaveBeenCalled();
  });

  it("文档切换重置详情 Tab，不保留旧诊断选择", async () => {
    const docOne = { ...indexedDoc, id: "d1", title: "文档一" };
    const docTwo = { ...indexedDoc, id: "d2", title: "文档二" };
    api.capabilityDocumentList.mockResolvedValue(pageOf([docOne, docTwo]));
    api.capabilityDocumentGet.mockImplementation(async (id: string) => ({
      ...(id === "d1" ? docOne : docTwo),
      content: id === "d1" ? "正文一" : "正文二",
      truncated: false,
      links: [],
    }));
    await renderList();
    await screen.findByText("文档一");
    fireEvent.click(screen.getByText("文档一"));
    await screen.findByText("正文一");
    fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
    fireEvent.click(screen.getByText("文档二"));
    await screen.findByText("正文二");
    expect(screen.getByRole("tab", { name: "内容预览" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("索引分块")).toBeNull();
  });
});
