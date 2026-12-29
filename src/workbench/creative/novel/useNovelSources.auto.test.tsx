/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type {
  NovelImportPlan, NovelSourceFile, NovelSourceRoot, NovelSourceScanRun,
} from "../../../lib/contracts/models/novel-sources";
import { useNovelSources } from "./useNovelSources";

const api = vi.hoisted(() => ({
  novelSourceRootList: vi.fn(), novelImportConflictList: vi.fn(), novelSourceFileList: vi.fn(),
  novelSourceRootSave: vi.fn(), novelSourceRootDelete: vi.fn(), novelSourceScanList: vi.fn(),
  novelImportPreview: vi.fn(), novelImportApply: vi.fn(), novelSourceFilePreview: vi.fn(),
  novelSourceFileSetKind: vi.fn(), novelSourceSectionSetKind: vi.fn(), novelSourceDefaultSectionKeys: vi.fn(),
}));
const scanHook = vi.hoisted(() => ({ params: null as null | Record<string, (...args: never[]) => void> }));
vi.mock("../../../lib/novelSources", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("./useNovelSourceScan", () => ({
  useNovelSourceScan: (params: Record<string, (...args: never[]) => void>) => {
    scanHook.params = params;
    return { scan: null, scanning: false, scanBusy: false, refreshScan: vi.fn(), startScan: vi.fn(), cancelScan: vi.fn() };
  },
}));

const root: NovelSourceRoot = {
  id: "r1", projectId: "p1", folderPath: "D:\\隔离样本", sourceKind: "project_folder", role: "source", enabled: true,
  recursive: true, maxDepth: 8, includeHidden: false, includeExtensions: ["txt", "md"], excludePatterns: [],
  status: "ready", lastScanAt: null, lastScanId: null, fileCount: 1, readyCount: 1, createdAt: "", updatedAt: "",
};
const chapter: NovelSourceFile = {
  id: "a1", projectId: "p1", rootId: "r1", relativePath: "a.txt", fileName: "a.txt", ext: "txt",
  sizeBytes: 20, modifiedMs: 0, contentHash: "sha-a", parseStatus: "parsed", sectionCount: 2,
  importedChapterCount: 0, lastScanId: null, lastSeenAt: "", errorCode: null,
  materialKind: "chapter", materialSource: "auto", candidateKind: "chapter",
  candidateReason: "识别到章节标题与叙事段落", manualKind: null,
};
const plan: NovelImportPlan = {
  planId: "plan", planHash: "hash", projectId: "p1", mode: "new_chapters", targetVolumeId: null,
  createdAt: "", expiresAt: "", files: [], items: [],
  summary: { total: 2, create: 2, update: 0, link: 0, skip: 0, conflict: 0 },
};
const autoSettled = {
  id: "auto-1", projectId: "p1", rootId: "r1", mode: "incremental", status: "succeeded",
  filesNew: 1, filesChanged: 0, filesDuplicate: 0,
} as NovelSourceScanRun;
const notice = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  scanHook.params = null;
  api.novelSourceRootList.mockResolvedValue({ items: [root], total: 1 });
  api.novelImportConflictList.mockResolvedValue({ items: [], total: 0 });
  api.novelSourceScanList.mockResolvedValue({ items: [], total: 0 });
  api.novelSourceFileList.mockResolvedValue({ items: [chapter], total: 1, truncated: false });
  api.novelSourceDefaultSectionKeys.mockResolvedValue([{ fileId: chapter.id, keys: ["s1", "s2"], total: 2 }]);
  api.novelImportPreview.mockResolvedValue(plan);
});

it("自动扫描完成时安静刷新列表，不弹全局提示", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(1));
  const before = api.novelSourceFileList.mock.calls.length;

  act(() => scanHook.params?.onAutoSettled(autoSettled as never));
  await waitFor(() => expect(api.novelSourceFileList.mock.calls.length).toBeGreaterThan(before));
  expect(notice).not.toHaveBeenCalled();
});

it("计划打开期间延迟自动刷新，关闭计划后再刷新", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(1));
  await waitFor(() => expect(hook.result.current.selectedFiles).toHaveLength(1));
  await act(() => hook.result.current.buildPlan());
  await waitFor(() => expect(hook.result.current.plan?.planId).toBe("plan"));
  const before = api.novelSourceFileList.mock.calls.length;

  act(() => scanHook.params?.onAutoSettled(autoSettled as never));
  await act(async () => { await Promise.resolve(); });
  expect(api.novelSourceFileList.mock.calls.length).toBe(before);
  expect(notice).not.toHaveBeenCalled();

  act(() => hook.result.current.closePlan());
  await waitFor(() => expect(api.novelSourceFileList.mock.calls.length).toBeGreaterThan(before));
});