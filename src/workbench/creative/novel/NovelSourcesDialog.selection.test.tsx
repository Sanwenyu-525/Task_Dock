/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelImportMode, NovelImportPlan, NovelImportResult, NovelSourceFile, NovelSourceRoot } from "../../../lib/contracts/models/novel-sources";
import { NovelSourcesDialog } from "./NovelSourcesDialog";
import { useNovelSources } from "./useNovelSources";
import { useNovelSourceFileSelection } from "./useNovelSourceFileSelection";

const api = vi.hoisted(() => ({
  novelSourceRootList: vi.fn(), novelImportConflictList: vi.fn(), novelSourceFileList: vi.fn(), novelSourceRootSave: vi.fn(), novelSourceRootDelete: vi.fn(),
  novelSourceScanList: vi.fn(), novelImportPreview: vi.fn(), novelImportApply: vi.fn(), novelSourceFilePreview: vi.fn(),
  novelSourceFileSetKind: vi.fn(), novelSourceSectionSetKind: vi.fn(), novelSourceDefaultSectionKeys: vi.fn(),
}));
vi.mock("../../../lib/novelSources", () => api);
const pickDirectory = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: pickDirectory }));

const root: NovelSourceRoot = {
  id: "r1", projectId: "p1", folderPath: "D:\\隔离样本", sourceKind: "project_folder", role: "source", enabled: true,
  recursive: true, maxDepth: 8, includeHidden: false, includeExtensions: ["txt", "md"], excludePatterns: [],
  status: "ready", lastScanAt: null, lastScanId: null, fileCount: 3, readyCount: 3, createdAt: "", updatedAt: "",
};
function file(id: string, patch: Partial<NovelSourceFile> = {}): NovelSourceFile {
  return { id, projectId: "p1", rootId: "r1", relativePath: `${id}.txt`, fileName: `${id}.txt`, ext: "txt",
    sizeBytes: 20, modifiedMs: 0, contentHash: `sha-${id}`, parseStatus: "parsed", sectionCount: 2,
    importedChapterCount: 0, lastScanId: null, lastSeenAt: "", errorCode: null,
    materialKind: "unknown", materialSource: "unknown", candidateKind: "unknown",
    candidateReason: "内容特征不足，无法判断资料类型", manualKind: null, ...patch };
}
function chapterFile(id: string, patch: Partial<NovelSourceFile> = {}): NovelSourceFile {
  return file(id, { materialKind: "chapter", materialSource: "auto", candidateKind: "chapter",
    candidateReason: "识别到 2 个章节标题，叙事段落与对话特征较明显", ...patch });
}
const a = file("资料A");
const b = file("资料B");
const c = file("资料C", { parseStatus: "pending" });
let rows: NovelSourceFile[];
const notice = vi.fn();
const clearSections = vi.fn();
const onError = vi.fn();
const plan: NovelImportPlan = {
  planId: "plan", planHash: "hash", projectId: "p1", mode: "new_chapters", targetVolumeId: null,
  createdAt: "", expiresAt: "", files: [], items: [],
  summary: { total: 2, create: 2, update: 0, link: 0, skip: 0, conflict: 0 },
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => {
  vi.clearAllMocks(); rows = [a, b, c];
  api.novelSourceRootList.mockResolvedValue({ items: [root], total: 1 });
  api.novelImportConflictList.mockResolvedValue({ items: [], total: 0 });
  api.novelSourceScanList.mockResolvedValue({ items: [], total: 0 });
  api.novelImportPreview.mockResolvedValue(plan);
  api.novelSourceFileList.mockImplementation(async ({ rootId, projectId, query, status, kind, offset = 0, limit = 200 }) => {
    const matched = rows.filter(row => row.projectId === projectId && row.rootId === rootId &&
      (!query || row.relativePath.includes(query)) && (!status || row.parseStatus === status) &&
      (!kind || row.materialKind === kind));
    return { items: matched.slice(offset, offset + limit), total: matched.length, truncated: offset + limit < matched.length };
  });
});
afterEach(cleanup);

it("冲突列表刷新后，先发出的旧响应不能恢复已清理的冲突数量", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  const pending = deferred<{ items: []; total: number }>();
  api.novelImportConflictList
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ items: [], total: 2 });
  let previous!: Promise<void>;
  act(() => { previous = hook.result.current.reloadConflicts(); });
  await act(async () => hook.result.current.reloadConflicts());
  expect(hook.result.current.conflictTotal).toBe(2);
  await act(async () => {
    pending.resolve({ items: [], total: 5 });
    await previous;
  });
  expect(hook.result.current.conflictTotal).toBe(2);
});

it("保存目录期间关闭窗口不会锁死再次登记，也不会回写已关闭窗口", async () => {
  const saving = deferred<NovelSourceRoot>();
  api.novelSourceRootSave.mockReset().mockReturnValueOnce(saving.promise).mockResolvedValueOnce(root);
  pickDirectory.mockReset().mockResolvedValue(root.folderPath);
  const hook = renderHook(({ open }) => useNovelSources({ open, projectId: "p1", archived: false, onNotice: notice }), {
    initialProps: { open: true },
  });
  let request!: Promise<void>;
  act(() => {
    request = hook.result.current.addRoot();
    void hook.result.current.addRoot();
  });
  await waitFor(() => expect(api.novelSourceRootSave).toHaveBeenCalledTimes(1));
  expect(pickDirectory).toHaveBeenCalledTimes(1);
  expect(hook.result.current.addBusy).toBe(true);
  hook.rerender({ open: false });
  await act(async () => { saving.resolve(root); await request; });
  hook.rerender({ open: true });
  expect(hook.result.current.addBusy).toBe(false);
  expect(notice).not.toHaveBeenCalled();
  await act(async () => { await hook.result.current.addRoot(); });
  expect(api.novelSourceRootSave).toHaveBeenCalledTimes(2);
  expect(notice).toHaveBeenCalledTimes(1);
});

async function search(value: string) {
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索来源文件" }), { target: { value } });
  await waitFor(() => expect(api.novelSourceFileList).toHaveBeenCalledWith(expect.objectContaining({ query: value || null })));
  await waitFor(() => expect(screen.queryByText("正在读取文件…")).toBeNull());
}

it("从资料窗口跨搜索勾选A和B，区分已选总数，当前取消只移除B，预览包含全部已选", async () => {
  render(<NovelSourcesDialog open projectId="p1" volumes={[]} archived={false} onClose={vi.fn()} onNotice={notice} />);
  await screen.findByRole("checkbox", { name: "选择 资料A.txt" });
  await search("资料A");
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 资料A.txt" }));
  await search("资料B");
  expect(screen.getByRole("button", { name: "预览导入（1）" })).toBeTruthy();
  expect(screen.getByText("已选 1 项 · 当前列表 0 项")).toBeTruthy();
  expect(screen.getByText("无正文候选")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 资料B.txt" }));
  expect(screen.getByText("已选 2 项 · 当前列表 1 项")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 资料B.txt" }));
  expect(screen.getByRole("button", { name: "预览导入（1）" })).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox", { name: "选择 资料B.txt" }));
  fireEvent.click(screen.getByRole("button", { name: "预览导入（2）" }));
  await screen.findByRole("dialog", { name: "导入预览" });
  expect(api.novelImportPreview).toHaveBeenCalledExactlyOnceWith("p1", {
    mode: "new_chapters", targetVolumeId: null, selections: [{ fileId: a.id, sectionKeys: null }, { fileId: b.id, sectionKeys: null }],
  });
});

it("状态筛选不丢选择；预览前移除离屏且已不可用的文件，保留其余选择并让用户复核", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => hook.result.current.toggleFile(a));
  act(() => hook.result.current.setStatusFilter("pending"));
  await waitFor(() => expect(hook.result.current.files.map(row => row.id)).toEqual([c.id]));
  expect(hook.result.current.selectedFiles.map(row => row.id)).toEqual([a.id]);
  act(() => hook.result.current.toggleFile(c));
  rows = [{ ...a, parseStatus: "missing" }, b, c];
  await act(async () => hook.result.current.buildPlan());
  expect(api.novelImportPreview).not.toHaveBeenCalled();
  expect(hook.result.current.selectedFiles.map(row => row.id)).toEqual([c.id]);
  expect(hook.result.current.error).toContain("已从选择中移除");
  await act(async () => hook.result.current.buildPlan());
  expect(api.novelImportPreview).toHaveBeenCalledWith("p1", expect.objectContaining({ selections: [{ fileId: c.id, sectionKeys: null }] }));
});

it("取消当前列表只清该文件分节，其他搜索已选的分节选择继续用于预览", async () => {
  rows = [chapterFile("资料A"), chapterFile("资料B"), file("资料C", { parseStatus: "pending" })];
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  await waitFor(() => expect([...hook.result.current.selectedFileIds].sort()).toEqual([a.id, b.id].sort()));
  act(() => {
    hook.result.current.sectionSelection.toggle(a.id, "section2", ["section1", "section2"]);
    hook.result.current.sectionSelection.toggle(b.id, "section2", ["section1", "section2"]);
    hook.result.current.setFileQuery("资料B");
  });
  await waitFor(() => expect(hook.result.current.files.map(row => row.id)).toEqual([b.id]));
  act(() => hook.result.current.toggleAllFiles());
  expect(hook.result.current.selectedFiles.map(row => row.id)).toEqual([a.id]);
  expect(hook.result.current.sectionSelection.keysFor(a.id)).toEqual(["section1"]);
  expect(hook.result.current.sectionSelection.keysFor(b.id)).toBeUndefined();
  await act(async () => hook.result.current.buildPlan());
  expect(api.novelImportPreview).toHaveBeenCalledWith("p1", expect.objectContaining({ selections: [{ fileId: a.id, sectionKeys: ["section1"] }] }));
});

it("同项目切根、切模式和跨项目立即清选择，旧预览回读不能写入新作用域", async () => {
  const pending = deferred<{ items: NovelSourceFile[]; total: number; truncated: boolean }>();
  const props = { project: "p1", root: "r1", mode: "new_chapters" as NovelImportMode };
  const hook = renderHook(({ project, root, mode }) => useNovelSourceFileSelection(project, root, mode, clearSections, onError), { initialProps: props });
  act(() => hook.result.current.toggleFile(a));
  api.novelSourceFileList.mockReturnValueOnce(pending.promise);
  let request!: Promise<NovelSourceFile[] | null>;
  act(() => { request = hook.result.current.readCurrentSelection(); });
  hook.rerender({ ...props, root: "r2" });
  expect(hook.result.current.selectedFileIds.size).toBe(0);
  hook.rerender(props);
  await act(async () => pending.resolve({ items: [a], total: 1, truncated: false }));
  expect(await request).toBeNull();
  expect(hook.result.current.selectedFileIds.size).toBe(0);
  act(() => hook.result.current.toggleFile(a));
  hook.rerender({ ...props, mode: "chapter_files" });
  expect(hook.result.current.selectedFileIds.size).toBe(0);
  hook.rerender({ ...props, project: "p2" });
  expect(hook.result.current.selectedFileIds.size).toBe(0);
});

it("跨搜索合计最多200个，超限单选和全选明确拒绝且保留原集合，批量取消不影响离屏项", () => {
  const files = Array.from({ length: 201 }, (_, index) => chapterFile(String(index)));
  const hook = renderHook(() => useNovelSourceFileSelection("p1", "r1", "chapter_files", clearSections, onError));
  act(() => hook.result.current.toggleAllFiles(files.slice(0, 199)));
  act(() => hook.result.current.toggleFile(files[199]));
  expect(hook.result.current.selectedFiles).toHaveLength(200);
  act(() => hook.result.current.toggleFile(files[200]));
  expect(hook.result.current.selectedFiles).toHaveLength(200);
  expect(onError).toHaveBeenLastCalledWith(expect.stringContaining("最多选择 200"));
  act(() => hook.result.current.toggleAllFiles([files[199], files[200]]));
  expect(hook.result.current.selectedFiles).toHaveLength(200);
  act(() => hook.result.current.toggleAllFiles([files[199]]));
  expect(hook.result.current.selectedFiles).toHaveLength(199);
  expect(hook.result.current.selectedFileIds.has(files[0].id)).toBe(true);
});

it("当前页已知不可用和完整列表中已删除的选择会清理，预览元数据按分页查到离屏已选", async () => {
  const hook = renderHook(() => useNovelSourceFileSelection("p1", "r1", "chapter_files", clearSections, onError));
  act(() => { hook.result.current.toggleFile(a); hook.result.current.toggleFile(b); });
  act(() => hook.result.current.reconcileFiles([{ ...a, parseStatus: "unreadable" }], false));
  expect(hook.result.current.selectedFiles.map(row => row.id)).toEqual([b.id]);
  api.novelSourceFileList.mockResolvedValueOnce({ items: [a], total: 2, truncated: true })
    .mockResolvedValueOnce({ items: [b], total: 2, truncated: false });
  let current!: NovelSourceFile[] | null;
  await act(async () => { current = await hook.result.current.readCurrentSelection(); });
  expect(current).toEqual([b]);
  expect(api.novelSourceFileList).toHaveBeenLastCalledWith({ projectId: "p1", rootId: "r1", limit: 500, offset: 1 });
  act(() => hook.result.current.reconcileFiles([], true));
  expect(hook.result.current.selectedFileIds.size).toBe(0);
});

it("预览双击只请求一次；换目标卷使旧响应失效，旧finally不会清除新请求忙状态", async () => {
  const old = deferred<NovelImportPlan>();
  const fresh = deferred<NovelImportPlan>();
  api.novelImportPreview.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => hook.result.current.toggleFile(a));
  let oldRequest!: Promise<void>;
  act(() => { oldRequest = hook.result.current.buildPlan(); void hook.result.current.buildPlan(); });
  await waitFor(() => expect(api.novelImportPreview).toHaveBeenCalledTimes(1));
  expect(hook.result.current.planBusy).toBe(true);
  act(() => hook.result.current.setTargetVolumeId("volume-new"));
  expect(hook.result.current.planBusy).toBe(false);
  let freshRequest!: Promise<void>;
  act(() => { freshRequest = hook.result.current.buildPlan(); });
  await waitFor(() => expect(api.novelImportPreview).toHaveBeenCalledTimes(2));
  await act(async () => { old.resolve(plan); await oldRequest; });
  expect(hook.result.current.plan).toBeNull();
  expect(hook.result.current.planBusy).toBe(true);
  await act(async () => { fresh.resolve({ ...plan, planId: "fresh", targetVolumeId: "volume-new" }); await freshRequest; });
  expect(hook.result.current.plan?.planId).toBe("fresh");
  expect(hook.result.current.planBusy).toBe(false);
  expect(api.novelImportPreview).toHaveBeenLastCalledWith("p1", expect.objectContaining({ targetVolumeId: "volume-new" }));
});

it("关闭再打开和切模式会释放旧预览忙状态，过期响应不能恢复旧计划", async () => {
  const pending = deferred<NovelImportPlan>();
  api.novelImportPreview.mockReturnValueOnce(pending.promise);
  const props = { open: true, projectId: "p1", archived: false, onNotice: notice };
  const hook = renderHook(options => useNovelSources(options), { initialProps: props });
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => hook.result.current.toggleFile(a));
  let request!: Promise<void>;
  act(() => { request = hook.result.current.buildPlan(); });
  await waitFor(() => expect(api.novelImportPreview).toHaveBeenCalledTimes(1));
  hook.rerender({ ...props, open: false });
  expect(hook.result.current.planBusy).toBe(false);
  hook.rerender(props);
  await waitFor(() => expect(hook.result.current.loadingFiles).toBe(false));
  await act(async () => hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");
  act(() => hook.result.current.setImportMode("chapter_files"));
  expect(hook.result.current.selectedFiles).toHaveLength(0);
  expect(hook.result.current.plan).toBeNull();
  expect(hook.result.current.planBusy).toBe(false);
  await act(async () => { pending.resolve({ ...plan, planId: "stale" }); await request; });
  expect(hook.result.current.plan).toBeNull();
  expect(hook.result.current.planBusy).toBe(false);
});

it("宿主关闭再打开后，旧导入回包不会清除新计划或通知新窗口", async () => {
  const pending = deferred<NovelImportResult>();
  const onImported = vi.fn();
  api.novelImportApply.mockReturnValueOnce(pending.promise);
  const props = { open: true, projectId: "p1", archived: false, onNotice: notice, onImported };
  const hook = renderHook(options => useNovelSources(options), { initialProps: props });
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => hook.result.current.toggleFile(a));
  await act(async () => hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");

  let request!: Promise<void>;
  act(() => { request = hook.result.current.applyPlan(); });
  await waitFor(() => expect(api.novelImportApply).toHaveBeenCalledExactlyOnceWith("p1", "plan"));
  expect(hook.result.current.applyBusy).toBe(true);

  hook.rerender({ ...props, open: false });
  hook.rerender(props);
  await waitFor(() => expect(hook.result.current.loadingFiles).toBe(false));
  act(() => {
    if (hook.result.current.selectedFileIds.has(a.id)) hook.result.current.toggleFile(a);
    hook.result.current.toggleFile(b);
  });
  api.novelImportPreview.mockResolvedValueOnce({ ...plan, planId: "new-plan" });
  await act(async () => hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("new-plan");
  expect([...hook.result.current.selectedFileIds]).toEqual([b.id]);

  await act(async () => {
    pending.resolve({ planId: "plan", appliedAt: "", created: 1, updated: 0, linked: 0, skipped: 0, conflicts: 0, chapters: [] });
    await request;
  });
  expect(hook.result.current.plan?.planId).toBe("new-plan");
  expect([...hook.result.current.selectedFileIds]).toEqual([b.id]);
  expect(notice).not.toHaveBeenCalled();
  expect(onImported).not.toHaveBeenCalled();
});

it("预览在途切换搜索只改变可见列表，原完整选集计划完成后忙状态正常释放", async () => {
  const pending = deferred<NovelImportPlan>();
  api.novelImportPreview.mockReturnValueOnce(pending.promise);
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => { hook.result.current.toggleFile(a); hook.result.current.toggleFile(b); });
  let request!: Promise<void>;
  act(() => { request = hook.result.current.buildPlan(); });
  await waitFor(() => expect(api.novelImportPreview).toHaveBeenCalledTimes(1));
  act(() => hook.result.current.setFileQuery("资料B"));
  await waitFor(() => expect(hook.result.current.files.map(row => row.id)).toEqual([b.id]));
  expect(hook.result.current.selectedFiles.map(row => row.id)).toEqual([a.id, b.id]);
  await act(async () => { pending.resolve(plan); await request; });
  expect(hook.result.current.plan?.planId).toBe("plan");
  expect(hook.result.current.planBusy).toBe(false);
});

it("换根使旧计划失效并解除忙状态，返回原根后可重新选择和预览", async () => {
  const pending = deferred<NovelImportPlan>();
  api.novelImportPreview.mockReturnValueOnce(pending.promise);
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  act(() => hook.result.current.toggleFile(a));
  let request!: Promise<void>;
  act(() => { request = hook.result.current.buildPlan(); });
  await waitFor(() => expect(api.novelImportPreview).toHaveBeenCalledTimes(1));
  act(() => hook.result.current.setActiveRootId("r2"));
  expect(hook.result.current.selectedFiles).toHaveLength(0);
  expect(hook.result.current.planBusy).toBe(false);
  await act(async () => { pending.resolve(plan); await request; });
  expect(hook.result.current.plan).toBeNull();
  act(() => hook.result.current.setActiveRootId("r1"));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(3));
  expect(hook.result.current.selectedFiles).toHaveLength(0);
  act(() => hook.result.current.toggleFile(b));
  await act(async () => hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");
  expect(hook.result.current.planBusy).toBe(false);
});

it("跨项目后旧目录请求晚到不能带回旧项目的来源根与选择", async () => {
  const pending = deferred<{ items: NovelSourceRoot[]; total: number }>();
  const otherRoot = { ...root, id: "p2-root", projectId: "p2" };
  const otherFile = file("p2-file", { projectId: "p2", rootId: otherRoot.id });
  rows = [otherFile];
  api.novelSourceRootList.mockImplementation((project: string) => project === "p1"
    ? pending.promise : Promise.resolve({ items: [otherRoot], total: 1 }));
  const props = { open: true, projectId: "p1", archived: false, onNotice: notice };
  const hook = renderHook(options => useNovelSources(options), { initialProps: props });
  hook.rerender({ ...props, projectId: "p2" });
  await waitFor(() => expect(hook.result.current.files).toEqual([otherFile]));
  act(() => hook.result.current.toggleFile(otherFile));
  await act(async () => pending.resolve({ items: [root], total: 1 }));
  expect(hook.result.current.activeRootId).toBe(otherRoot.id);
  expect(hook.result.current.roots).toEqual([otherRoot]);
  expect(hook.result.current.selectedFileIds).toEqual(new Set([otherFile.id]));
});

it("工作空间目录未登记时自动登记并默认选中，不覆盖其他来源目录", async () => {
  const otherRoot = { ...root, id: "r0", folderPath: "D:\\资料库" };
  const workspaceRoot = { ...root, id: "ws", folderPath: "\\\\?\\D:\\书稿\\群生纪", sourceKind: "project_root" };
  api.novelSourceRootList
    .mockResolvedValueOnce({ items: [otherRoot], total: 1 })
    .mockResolvedValue({ items: [otherRoot, workspaceRoot], total: 2 });
  api.novelSourceRootSave.mockResolvedValue(workspaceRoot);
  rows = [file("书稿", { rootId: "ws", projectId: "p1" })];
  const hook = renderHook(() => useNovelSources({
    open: true, projectId: "p1", archived: false, onNotice: notice,
    workspaceRootPath: "D:\\书稿\\群生纪", workspaceRootExists: true,
  }));
  await waitFor(() => expect(api.novelSourceRootSave).toHaveBeenCalledExactlyOnceWith("p1", { folderPath: "D:\\书稿\\群生纪" }));
  await waitFor(() => expect(hook.result.current.activeRootId).toBe("ws"));
  await waitFor(() => expect(hook.result.current.files.map((row) => row.id)).toEqual(["书稿"]));
  expect(api.novelSourceRootSave).toHaveBeenCalledTimes(1);
  expect(hook.result.current.roots.map((row) => row.id)).toEqual(["r0", "ws"]);
});

it("工作空间目录已登记时仍默认选中并标注为工作空间目录", async () => {
  const workspaceRoot = { ...root, id: "ws", folderPath: "\\\\?\\D:\\书稿\\群生纪", sourceKind: "project_root" };
  const otherRoot = { ...root, id: "r0", folderPath: "D:\\资料库" };
  api.novelSourceRootList.mockResolvedValue({ items: [otherRoot, workspaceRoot], total: 2 });
  render(<NovelSourcesDialog open projectId="p1" volumes={[]} archived={false} onClose={vi.fn()} onNotice={notice}
    workspaceRootPath="d:/书稿/群生纪/" workspaceRootExists />);
  const picker = await screen.findByRole("combobox", { name: "选择来源目录" });
  await waitFor(() => expect(picker.textContent).toContain("工作空间目录"));
  expect(picker.textContent).toContain("群生纪");
  expect(screen.queryByRole("button", { name: "解除来源目录" })).toBeNull();
  expect(api.novelSourceRootSave).not.toHaveBeenCalled();
});

it("归档或工作空间目录缺失时不自动登记来源", async () => {
  api.novelSourceRootList.mockResolvedValue({ items: [], total: 0 });
  const props = {
    open: true, projectId: "p1", archived: false, onNotice: notice,
    workspaceRootPath: "D:\\书稿\\群生纪", workspaceRootExists: false,
  };
  const hook = renderHook((options) => useNovelSources(options), { initialProps: props });
  await waitFor(() => expect(api.novelSourceRootList).toHaveBeenCalled());
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(api.novelSourceRootSave).not.toHaveBeenCalled();
  hook.rerender({ ...props, workspaceRootExists: true, archived: true });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(api.novelSourceRootSave).not.toHaveBeenCalled();
});

it("已选来源被扫描为新内容时，只取消变化文件的旧选择，其他文件不受影响", async () => {
  const hook = renderHook(() => useNovelSourceFileSelection("p1", "r1", "new_chapters", clearSections, onError));
  act(()=>{hook.result.current.toggleFile(a);hook.result.current.toggleFile(b);});
  rows=[{...a,contentHash:"new-version"},b];
  let current!:NovelSourceFile[]|null;
  await act(async()=>{current=await hook.result.current.readCurrentSelection();});
  expect(current).toEqual([b]);
  expect(hook.result.current.selectedFiles).toEqual([b]);
  expect(clearSections).toHaveBeenCalledWith(a.id);
  expect(clearSections).not.toHaveBeenCalledWith(b.id);
  act(()=>hook.result.current.toggleFile(rows[0]));
  expect(hook.result.current.selectedFiles.map(row=>[row.id,row.contentHash])).toContainEqual([a.id,"new-version"]);
});


it.each(["import_plan_stale: 来源已变化，请重新预览","import_plan_expired: 导入计划已过期","import_plan_stale: 备份恢复代次已变化"] as const)("明确失效的导入计划 %s 不能重复应用",async message=>{
  api.novelImportApply.mockRejectedValueOnce(new Error(message));
  const hook=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
  await waitFor(()=>expect(hook.result.current.files).toHaveLength(3));
  act(()=>hook.result.current.toggleFile(a));
  await act(async()=>hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");
  await act(async()=>hook.result.current.applyPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");
  expect(hook.result.current.planError).toContain("重新预览");
  expect(hook.result.current.planOutcomeUnknown).toBe(false);
  expect(hook.result.current.selectedFileIds.has(a.id)).toBe(true);
  await act(async()=>hook.result.current.applyPlan());
  expect(api.novelImportApply).toHaveBeenCalledTimes(1);
  act(()=>hook.result.current.closePlan());
  expect(hook.result.current.plan).toBeNull();
  expect(hook.result.current.selectedFileIds.has(a.id)).toBe(true);
  api.novelImportPreview.mockResolvedValueOnce({...plan,planId:"new"});
  await act(async()=>hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("new");
  expect(hook.result.current.planError).toBeNull();
});
it("未知导入结果保留原计划ID，关闭再核对不会生成新计划，只发同一操作ID",async()=>{
  const result:NovelImportResult={planId:"plan",appliedAt:"t",created:1,updated:0,linked:0,skipped:0,conflicts:0,chapters:[]};
  api.novelImportApply.mockRejectedValueOnce(new Error("通信未确认")).mockResolvedValueOnce(result);
  const hook=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
  await waitFor(()=>expect(hook.result.current.files).toHaveLength(3));
  act(()=>hook.result.current.toggleFile(a));
  await act(async()=>hook.result.current.buildPlan());
  await act(async()=>hook.result.current.applyPlan());
  expect(hook.result.current.planOutcomeUnknown).toBe(true);
  expect(hook.result.current.planError).toContain("提交结果尚未确认");
  expect(api.novelImportApply).toHaveBeenCalledTimes(1);
  act(()=>hook.result.current.closePlan());
  expect(hook.result.current.plan).toBeNull();
  expect(hook.result.current.previousOutcomeUnknown).toBe(true);
  await act(async()=>hook.result.current.buildPlan());
  expect(hook.result.current.plan?.planId).toBe("plan");
  expect(api.novelImportPreview).toHaveBeenCalledTimes(1);
  await act(async()=>hook.result.current.applyPlan());
  expect(api.novelImportApply.mock.calls).toEqual([["p1","plan"],["p1","plan"]]);
  expect(hook.result.current.previousOutcomeUnknown).toBe(false);
  expect(hook.result.current.plan).toBeNull();
});

it("未知操作跨越10分钟待提交时限后，仍以原ID交由服务端先核对已提交回执",async()=>{
  const now=Date.now();
  const nowSpy=vi.spyOn(Date,"now").mockReturnValue(now);
  try {
    api.novelImportPreview.mockResolvedValueOnce({...plan,expiresAt:new Date(now+1000).toISOString()});
    api.novelImportApply.mockRejectedValueOnce(new Error("IPC断开")).mockResolvedValueOnce({
      planId:"plan",appliedAt:"t",created:1,updated:0,linked:0,skipped:0,conflicts:0,chapters:[],
    });
    const hook=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
    await waitFor(()=>expect(hook.result.current.files).toHaveLength(3));
    act(()=>hook.result.current.toggleFile(a));
    await act(async()=>hook.result.current.buildPlan());
    await act(async()=>hook.result.current.applyPlan());
    expect(hook.result.current.planOutcomeUnknown).toBe(true);
    nowSpy.mockReturnValue(now+60000);
    await act(async()=>hook.result.current.applyPlan());
    expect(api.novelImportApply.mock.calls).toEqual([["p1","plan"],["p1","plan"]]);
    expect(api.novelImportPreview).toHaveBeenCalledTimes(1);
    expect(hook.result.current.previousOutcomeUnknown).toBe(false);
  } finally { nowSpy.mockRestore(); }
});

it("解除登记旧请求在途时防重复，关闭重开后不清除作者新选根",async()=>{
  const other={...root,id:"r2",folderPath:"D:/另一合成样本"};
  api.novelSourceRootList.mockResolvedValue({items:[root,other],total:2});
  const props={open:true,projectId:"p1",archived:false,onNotice:notice};
  const h=renderHook(options=>useNovelSources(options),{initialProps:props});
  await waitFor(()=>expect(h.result.current.activeRootId).toBe(root.id));
  const request=deferred<boolean>();
  api.novelSourceRootDelete.mockReturnValueOnce(request.promise);
  act(()=>h.result.current.setRootToDelete(root));
  let first!:Promise<void>;
  act(()=>{first=h.result.current.deleteRoot();void h.result.current.deleteRoot();});
  expect(api.novelSourceRootDelete).toHaveBeenCalledExactlyOnceWith("p1",root.id);
  expect(h.result.current.deleteRootBusy).toBe(true);
  h.rerender({...props,open:false});
  h.rerender(props);
  await waitFor(()=>expect(h.result.current.loadingFiles).toBe(false));
  act(()=>h.result.current.setActiveRootId(other.id));
  api.novelSourceRootList.mockResolvedValue({items:[other],total:1});
  await act(async()=>{request.resolve(true);await first;});
  expect(h.result.current.activeRootId).toBe(other.id);
  expect(h.result.current.deleteRootBusy).toBe(false);
  expect(h.result.current.rootToDelete).toBeNull();
  expect(notice).not.toHaveBeenCalled();
});

it("解除登记未确认成功保留原选择，不宣告已清理",async()=>{
  api.novelSourceRootDelete.mockResolvedValueOnce(false);
  const hook=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
  await waitFor(()=>expect(hook.result.current.activeRootId).toBe(root.id));
  act(()=>hook.result.current.setRootToDelete(root));
  await act(async()=>hook.result.current.deleteRoot());
  expect(hook.result.current.rootToDelete).toEqual(root);
  expect(hook.result.current.activeRootId).toBe(root.id);
  expect(hook.result.current.error).toContain("未确认解除该目录登记");
  expect(notice).not.toHaveBeenCalled();
});
