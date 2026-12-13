/**
 * @vitest-environment jsdom
 */
//! 知识库工作台专项整改（2026-12-01）：
//! 作用域下推、列表/检索拆分、检索分页与去重、详情代次隔离、关闭详情、
//! 无空详情列、窄屏步骤、收藏/恢复不触发选择、无嵌套按钮、
//! 导入/删除刷新与索引分块诊断。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
  capabilityDocumentCheckSource: vi.fn(),
  capabilityDocumentUpdateFromSource: vi.fn(),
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
import { ProjectContextProvider, type ProjectContextValue } from "../../workbench/ProjectContext";
import { useUiStore } from "../../store/useUiStore";
import type { KnowledgeBase, KnowledgeDocument, KnowledgeImportReport, KnowledgeLink, KnowledgeSearchPage, KnowledgeSourceCheck } from "../../lib/bridge";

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
  api.capabilityDocumentCheckSource.mockImplementation(async (docId: string) => ({
    docId, sourceKind: "file", sourceMode: "reference", status: "current",
    checkedAt: "2026-12-08T00:00:00Z", indexedAt: indexedDoc.indexedAt,
    sourceHash: "h1", indexedHash: "h1", reasonCode: "current", reason: "",
  }));
  api.capabilityDocumentUpdateFromSource.mockResolvedValue(indexedDoc);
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

function sourceResult(status: KnowledgeSourceCheck["status"], docId = "d1"): KnowledgeSourceCheck {
  return {
    docId, sourceKind: "file", sourceMode: "reference", status,
    checkedAt: "2026-12-08T03:00:00Z", indexedAt: indexedDoc.indexedAt,
    indexedHash: "h1", sourceHash: status === "changed" ? "h2" : status === "current" ? "h1" : null,
    reasonCode: status === "missing" ? "source_missing" : status === "inaccessible" ? "source_unreadable" : status,
    reason: "",
  };
}

async function openSourceDiagnostics() {
  await renderList();
  fireEvent.click(await screen.findByText(indexedDoc.title));
  await screen.findByRole("tab", { name: "索引诊断" });
  await waitFor(() => expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
  return screen.getByRole("tabpanel", { name: "索引诊断" });
}

describe("知识来源新鲜度与确认更新", () => {
  it("只检查选中文档且正文先显示，正常来源不增加列表或正文提示", async () => {
    const pending = deferred<KnowledgeSourceCheck>();
    api.capabilityDocumentCheckSource.mockReturnValueOnce(pending.promise);
    await renderList();
    expect(api.capabilityDocumentCheckSource).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByText(indexedDoc.title));
    await screen.findByText("正文");
    expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(1);
    expect(api.capabilityDocumentReindex).not.toHaveBeenCalled();
    await act(async () => pending.resolve(sourceResult("current")));
    expect(document.querySelector(".kb-source-notice")).toBeNull();
    expect(document.querySelector(".kb-docs .kb-source-alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看来源诊断" })).toBeNull();
  });

  it.each([
    ["changed", "来源已更新"], ["missing", "来源已失效"], ["inaccessible", "检查失败"],
  ] as const)("%s 独立于索引状态显示列表提示并可从正文进入诊断", async (status, label) => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult(status));
    await renderList();
    fireEvent.click(await screen.findByText(indexedDoc.title));
    await screen.findByRole("button", { name: "查看来源诊断" });
    expect(document.querySelector(".kb-docs .kb-source-alert")?.textContent).toBe(label);
    expect(document.querySelector(".kb-detail-meta")?.textContent).toContain("已索引");
    fireEvent.click(screen.getByRole("button", { name: "查看来源诊断" }));
    const panel = screen.getByRole("tabpanel", { name: "索引诊断" });
    expect(within(panel).getByText(label)).toBeTruthy();
    expect(within(panel).getAllByText("索引时间")).toHaveLength(1);
    expect(within(panel).getByText("知识快照 Hash")).toBeTruthy();
    expect(within(panel).getByText("最新来源 Hash")).toBeTruthy();
    if (status === "missing") expect(within(panel).queryByRole("button", { name: "查看变化" })).toBeNull();
    if (status === "inaccessible") {
      api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("current"));
      fireEvent.click(within(panel).getByRole("button", { name: "重新检查" }));
      await within(panel).findByText("来源一致");
    }
  });

  it("独立文本不显示异常或多余检查动作", async () => {
    api.capabilityDocumentGet.mockResolvedValue({ ...indexedDoc, sourceKind: "text", sourcePath: null, content: "正文", truncated: false, links: [] });
    api.capabilityDocumentCheckSource.mockResolvedValue({ ...sourceResult("standalone"), sourceKind: "text" });
    const panel = await openSourceDiagnostics();
    await within(panel).findByText("独立知识");
    expect(document.querySelector(".kb-docs .kb-source-alert")).toBeNull();
    expect(within(panel).queryByRole("button", { name: "检查来源" })).toBeNull();
    expect(within(panel).queryByRole("alert")).toBeNull();
  });

  it("查看变化重新读取来源，取消与 Esc 都保留原快照且不调用更新", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    const panel = await openSourceDiagnostics();
    fireEvent.click(await within(panel).findByRole("button", { name: "查看变化" }));
    const dialog = await screen.findByRole("dialog", { name: "更新知识快照" });
    expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(2);
    expect(within(dialog).getByText(indexedDoc.title)).toBeTruthy();
    expect(within(dialog).getByText("已变化，与当前知识快照不一致")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(api.capabilityDocumentUpdateFromSource).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole("button", { name: "查看变化" }));
    await screen.findByRole("dialog", { name: "更新知识快照" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "更新知识快照" })).toBeNull());
    expect(api.capabilityDocumentUpdateFromSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "内容预览" }));
    expect(screen.getByText("正文")).toBeTruthy();
  });

  it("确认提交两个 Hash，更新期间禁止重复提交并刷新详情、列表和统计", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    const pending = deferred<KnowledgeDocument>();
    api.capabilityDocumentUpdateFromSource.mockReturnValueOnce(pending.promise);
    const panel = await openSourceDiagnostics();
    fireEvent.click(await within(panel).findByRole("button", { name: "查看变化" }));
    const dialog = await screen.findByRole("dialog", { name: "更新知识快照" });
    const initialStatsCalls = api.capabilityKnowledgeStats.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "确认更新" }));
    expect(api.capabilityDocumentUpdateFromSource).toHaveBeenCalledWith("d1", "h2", "h1", undefined);
    const busyButton = within(dialog).getByRole("button", { name: "正在更新…" }) as HTMLButtonElement;
    expect(busyButton.disabled).toBe(true);
    expect((within(dialog).getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(busyButton);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.getByRole("dialog", { name: "更新知识快照" })).toBeTruthy();
    expect(api.capabilityDocumentUpdateFromSource).toHaveBeenCalledTimes(1);
    api.capabilityDocumentGet.mockResolvedValue({ ...indexedDoc, contentHash: "h2", content: "新版正文", links: [], truncated: false });
    await act(async () => pending.resolve({ ...indexedDoc, contentHash: "h2" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "更新知识快照" })).toBeNull());
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(2));
    expect(api.capabilityDocumentList).toHaveBeenCalledTimes(2);
    expect(api.capabilityKnowledgeStats.mock.calls.length).toBeGreaterThan(initialStatsCalls);
    fireEvent.click(screen.getByRole("tab", { name: "内容预览" }));
    await screen.findByText("新版正文");
    expect(useUiStore.getState().toasts.some((toast) => toast.message.includes("知识快照已更新"))).toBe(true);
  });

  it("更新失败保留原详情和列表，确认框显示局部错误", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    api.capabilityDocumentUpdateFromSource.mockRejectedValue(new Error("[source_unreadable] 来源读取失败"));
    const panel = await openSourceDiagnostics();
    fireEvent.click(await within(panel).findByRole("button", { name: "查看变化" }));
    const dialog = await screen.findByRole("dialog", { name: "更新知识快照" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认更新" }));
    await within(dialog).findByRole("alert");
    expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(1);
    expect(api.capabilityDocumentList).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("tab", { name: "内容预览" }));
    expect(screen.getByText("正文")).toBeTruthy();
  });

  it("旧文档的检查响应不能影响新文档或在列表泄漏异常", async () => {
    const pending = deferred<KnowledgeSourceCheck>();
    api.capabilityDocumentCheckSource.mockReturnValueOnce(pending.promise).mockResolvedValue(sourceResult("current", "d2"));
    await renderList();
    fireEvent.click(await screen.findByText(indexedDoc.title));
    await screen.findByText("正文");
    fireEvent.click(within(document.querySelector(".kb-docs") as HTMLElement).getByText(failedDoc.title));
    await waitFor(() => expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(2));
    await act(async () => pending.resolve(sourceResult("changed")));
    expect(document.querySelectorAll(".kb-source-alert")).toHaveLength(0);
    expect(document.querySelector(".kb-detail .cap-col-head")?.textContent).toContain(failedDoc.title);
  });

  it("切换作用域后同一文档 ID 的旧来源响应不能污染新作用域", async () => {
    const pending = deferred<KnowledgeSourceCheck>();
    api.capabilityDocumentCheckSource.mockReturnValueOnce(pending.promise).mockResolvedValue(sourceResult("current"));
    await renderList();
    fireEvent.click(await screen.findByText(indexedDoc.title));
    await screen.findByText("正文");
    fireEvent.click(screen.getByRole("button", { name: "未归属" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "未归属" }).getAttribute("aria-pressed")).toBe("true"));
    fireEvent.click(await screen.findByText(indexedDoc.title));
    await waitFor(() => expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(2));
    await act(async () => pending.resolve(sourceResult("changed")));
    expect(document.querySelectorAll(".kb-source-alert")).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
    await screen.findByText("来源一致");
  });

  it("查看变化的迟到结果不能在用户切换文档后打开旧确认框", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    const panel = await openSourceDiagnostics();
    const pending = deferred<KnowledgeSourceCheck>();
    api.capabilityDocumentCheckSource.mockReturnValueOnce(pending.promise).mockResolvedValue(sourceResult("current", "d2"));
    fireEvent.click(await within(panel).findByRole("button", { name: "查看变化" }));
    fireEvent.click(within(document.querySelector(".kb-docs") as HTMLElement).getByText(failedDoc.title));
    await waitFor(() => expect(api.capabilityDocumentCheckSource).toHaveBeenCalledTimes(3));
    await act(async () => pending.resolve(sourceResult("changed")));
    expect(screen.queryByRole("dialog", { name: "更新知识快照" })).toBeNull();
    expect(api.capabilityDocumentUpdateFromSource).not.toHaveBeenCalled();
  });

  it("更新期间切到另一文档仍会检查新来源，旧完成不能回写详情", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    const pending = deferred<KnowledgeDocument>();
    api.capabilityDocumentUpdateFromSource.mockReturnValueOnce(pending.promise);
    const panel = await openSourceDiagnostics();
    fireEvent.click(await within(panel).findByRole("button", { name: "查看变化" }));
    const dialog = await screen.findByRole("dialog", { name: "更新知识快照" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确认更新" }));
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("current", "d2"));
    fireEvent.click(within(document.querySelector(".kb-docs") as HTMLElement).getByText(failedDoc.title));
    await waitFor(() => expect(api.capabilityDocumentCheckSource).toHaveBeenLastCalledWith("d2", undefined));
    expect(screen.queryByRole("dialog", { name: "更新知识快照" })).toBeNull();
    await act(async () => pending.resolve({ ...indexedDoc, contentHash: "h2" }));
    expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(2);
    expect(document.querySelector(".kb-detail .cap-col-head")?.textContent).toContain(failedDoc.title);
    fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
    await screen.findByText("来源一致");
  });

  it("单文档重索引发现来源变化时进入来源诊断并保留确认步骤", async () => {
    api.capabilityDocumentReindex.mockRejectedValue(new Error("[source_changed] 请确认更新"));
    await openSourceDiagnostics();
    fireEvent.click(screen.getByRole("tab", { name: "内容预览" }));
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    fireEvent.click(within(document.querySelector(".kb-detail-slot") as HTMLElement).getByRole("button", { name: "重建索引" }));
    const panel = await screen.findByRole("tabpanel", { name: "索引诊断" });
    await within(panel).findByRole("button", { name: "查看变化" });
    expect(api.capabilityDocumentUpdateFromSource).not.toHaveBeenCalled();
  });

  it.each(["reindex", "rebuild"] as const)("%s 使来源失效后回读实际失败状态、空分块与统计", async (operation) => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("missing"));
    api.capabilityDocumentChunks.mockResolvedValue({
      chunks: [{ ordinal: 1, startOffset: 0, content: "旧索引块" }], total: 1, offset: 0, limit: 50, hasMore: false,
    });
    await openSourceDiagnostics();
    await screen.findByText("旧索引块");
    const actual = { ...indexedDoc, status: "failed" as const, error: "[source_missing] 原始文件不存在", chunkCount: 0, indexedAt: null };
    api.capabilityDocumentGet.mockResolvedValue({ ...actual, content: "正文", truncated: false, links: [] });
    api.capabilityDocumentList.mockResolvedValue(pageOf([actual, failedDoc]));
    api.capabilityKbList.mockResolvedValue([{ ...base, indexedCount: 0, failedCount: 2 }]);
    api.capabilityDocumentChunks.mockResolvedValue({ chunks: [], total: 0, offset: 0, limit: 50, hasMore: false });
    if (operation === "reindex") api.capabilityDocumentReindex.mockRejectedValue(new Error("[source_missing] 原始文件不存在"));
    else api.capabilityKbRebuild.mockResolvedValue({ indexed: 0, failed: 2, skipped: 0 });
    const slot = document.querySelector(operation === "reindex" ? ".kb-detail-slot" : ".kb-docs-slot") as HTMLElement;
    const trigger = within(slot).getByRole("button", { name: "重建索引" }) as HTMLButtonElement;
    await waitFor(() => expect(trigger.disabled).toBe(false));
    fireEvent.click(trigger);
    await waitFor(() => expect(document.querySelector(".kb-detail-meta")?.textContent).toContain("失败"));
    await screen.findByText("该文档没有可展示的分块（可能尚未索引）。");
    expect(screen.queryByText("旧索引块")).toBeNull();
    expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(2);
    expect(api.capabilityDocumentChunks).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(api.capabilityDocumentList).toHaveBeenCalledTimes(2));
    expect(api.capabilityKnowledgeStats).toHaveBeenCalledTimes(2);
    expect(within(document.querySelector(".kb-nav-slot") as HTMLElement).getAllByText("2 文档 · 0 已索引 · 2 失败").length).toBeGreaterThan(0);
  });

  it("来源更新成功而详情回读失败时显示原有错误与重试，不把更新误报失败", async () => {
    api.capabilityDocumentCheckSource.mockResolvedValue(sourceResult("changed"));
    await openSourceDiagnostics();
    fireEvent.click(screen.getByRole("button", { name: "查看变化" }));
    const dialog = await screen.findByRole("dialog", { name: "更新知识快照" });
    api.capabilityDocumentUpdateFromSource.mockResolvedValue({ ...indexedDoc, contentHash: "h2" });
    api.capabilityDocumentGet.mockRejectedValueOnce(new Error("详情刷新失败"));
    fireEvent.click(within(dialog).getByRole("button", { name: "确认更新" }));
    const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
    await within(detail).findByText("文档详情加载失败");
    expect(screen.queryByRole("dialog", { name: "更新知识快照" })).toBeNull();
    expect(useUiStore.getState().toasts.some((toast) => toast.message.includes("知识快照已更新"))).toBe(true);
    expect(document.querySelector(".kb-detail-meta")).toBeNull();
    api.capabilityDocumentGet.mockResolvedValue({ ...indexedDoc, contentHash: "h2", content: "已更新正文", truncated: false, links: [] });
    fireEvent.click(within(detail).getByRole("button", { name: "重试" }));
    await screen.findByText("已更新正文");
    expect(api.capabilityDocumentUpdateFromSource).toHaveBeenCalledTimes(1);
  });

  it("重建回读请求晚到时不能用旧文档状态覆盖用户新选文档", async () => {
    await openSourceDiagnostics();
    const pending = deferred<unknown>();
    api.capabilityDocumentGet.mockReturnValueOnce(pending.promise);
    fireEvent.click(within(document.querySelector(".kb-docs-slot") as HTMLElement).getByRole("button", { name: "重建索引" }));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(2));
    fireEvent.click(within(document.querySelector(".kb-docs-slot") as HTMLElement).getByText(failedDoc.title));
    await waitFor(() => expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(3));
    await act(async () => pending.resolve({ ...indexedDoc, status: "failed", error: "旧回读错误", content: "旧回读正文", truncated: false, links: [] }));
    expect(document.querySelector(".kb-detail .cap-col-head")?.textContent).toContain(failedDoc.title);
    expect(screen.queryByText("旧回读错误")).toBeNull();
    expect(screen.queryByText("旧回读正文")).toBeNull();
  });
});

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
      scope: "all",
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
      scope: "all",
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
    await screen.findByText("知识库列表加载失败");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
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
    await waitFor(() => expect((within(detail).getByRole("button", { name: "重建索引" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(detail).getByRole("button", { name: "重建索引" }));

    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "索引已重建")).toBe(true),
    );
    const section = document.querySelector(".knowledge-section") as HTMLElement;
    expect(Array.from(section.children).map((node) => node.className)).toEqual([
      "kb-workspace-toolbar",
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

  it("切换到未归属时立即清空旧列表，不等新响应", async () => {
    await renderList();
    const slow = deferred<KnowledgeBase[]>();
    api.capabilityKbList.mockImplementationOnce(() => slow.promise);
    fireEvent.click(screen.getByRole("button", { name: "未归属" }));

    await waitFor(() => expect(screen.queryByText("资料库")).toBeNull());
    expect(screen.queryByText("设定.md")).toBeNull();
    expect(document.querySelector(".kb-doc-empty")).toBeNull();
    slow.resolve([{ ...base, id: "u1", name: "未归属资料库", kind: "project", ownership: "unowned" }]);
    await screen.findAllByText("未归属资料库");
  });

  it("作用域请求失败时不回填旧作用域数据", async () => {
    await renderList();
    api.capabilityKbList.mockRejectedValueOnce(new Error("作用域查询失败"));
    fireEvent.click(screen.getByRole("button", { name: "全局" }));

    await screen.findByText("知识库列表加载失败");
    expect(screen.queryByText("资料库")).toBeNull();
    expect(screen.queryByText("设定.md")).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(1);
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
    expect(await screen.findByText("文档 2")).toBeTruthy();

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

describe("第三轮 deferred 作用域竞争（IPC 参数与视图身份同源）", () => {
  const projectBase = { ...base, id: "project-shared", name: "项目作用域库", kind: "project" as const, ownership: "project" as const, projectId: "p1", docCount: 37 };
  const globalBase = { ...base, id: "global-shared", name: "全局作用域库", docCount: 4 };
  const unowned = { ...base, id: "lost", name: "待恢复知识库", ownership: "unowned" as const };
  const projectDoc = { ...indexedDoc, id: "project-doc", kbId: projectBase.id, title: "项目作用域文档" };
  const globalDoc = { ...indexedDoc, id: "global-doc", kbId: globalBase.id, title: "全局作用域文档" };
  const to = (name: string) => fireEvent.click(screen.getByRole("button", { name: new RegExp("^" + name + "$") }));
  const listScopes = () => api.capabilityKbList.mock.calls.map((args) => args.slice(2,4));

  function context(projectId: string | null = "p1"): ProjectContextValue {
    return { projectId, selectedProject: null, projects: [], projectsLoading: false, projectsError: null,
      selectProject: async () => true, refreshProjects: async () => [] };
  }
  function renderProject() {
    return render(<ProjectContextProvider value={context()}><KnowledgeSection /></ProjectContextProvider>);
  }

  beforeEach(() => {
    api.capabilityKbList.mockImplementation(async (_page, _size, scope) =>
      scope === "project" ? [projectBase] : scope === "unowned" ? [unowned] : [globalBase]);
    api.capabilityDocumentList.mockImplementation(async (id) => pageOf(
      id === projectBase.id ? [projectDoc] : id === globalBase.id ? [globalDoc] : [],
    ));
    api.capabilityDocumentGet.mockImplementation(async (id) => ({
      ...(id === projectDoc.id ? projectDoc : globalDoc),
      content: id === projectDoc.id ? "项目私有正文" : "全局当前正文", truncated: false, links: [],
    }));
  });

  it("A. 项目库重建完成只刷新全局，不覆盖已经打开的全局列表", async () => {
    const rebuild = deferred<{ indexed: number; failed: number; skipped: number }>();
    api.capabilityKbRebuild.mockReturnValue(rebuild.promise);
    renderProject();
    await screen.findByText(projectDoc.title);
    to("重建索引");
    expect(api.capabilityKbRebuild).toHaveBeenCalledWith(projectBase.id);
    to("全局");
    await screen.findByText(globalDoc.title);
    await act(async () => rebuild.resolve({ indexed: 2, failed: 0, skipped: 0 }));
    await waitFor(() => expect(listScopes()).toEqual([["project", "p1"], ["global", undefined], ["global", undefined]]));
    expect(screen.queryByText(projectDoc.title)).toBeNull();
    expect(screen.getByText(globalDoc.title)).toBeTruthy();
  });

  it("B. 旧项目重索引不写入当前全局文档和统计", async () => {
    const reindex = deferred<typeof projectDoc>();
    api.capabilityDocumentReindex.mockReturnValue(reindex.promise);
    renderProject();
    fireEvent.click(await screen.findByText(projectDoc.title));
    await screen.findByText("项目私有正文");
    const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
    fireEvent.click(within(detail).getByRole("button", { name: "重建索引" }));
    expect(api.capabilityDocumentReindex).toHaveBeenCalledWith(projectDoc.id);
    to("全局");
    fireEvent.click(await screen.findByText(globalDoc.title));
    await screen.findByText("全局当前正文");
    await act(async () => reindex.resolve(projectDoc));
    await waitFor(() => expect(listScopes().at(-1)).toEqual(["global", undefined]));
    expect(api.capabilityDocumentGet.mock.calls).toEqual([[projectDoc.id, "p1"], [globalDoc.id, undefined]]);
    expect(screen.queryByText("项目私有正文")).toBeNull();
    expect(screen.getByText("全局当前正文")).toBeTruthy();
    expect(within(document.querySelector(".kb-nav-stats") as HTMLElement).queryByText(/37/)).toBeNull();
  });

  it("C. 收藏返回时不抢占全局首读，完成后刷新参数只读全局", async () => {
    const favorite = deferred<void>();
    const pendingGlobal = deferred<typeof globalBase[]>();
    api.capabilityKbSetFavorite.mockReturnValue(favorite.promise);
    renderProject();
    await screen.findByText(projectDoc.title);
    to("收藏知识库");
    expect(api.capabilityKbSetFavorite).toHaveBeenCalledWith(projectBase.id, true);
    api.capabilityKbList.mockReturnValueOnce(pendingGlobal.promise);
    to("全局");
    await waitFor(() => expect(listScopes().at(-1)).toEqual(["global", undefined]));
    await act(async () => favorite.resolve());
    expect(listScopes()).toEqual([["project", "p1"], ["global", undefined]]);
    await act(async () => pendingGlobal.resolve([globalBase]));
    await screen.findByText(globalDoc.title);
    expect(listScopes()).toEqual([["project", "p1"], ["global", undefined], ["global", undefined]]);
    expect(screen.queryByText(projectDoc.title)).toBeNull();
  });

  it("D. 恢复归入操作使用原项目，延迟完成只刷新最新全局", async () => {
    const recovered = deferred<typeof projectBase>();
    api.capabilityKbUpdate.mockReturnValue(recovered.promise);
    renderProject();
    await screen.findByText(projectDoc.title);
    to("未归属");
    await screen.findByRole("button", { name: "归入当前项目" });
    to("归入当前项目");
    expect(api.capabilityKbUpdate).toHaveBeenCalledWith("lost", expect.objectContaining({ projectId: "p1", kind: "project" }));
    to("全局");
    await screen.findByText(globalDoc.title);
    await act(async () => recovered.resolve(projectBase));
    await waitFor(() => expect(listScopes()).toEqual([["project", "p1"], ["unowned", undefined], ["global", undefined], ["global", undefined]]));
    expect(screen.queryByText(unowned.name)).toBeNull();
    expect(screen.queryByText(projectDoc.title)).toBeNull();
    expect(screen.getByText(globalDoc.title)).toBeTruthy();
  });

  it("E. 过期同 scopeKey 不复活：项目→全局→未归属→项目，乱序返回", async () => {
    const first = deferred<typeof projectBase[]>();
    const middle = deferred<typeof globalBase[]>();
    const third = deferred<typeof unowned[]>();
    const last = deferred<typeof projectBase[]>();
    api.capabilityKbList.mockReturnValueOnce(first.promise).mockReturnValueOnce(middle.promise)
      .mockReturnValueOnce(third.promise).mockReturnValueOnce(last.promise);
    renderProject();
    to("全局");
    to("未归属");
    to("当前项目");
    expect(listScopes()).toEqual([["project","p1"],["global",undefined],["unowned",undefined],["project","p1"]]);
    await act(async () => last.resolve([{ ...projectBase, name: "最后一次项目列表" }]));
    await screen.findAllByText("最后一次项目列表");
    await act(async () => {
      third.resolve([unowned]);
      first.resolve([{ ...projectBase, name: "第一次项目旧列表" }]);
      middle.resolve([globalBase]);
    });
    expect(screen.queryByText("第一次项目旧列表")).toBeNull();
    expect(screen.queryByText(unowned.name)).toBeNull();
    expect(screen.queryByText(globalBase.name)).toBeNull();
    expect(screen.getAllByText("最后一次项目列表").length).toBeGreaterThan(0);
  });

  it("仍可见的同库用新视图参数刷新，等待其首读且不抢占", async () => {
    const rebuild = deferred<{ indexed: number; failed: number; skipped: number }>();
    const allDocs = deferred<ReturnType<typeof pageOf>>();
    api.capabilityKbRebuild.mockReturnValue(rebuild.promise);
    api.capabilityKbList.mockResolvedValue([projectBase]);
    api.capabilityDocumentList.mockResolvedValue(pageOf([projectDoc]));
    renderProject();
    await screen.findByText(projectDoc.title);
    to("重建索引");
    api.capabilityDocumentList.mockReturnValueOnce(allDocs.promise);
    to("全部");
    await waitFor(() => expect(api.capabilityDocumentList.mock.calls).toHaveLength(2));
    await act(async () => rebuild.resolve({ indexed: 4, failed: 0, skipped: 0 }));
    expect(api.capabilityDocumentList.mock.calls).toHaveLength(2);
    await act(async () => allDocs.resolve(pageOf([projectDoc])));
    await waitFor(() => expect(api.capabilityDocumentList.mock.calls).toHaveLength(3));
    expect(api.capabilityDocumentList.mock.calls.map(([id, params]) => [id, params.projectId]))
      .toEqual([[projectBase.id, "p1"], [projectBase.id, undefined], [projectBase.id, undefined]]);
  });

  it("项目创建晚到，不选择全局清单以外的库，也不关闭新作用域弹窗", async () => {
    const created = deferred<typeof projectBase>();
    api.capabilityKbCreate.mockReturnValue(created.promise);
    renderProject();
    await screen.findByText(projectDoc.title);
    to("新建知识库");
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "异步创建库" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    expect(api.capabilityKbCreate).toHaveBeenCalled();
    to("全局");
    await screen.findByText(globalDoc.title);
    to("新建知识库");
    await screen.findByRole("dialog");
    await act(async () => created.resolve({ ...projectBase, id: "invisible-created" }));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText(globalDoc.title)).toBeTruthy();
    expect(api.capabilityDocumentList.mock.calls.some(([id]) => id === "invisible-created")).toBe(false);
  });

  it("项目 p1→p2 切换同 scope 时，原子更新 projectId 与请求身份", async () => {
    const first = deferred<typeof projectBase[]>();
    api.capabilityKbList.mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce([{ ...projectBase, id: "p2-base", name: "项目 B 最新库", projectId: "p2" }]);
    const view = renderProject();
    view.rerender(<ProjectContextProvider value={context("p2")}><KnowledgeSection /></ProjectContextProvider>);
    await screen.findAllByText("项目 B 最新库");
    await act(async () => first.resolve([projectBase]));
    expect(listScopes()).toEqual([["project", "p1"], ["project", "p2"]]);
    expect(screen.queryByText(projectBase.name)).toBeNull();
  });

  describe("第四轮：当前项目与知识库查询独立", () => {
    it.each([["全局", "global"], ["全部", "all"]] as const)(
      "%s：切换当前项目保留知识库、正文和检索，不重新加载", async (label, scope) => {
        const search = deferred<KnowledgeSearchPage>();
        api.capabilityKnowledgeSearch.mockReturnValueOnce(search.promise);
        const view = renderProject();
        await screen.findByText(projectDoc.title);
        to(label);
        fireEvent.click(await screen.findByText(globalDoc.title));
        await screen.findByText("全局当前正文");
        fireEvent.change(screen.getByLabelText("搜索标题或正文"), { target: { value: "已输入检索词" } });
        to("搜索");
        await act(async () => search.resolve({
          query: "已输入检索词", total: 1, limit: 50, offset: 0, hasMore: false,
          hits: [{ docId: globalDoc.id, kbId: globalBase.id, kbName: globalBase.name, title: "保留的检索结果",
            sourceKind: "file", sourcePath: globalDoc.sourcePath, snippet: "命中正文", chunkOffset: 0,
            rank: 1, status: "indexed", updatedAt: globalDoc.updatedAt }],
        }));
        await screen.findByText("保留的检索结果");
        const docsCalls = api.capabilityDocumentList.mock.calls.length;
        const detailCalls = api.capabilityDocumentGet.mock.calls.length;

        view.rerender(<ProjectContextProvider value={context("p2")}><KnowledgeSection /></ProjectContextProvider>);
        expect(navSelectButton(globalBase.name).getAttribute("aria-pressed")).toBe("true");
        expect(screen.getByText("全局当前正文")).toBeTruthy();
        expect(screen.getByText("保留的检索结果")).toBeTruthy();
        expect(screen.getByDisplayValue("已输入检索词")).toBeTruthy();
        expect(listScopes()).toEqual([["project", "p1"], [scope, undefined]]);
        expect(api.capabilityDocumentList).toHaveBeenCalledTimes(docsCalls);
        expect(api.capabilityDocumentGet).toHaveBeenCalledTimes(detailCalls);
        expect(api.capabilityKnowledgeSearch).toHaveBeenCalledTimes(1);
      },
    );

    it("默认全部首次读在途：当前项目到达也不切换查询或丢弃结果", async () => {
      const pendingAll = deferred<typeof globalBase[]>();
      api.capabilityKbList.mockReturnValueOnce(pendingAll.promise);
      const view = render(<ProjectContextProvider value={context(null)}><KnowledgeSection /></ProjectContextProvider>);
      await waitFor(() => expect(listScopes()).toEqual([["all", undefined]]));
      view.rerender(<ProjectContextProvider value={context("p2")}><KnowledgeSection /></ProjectContextProvider>);
      await act(async () => pendingAll.resolve([globalBase]));
      await screen.findByText(globalDoc.title);
      expect(navSelectButton(globalBase.name).getAttribute("aria-pressed")).toBe("true");
      expect(listScopes()).toEqual([["all", undefined]]);
    });

    it("未归属：保留选中库，归入目标在操作发起时取当前项目 B", async () => {
      const list = deferred<typeof unowned[]>();
      const recovered = deferred<typeof projectBase>();
      api.capabilityKbUpdate.mockReturnValueOnce(recovered.promise);
      const view = renderProject();
      await screen.findByText(projectDoc.title);
      api.capabilityKbList.mockReturnValueOnce(list.promise);
      to("未归属");
      await act(async () => list.resolve([unowned]));
      await screen.findByRole("button", { name: "归入当前项目" });
      view.rerender(<ProjectContextProvider value={context("p2")}><KnowledgeSection /></ProjectContextProvider>);
      expect(listScopes()).toEqual([["project", "p1"], ["unowned", undefined]]);
      expect(navSelectButton(unowned.name).getAttribute("aria-pressed")).toBe("true");
      to("归入当前项目");
      expect(api.capabilityKbUpdate).toHaveBeenCalledWith(unowned.id, expect.objectContaining({ projectId: "p2", kind: "project" }));
      api.capabilityKbList.mockResolvedValueOnce([]);
      await act(async () => recovered.resolve({ ...projectBase, projectId: "p2" }));
      await waitFor(() => expect(screen.queryByText(unowned.name)).toBeNull());
    });

    it("删除项目库晚到：保持全局库和已打开的正文", async () => {
      const deleted = deferred<{ deletedDocs: number; deletedCopies: number }>();
      api.capabilityKbDelete.mockReturnValueOnce(deleted.promise);
      renderProject();
      await screen.findByText(projectDoc.title);
      to("删除");
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "删除" }));
      expect(api.capabilityKbDelete).toHaveBeenCalledWith(projectBase.id);

      to("全局");
      fireEvent.click(await screen.findByText(globalDoc.title));
      await screen.findByText("全局当前正文");
      await act(async () => deleted.resolve({ deletedDocs: 1, deletedCopies: 0 }));
      expect(useUiStore.getState().toasts.some(({ message }) => message.includes("已删除 1 篇文档"))).toBe(true);
      expect(navSelectButton(globalBase.name).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText("全局当前正文")).toBeTruthy();
      expect(screen.queryByText(projectDoc.title)).toBeNull();
    });

    it("删除项目文档晚到：不关闭全局详情或重读旧库", async () => {
      const deleted = deferred<{ deletedCopy: boolean }>();
      api.capabilityDocumentDelete.mockReturnValueOnce(deleted.promise);
      renderProject();
      fireEvent.click(await screen.findByText(projectDoc.title));
      await screen.findByText("项目私有正文");
      fireEvent.click(screen.getByRole("tab", { name: "索引诊断" }));
      const detail = document.querySelector(".kb-detail-slot") as HTMLElement;
      fireEvent.click(within(detail).getByRole("button", { name: "删除" }));
      fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "删除" }));
      expect(api.capabilityDocumentDelete).toHaveBeenCalledWith(projectDoc.id);

      to("全局");
      fireEvent.click(await screen.findByText(globalDoc.title));
      await screen.findByText("全局当前正文");
      const docCalls = api.capabilityDocumentList.mock.calls.slice();
      await act(async () => deleted.resolve({ deletedCopy: false }));
      expect(useUiStore.getState().toasts.some(({ message }) => message.includes("文档索引已删除"))).toBe(true);
      expect(navSelectButton(globalBase.name).getAttribute("aria-pressed")).toBe("true");
      expect(screen.getByText("全局当前正文")).toBeTruthy();
      expect(api.capabilityDocumentList.mock.calls).toEqual(docCalls);
    });

    it("全局中新建项目库使用最新项目提示，不覆盖对话框已选项目", async () => {
      const created = deferred<typeof projectBase>();
      api.capabilityKbCreate.mockReturnValueOnce(created.promise);
      const view = renderProject();
      await screen.findByText(projectDoc.title);
      to("全局");
      await screen.findByText(globalDoc.title);
      await waitFor(() => expect(api.workspaceProjectList).toHaveBeenCalled());
      view.rerender(<ProjectContextProvider value={context("p2")}><KnowledgeSection /></ProjectContextProvider>);
      to("新建知识库");
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("名称"), { target: { value: "项目归属候选" } });
      fireEvent.click(within(dialog).getByRole("combobox", { name: "知识库类型" }));
      fireEvent.click(await screen.findByRole("option", { name: /^项目$/ }));
      const project = within(dialog).getByRole("combobox", { name: "项目" });
      expect(project.textContent).toContain("项目 B");

      view.rerender(<ProjectContextProvider value={context("p1")}><KnowledgeSection /></ProjectContextProvider>);
      expect(project.textContent).toContain("项目 B");
      fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
      expect(api.capabilityKbCreate).toHaveBeenCalledWith(expect.objectContaining({ projectId: "p2", kind: "project" }));
      await act(async () => created.resolve({ ...projectBase, projectId: "p2" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    });

    it("导入目标仍在新作用域：等待首读，再刷新实际可见的库", async () => {
      const imported = deferred<KnowledgeImportReport>();
      const pendingAll = deferred<typeof projectBase[]>();
      api.capabilityDocumentImportFile.mockReturnValueOnce(imported.promise);
      renderProject();
      await screen.findByText(projectDoc.title);
      to("导入文件");
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), { target: { value: "D:\\docs\\visible-r4.md" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));
      expect(api.capabilityDocumentImportFile.mock.calls[0][0]).toBe(projectBase.id);

      api.capabilityKbList.mockReturnValueOnce(pendingAll.promise).mockResolvedValueOnce([projectBase]);
      to("全部");
      await waitFor(() => expect(listScopes()).toEqual([["project", "p1"], ["all", undefined]]));
      await act(async () => imported.resolve({ imported: 1, skipped: 0, duplicates: 0, failed: 0, items: [], documents: [projectDoc] }));
      expect(api.capabilityKbList).toHaveBeenCalledTimes(2);
      const afterImport = { ...projectDoc, id: "visible-import", title: "可见的新导入" };
      api.capabilityDocumentList.mockResolvedValue(pageOf([afterImport]));
      await act(async () => pendingAll.resolve([projectBase]));
      await screen.findByText(afterImport.title);
      await waitFor(() => expect(listScopes()).toEqual([["project", "p1"], ["all", undefined], ["all", undefined]]));
      expect(api.capabilityDocumentList).toHaveBeenLastCalledWith(projectBase.id, expect.objectContaining({ projectId: undefined }));
    });

    it("导入项目库晚到：反馈完成，不刷新无关全局清单或正文", async () => {
      const imported = deferred<KnowledgeImportReport>();
      api.capabilityDocumentImportFile.mockReturnValueOnce(imported.promise);
      renderProject();
      await screen.findByText(projectDoc.title);
      to("导入文件");
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("文件/文件夹路径"), { target: { value: "D:\\docs\\round4.md" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "导入" }));
      expect(api.capabilityDocumentImportFile.mock.calls).toHaveLength(1);
      expect(api.capabilityDocumentImportFile.mock.calls[0][0]).toBe(projectBase.id);

      to("全局");
      fireEvent.click(await screen.findByText(globalDoc.title));
      await screen.findByText("全局当前正文");
      const docCalls = api.capabilityDocumentList.mock.calls.slice();
      const detailCalls = api.capabilityDocumentGet.mock.calls.slice();
      await act(async () => imported.resolve({
        imported: 1, skipped: 0, duplicates: 0, failed: 0, items: [],
        documents: [{ ...projectDoc, id: "imported-r4", title: "仅项目可见的新导入" }],
      }));
      expect(useUiStore.getState().toasts.some(({ message }) => message.includes("导入完成：成功 1"))).toBe(true);
      expect(listScopes()).toEqual([["project", "p1"], ["global", undefined]]);
      expect(api.capabilityDocumentList.mock.calls).toEqual(docCalls);
      expect(api.capabilityDocumentGet.mock.calls).toEqual(detailCalls);
      expect(screen.queryByText("仅项目可见的新导入")).toBeNull();
      expect(screen.getByText("全局当前正文")).toBeTruthy();
    });
  });
});
