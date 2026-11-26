/**
 * @vitest-environment jsdom
 */
//! 知识库子页：真实绑定、导入、失败状态、重建与删除。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  capabilityKnowledgeStats: vi.fn(),
  capabilityKbList: vi.fn(),
  capabilityKbGet: vi.fn(),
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
  workspaceProjectList: vi.fn(),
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
    limit: 100,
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

function page(documents: (typeof indexedDoc)[]) {
  return {
    documents,
    total: documents.length,
    offset: 0,
    limit: 100,
    hasMore: false,
  };
}

describe("KnowledgeSection", () => {
  it("创建 personal 知识库时不绑定项目/工作区", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    fireEvent.click(screen.getByRole("button", { name: /新建知识库/ }));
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

  it("project 类型必须选择真实项目，选择后提交 projectId", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    fireEvent.click(screen.getByRole("button", { name: /新建知识库/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "项目库" } });
    fireEvent.click(within(dialog).getByRole("combobox", { name: "知识库类型" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(api.capabilityKbCreate).not.toHaveBeenCalled());
    expect(await screen.findByText("项目类型知识库必须选择真实项目")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("combobox", { name: "项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目 A" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityKbCreate).toHaveBeenCalledWith({
        name: "项目库",
        description: "",
        kind: "project",
        projectId: "p1",
        workspaceId: null,
      }),
    );
  });

  it("编辑时可见并更新绑定关系", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("combobox", { name: "知识库类型" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目" }));
    fireEvent.click(within(dialog).getByRole("combobox", { name: "项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "项目 B" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(api.capabilityKbUpdate).toHaveBeenCalledWith("kb1", {
        name: "资料库",
        description: "项目资料",
        kind: "project",
        projectId: "p2",
        workspaceId: null,
      }),
    );
  });

  it("导入引用文件走真实 command 参数", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    fireEvent.click(screen.getByRole("button", { name: "导入文件" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), {
      target: { value: "D:\\docs\\a.md" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));
    await waitFor(() =>
      expect(api.capabilityDocumentImportFile).toHaveBeenCalledWith(
        "kb1",
        "D:\\docs\\a.md",
        "reference",
        undefined,
      ),
    );
  });

  it("失败文档展示诊断原因，重建与删除调用真实命令", async () => {    render(<KnowledgeSection />);
    await screen.findByText("丢失.md");
    fireEvent.click(screen.getByText("丢失.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledWith("d2", undefined));
    expect(await screen.findByText("[source_missing] 原始文件不存在")).toBeTruthy();
    expect(screen.getAllByText("索引失败").length).toBeGreaterThan(0);

    fireEvent.click(screen.getAllByRole("button", { name: /重建索引/ }).at(-1)!);
    await waitFor(() => expect(api.capabilityDocumentReindex).toHaveBeenCalledWith("d2"));

    fireEvent.click(screen.getAllByRole("button", { name: /删除/ }).at(-1)!);
    const confirm = await screen.findByRole("dialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(api.capabilityDocumentDelete).toHaveBeenCalledWith("d2"));
  });

  it("作用域切片下推后端参数，不做前端过滤", async () => {
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "all", undefined);

    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await waitFor(() =>
      expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "global", undefined),
    );
  });

  it("未归属知识库展示恢复入口并按显式选择重绑", async () => {
    api.capabilityKbList.mockResolvedValue([{ ...base, ownership: "unowned", projectId: null }]);
    render(<KnowledgeSection />);
    await screen.findAllByText("资料库");
    expect(screen.getByText(/原绑定的项目已删除/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "转为全局" }));
    await waitFor(() =>
      expect(api.capabilityKbUpdate).toHaveBeenCalledWith("kb1", {
        name: "资料库",
        description: "项目资料",
        kind: "personal",
        projectId: null,
        workspaceId: null,
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "未归属" }));
    await waitFor(() =>
      expect(api.capabilityKbList).toHaveBeenLastCalledWith(undefined, undefined, "unowned", undefined),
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

    // 第一个（旧作用域）请求迟到：不得把旧列表写回新作用域。
    stale.resolve([{ ...base, id: "old", name: "旧库", ownership: "global" }]);
    await waitFor(() => expect(screen.queryByText("旧库")).toBeNull());
    expect(screen.getAllByText("全局库").length).toBeGreaterThan(0);
  });

  it("快速切换知识库时旧的文档请求不覆盖新选择", async () => {
    const kb1 = { ...base, id: "kb1", name: "库一" };
    const kb2 = { ...base, id: "kb2", name: "库二" };
    api.capabilityKbList.mockResolvedValue([kb1, kb2]);
    const doc1 = { ...indexedDoc, id: "d1", kbId: "kb1", title: "一文档" };
    const doc2 = { ...indexedDoc, id: "d2", kbId: "kb2", title: "二文档" };
    api.capabilityDocumentList.mockImplementation(async (kbId: string) =>
      page([kbId === "kb1" ? doc1 : doc2]),
    );
    render(<KnowledgeSection />);
    await screen.findByText("一文档");

    // 切到库二：请求挂起；随后切回库一，库一的响应先到。
    const pending = deferred<ReturnType<typeof page>>();
    api.capabilityDocumentList.mockImplementationOnce(() => pending.promise);
    fireEvent.click(screen.getByRole("button", { name: /库二/ }));
    await waitFor(() =>
      expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(
        "kb2",
        expect.objectContaining({ projectId: undefined }),
      ),
    );
    api.capabilityDocumentList.mockResolvedValueOnce(page([doc1]));
    fireEvent.click(screen.getByRole("button", { name: /库一/ }));
    await screen.findByText("一文档");

    pending.resolve(page([doc2]));
    await waitFor(() => expect(screen.queryByText("二文档")).toBeNull());
    expect(screen.getByText("一文档")).toBeTruthy();
  });

  it("快速点选文档时旧详情响应不覆盖当前选择", async () => {
    const doc1 = { ...indexedDoc, id: "d1", title: "文档一" };
    const doc2 = { ...indexedDoc, id: "d2", title: "文档二" };
    api.capabilityDocumentList.mockResolvedValue(page([doc1, doc2]));
    const detail = (doc: typeof indexedDoc, content: string) => ({
      ...doc,
      content,
      truncated: false,
      links: [],
    });
    api.capabilityDocumentGet.mockImplementation(async (id: string) =>
      id === "d1" ? detail(doc1, "正文一") : detail(doc2, "正文二"),
    );
    render(<KnowledgeSection />);
    await screen.findByText("文档一");

    const pending = deferred<ReturnType<typeof detail>>();
    api.capabilityDocumentGet.mockImplementationOnce(() => pending.promise);
    fireEvent.click(screen.getByText("文档一"));
    api.capabilityDocumentGet.mockResolvedValueOnce(detail(doc2, "正文二"));
    fireEvent.click(screen.getByText("文档二"));
    await screen.findByText("正文二");

    pending.resolve(detail(doc1, "正文一"));
    await waitFor(() => expect(screen.queryByText("正文一")).toBeNull());
    expect(screen.getByText("正文二")).toBeTruthy();
  });

  it("搜索被查询条件作废后按钮恢复可用，旧结果不落地", async () => {
    render(<KnowledgeSection />);
    await screen.findByText("丢失.md");
    const pending = deferred<{
      query: string;
      hits: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    }>();
    api.capabilityKnowledgeSearch.mockImplementationOnce(() => pending.promise);
    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(api.capabilityKnowledgeSearch).toHaveBeenCalled());
    const searchButton = () => screen.getByRole("button", { name: "搜索" }) as HTMLButtonElement;
    expect(searchButton().disabled).toBe(true);

    // 改查询条件即作废旧搜索：搜索按钮必须恢复，而不是永远停在禁用态。
    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Beta" } });
    await waitFor(() => expect(searchButton().disabled).toBe(false));

    pending.resolve({
      query: "Alpha",
      total: 1,
      hits: [
        {
          docId: "d1",
          kbId: "kb1",
          kbName: "资料库",
          title: "过期命中",
          sourceKind: "text",
          sourcePath: null,
          snippet: "Alpha",
          chunkOffset: 0,
          rank: 0,
          status: "indexed",
          updatedAt: "",
        },
      ],
      limit: 50,
      offset: 0,
      hasMore: false,
    });
    await waitFor(() => expect(screen.queryByText("过期命中")).toBeNull());
    expect(screen.queryByText(/共 1 条匹配/)).toBeNull();
    expect(searchButton().disabled).toBe(false);
  });

  it("搜索不占用写操作忙碌态，切换作用域立即复位搜索态", async () => {
    const detail = { ...failedDoc, content: "正文", truncated: false, links: [] };
    api.capabilityDocumentGet.mockResolvedValue(detail);
    render(<KnowledgeSection />);
    await screen.findByText("丢失.md");
    fireEvent.click(screen.getByText("丢失.md"));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalled());

    const pending = deferred<never>();
    api.capabilityKnowledgeSearch.mockImplementationOnce(() => pending.promise);
    fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(api.capabilityKnowledgeSearch).toHaveBeenCalled());

    // 搜索在途时写操作按钮仍可用：两者不能共用一个 busy。
    const reindex = screen.getAllByRole("button", { name: /重建索引/ }).at(-1) as HTMLButtonElement;
    expect(reindex.disabled).toBe(false);

    // 切换作用域：旧搜索作废，搜索按钮恢复且不残留结果。
    api.capabilityKbList.mockResolvedValueOnce([{ ...base, id: "g1", name: "全局库", ownership: "global" }]);
    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await screen.findAllByText("全局库");
    const searchButton = () => screen.getByRole("button", { name: "搜索" }) as HTMLButtonElement;
    await waitFor(() => expect(searchButton().disabled).toBe(false));
    expect(screen.queryByText(/共 0 条匹配/)).toBeNull();
    expect(screen.queryByText(/共 1 条匹配/)).toBeNull();
  });

  it("作用域切换立即清除不属于新作用域的文档与详情", async () => {
    render(<KnowledgeSection />);
    await screen.findByText("丢失.md");
    fireEvent.click(screen.getByText("丢失.md"));
    await screen.findAllByText("正文");

    // 新作用域没有知识库：清空后不应被旧文档重新填充。
    api.capabilityKbList.mockResolvedValueOnce([]);
    fireEvent.click(screen.getByRole("button", { name: "全局" }));
    await waitFor(() => expect(screen.queryAllByText("正文")).toHaveLength(0));
    expect(screen.queryByText("丢失.md")).toBeNull();
  });
});
