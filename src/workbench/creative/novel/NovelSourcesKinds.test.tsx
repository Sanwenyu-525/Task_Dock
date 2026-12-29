/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  NovelImportPlan,
  NovelSourceFile,
  NovelSourceFilePreview,
  NovelSourceRoot,
  NovelSourceSection,
} from "../../../lib/contracts/models/novel-sources";
import { defaultSectionSelection, kindSelectOptions } from "./novelSourceKinds";
import { useNovelSources } from "./useNovelSources";

const api = vi.hoisted(() => ({
  novelSourceRootList: vi.fn(), novelImportConflictList: vi.fn(), novelSourceFileList: vi.fn(),
  novelSourceRootSave: vi.fn(), novelSourceScanList: vi.fn(), novelImportPreview: vi.fn(),
  novelImportApply: vi.fn(), novelSourceFilePreview: vi.fn(), novelSourceFileSetKind: vi.fn(),
  novelSourceSectionSetKind: vi.fn(), novelSourceDefaultSectionKeys: vi.fn(),
}));
vi.mock("../../../lib/novelSources", () => api);
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));

const root: NovelSourceRoot = {
  id: "r1", projectId: "p1", folderPath: "D:\\隔离样本", sourceKind: "project_folder", role: "source",
  enabled: true, recursive: true, maxDepth: 8, includeHidden: false, includeExtensions: ["txt", "md"],
  excludePatterns: [], status: "ready", lastScanAt: null, lastScanId: null, fileCount: 2, readyCount: 2,
  createdAt: "", updatedAt: "",
};
function file(id: string, patch: Partial<NovelSourceFile> = {}): NovelSourceFile {
  return {
    id, projectId: "p1", rootId: "r1", relativePath: `${id}.txt`, fileName: `${id}.txt`, ext: "txt",
    sizeBytes: 20, modifiedMs: 0, contentHash: `sha-${id}`, parseStatus: "parsed", sectionCount: 2,
    importedChapterCount: 0, lastScanId: null, lastSeenAt: "", errorCode: null,
    materialKind: "unknown", materialSource: "unknown", candidateKind: "unknown",
    candidateReason: "内容特征不足，无法判断资料类型", manualKind: null, ...patch,
  };
}
function chapter(id: string): NovelSourceFile {
  return file(id, {
    materialKind: "chapter", materialSource: "auto", candidateKind: "chapter",
    candidateReason: "识别到 2 个章节标题，叙事段落与对话特征较明显",
  });
}
function setting(id: string): NovelSourceFile {
  return file(id, {
    materialKind: "setting", materialSource: "auto", candidateKind: "setting",
    candidateReason: "设定类关键词较多（人物、身份、性格），字段/条目化内容较多且对话少",
  });
}
function outline(id: string): NovelSourceFile {
  return file(id, {
    materialKind: "outline", materialSource: "auto", candidateKind: "outline",
    candidateReason: "大纲/情节关键词较多（主线、开篇、转折），短条目与摘要式内容多",
  });
}
function section(key: string, title: string, kind: NovelSourceFile["materialKind"]): NovelSourceSection {
  return {
    key, title, level: 1, ordinal: 0, startScalar: 0, endScalar: 10, startUtf16: 0, endUtf16: 10,
    startLine: 1, endLine: 3, charCount: 10, contentHash: `h-${key}`, excerpt: "", confidence: 0.8,
    materialKind: kind, materialSource: kind === "unknown" ? "unknown" : "auto",
    candidateKind: kind, candidateReason: `候选：${kind}`, manualKind: null,
  };
}
function previewOf(f: NovelSourceFile, sections: NovelSourceSection[]): NovelSourceFilePreview {
  return {
    file: f, encoding: "utf8", hasBom: false, charCount: 100, lineCount: 10, splitMethod: "txt_heading",
    sections, textPreview: "正文开头", truncated: false,
  };
}
const plan: NovelImportPlan = {
  planId: "plan", planHash: "hash", projectId: "p1", mode: "new_chapters", targetVolumeId: null,
  createdAt: "", expiresAt: "", files: [], items: [],
  summary: { total: 1, create: 1, update: 0, link: 0, skip: 0, conflict: 0 },
};
let rows: NovelSourceFile[] = [];
const notice = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  rows = [chapter("正文A"), setting("设定B"), outline("大纲C"), file("笔记D")];
  api.novelSourceRootList.mockResolvedValue({ items: [root], total: 1 });
  api.novelImportConflictList.mockResolvedValue({ items: [], total: 0 });
  api.novelSourceScanList.mockResolvedValue({ items: [], total: 0 });
  api.novelImportPreview.mockResolvedValue(plan);
  api.novelSourceFileList.mockImplementation(async ({ projectId, rootId, status, kind, query, offset = 0, limit = 200 }) => {
    const matched = rows.filter((row) => row.projectId === projectId && row.rootId === rootId &&
      (!status || row.parseStatus === status) && (!kind || row.materialKind === kind) &&
      (!query || row.relativePath.includes(query)));
    return { items: matched.slice(offset, offset + limit), total: matched.length, truncated: offset + limit < matched.length };
  });
});
afterEach(cleanup);

it("默认分节只选正文候选；非正文文件被视为整文件导入", () => {
  const sections = [section("s1", "第一章", "chapter"), section("s2", "人物设定", "setting"),
    section("s3", "附录", "unknown")];
  expect(defaultSectionSelection("chapter", sections)).toEqual({ allKeys: ["s1", "s2", "s3"], selectedKeys: ["s1"] });
  expect(defaultSectionSelection("setting", sections).selectedKeys).toEqual(["s1", "s2", "s3"]);
  expect(kindSelectOptions("chapter")[0]).toEqual({ value: "", label: "自动（疑似正文）" });
  expect(kindSelectOptions("unknown")[0]).toEqual({ value: "", label: "自动（未判断）" });
});

it("打开来源目录默认只勾选正文候选，其他类型与未判断保持未选", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(4));
  await waitFor(() => expect([...hook.result.current.selectedFileIds]).toEqual(["正文A"]));
  expect(hook.result.current.selectedFiles.map((row) => row.id)).toEqual(["正文A"]);
  expect(hook.result.current.kindFilter).toBe("");
});

it("类型筛选传给后端且不丢已选；手动改判正文会勾选，改判非正文会取消并清分节", async () => {
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.files).toHaveLength(4));
  await waitFor(() => expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true));
  act(() => hook.result.current.setKindFilter("setting"));
  await waitFor(() => expect(hook.result.current.files.map((row) => row.id)).toEqual(["设定B"]));
  expect(api.novelSourceFileList).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "setting" }));
  expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true);

  const b = rows[1];
  const bChapter = { ...b, manualKind: "chapter" as const, materialKind: "chapter" as const, materialSource: "manual" as const };
  api.novelSourceFileSetKind.mockResolvedValueOnce(bChapter);
  await act(async () => { await hook.result.current.setFileKind(b, "chapter"); });
  expect(api.novelSourceFileSetKind).toHaveBeenCalledWith("p1", "设定B", "chapter");
  expect(hook.result.current.selectedFileIds.has("设定B")).toBe(true);

  const a = rows[0];
  const aSetting = { ...a, manualKind: "setting" as const, materialKind: "setting" as const, materialSource: "manual" as const };
  hook.result.current.sectionSelection.toggle("正文A", "s2", ["s1", "s2"]);
  api.novelSourceFileSetKind.mockResolvedValueOnce(aSetting);
  await act(async () => { await hook.result.current.setFileKind(a, "setting"); });
  expect(hook.result.current.selectedFileIds.has("正文A")).toBe(false);
  expect(hook.result.current.sectionSelection.keysFor("正文A")).toBeUndefined();
});

it("预览默认只勾正文节；分节改类型会同步勾选状态", async () => {
  rows = [chapter("正文A")];
  const s1 = section("s1", "第一章 雪夜", "chapter");
  const s2 = section("s2", "人物设定", "setting");
  const s3 = section("s3", "附录", "unknown");
  api.novelSourceFilePreview.mockResolvedValue(previewOf(rows[0], [s1, s2, s3]));
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true));
  act(() => hook.result.current.openPreview(rows[0]));
  await waitFor(() => expect(hook.result.current.preview?.file.id).toBe("正文A"));
  expect(hook.result.current.sectionSelection.keysFor("正文A")).toEqual(["s1"]);
  expect(hook.result.current.sectionSelection.isSelected("正文A", "s2")).toBe(false);

  api.novelSourceSectionSetKind.mockResolvedValueOnce({
    fileId: "正文A", sectionKey: "s2", manualKind: "chapter", materialKind: "chapter", materialSource: "manual",
  });
  await act(async () => { await hook.result.current.setSectionKind(s2, "chapter"); });
  expect(hook.result.current.sectionSelection.isSelected("正文A", "s2")).toBe(true);
  expect(hook.result.current.sectionSelection.keysFor("正文A")).toEqual(["s1", "s2"]);

  api.novelSourceSectionSetKind.mockResolvedValueOnce({
    fileId: "正文A", sectionKey: "s1", manualKind: "setting", materialKind: "setting", materialSource: "manual",
  });
  await act(async () => { await hook.result.current.setSectionKind(s1, "setting"); });
  expect(hook.result.current.sectionSelection.isSelected("正文A", "s1")).toBe(false);
  expect(hook.result.current.sectionSelection.keysFor("正文A")).toEqual(["s2"]);
  expect(hook.result.current.preview?.sections.find((item) => item.key === "s1")?.materialKind).toBe("setting");
});

it("未预览的正文候选在建计划前按内容推导默认正文节，设定节不进入导入", async () => {
  rows = [chapter("正文A")];
  api.novelSourceDefaultSectionKeys.mockResolvedValueOnce([{ fileId: "正文A", keys: ["s1"], total: 2 }]);
  const hook = renderHook(() => useNovelSources({ open: true, projectId: "p1", archived: false, onNotice: notice }));
  await waitFor(() => expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true));
  await act(async () => { await hook.result.current.buildPlan(); });
  expect(api.novelSourceDefaultSectionKeys).toHaveBeenCalledWith("p1", ["正文A"]);
  expect(api.novelImportPreview).toHaveBeenCalledWith("p1", expect.objectContaining({
    selections: [{ fileId: "正文A", sectionKeys: ["s1"] }],
  }));

  api.novelSourceDefaultSectionKeys.mockResolvedValueOnce([{ fileId: "正文A", keys: [], total: 2 }]);
  await act(async () => { await hook.result.current.buildPlan(); });
  expect(hook.result.current.error).toContain("没有正文候选分节");
});
it.each([[[]], [[{fileId:"正文A",keys:[],total:0}]], [[{fileId:"正文A",keys:["s1","s1"],total:2}]]] as const)(
  "缺失或无效默认正文分节不能自动扩大成整文件导入 %#", async (response) => {
    rows=[chapter("正文A")];
    api.novelSourceDefaultSectionKeys.mockResolvedValueOnce(response);
    const hook=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
    await waitFor(()=>expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true));
    await act(async()=>{await hook.result.current.buildPlan();});
    expect(hook.result.current.error).toMatch(/正文候选分节/);
    expect(api.novelImportPreview).not.toHaveBeenCalled();
    expect(hook.result.current.selectedFileIds.has("正文A")).toBe(true);
  });

it("文件预览返回跨根或旧内容版本不展示、更不拿来推导默认分节；允许重新读取",async()=>{
  rows=[chapter("正文A")];
  const file=rows[0];
  const s=section("correct","第一章","chapter");
  api.novelSourceFilePreview.mockResolvedValueOnce(previewOf({...file,rootId:"another-root"},[section("wrong","错误分节","chapter")]))
    .mockResolvedValueOnce(previewOf({...file,contentHash:"old-version"},[section("wrong","错误分节","chapter")]))
    .mockResolvedValueOnce(previewOf(file,[s]));
  const h=renderHook(()=>useNovelSources({open:true,projectId:"p1",archived:false,onNotice:notice}));
  await waitFor(()=>expect(h.result.current.selectedFileIds.has(file.id)).toBe(true));
  act(()=>h.result.current.openPreview(file));
  await waitFor(()=>expect(h.result.current.previewError).toContain("不一致"));
  expect(h.result.current.preview).toBeNull();
  expect(h.result.current.sectionSelection.keysFor(file.id)).toBeUndefined();
  act(()=>h.result.current.retryPreview());
  await waitFor(()=>expect(h.result.current.previewError).toContain("不一致"));
  expect(h.result.current.preview).toBeNull();
  act(()=>h.result.current.retryPreview());
  await waitFor(()=>expect(h.result.current.preview?.sections).toEqual([s]));
  expect(h.result.current.previewError).toBeNull();
});

it("手动改判请求同步防连点，关闭重开后晚到错误不污染新资料窗口",async()=>{
  rows=[chapter("正文A")];
  const props={open:true,projectId:"p1",archived:false,onNotice:notice};
  const h=renderHook(options=>useNovelSources(options),{initialProps:props});
  await waitFor(()=>expect(h.result.current.selectedFileIds.has("正文A")).toBe(true));
  let reject!:(error:Error)=>void;
  api.novelSourceFileSetKind.mockImplementationOnce(()=>new Promise((_,fail)=>{reject=fail;}));
  let first!:Promise<void>;
  act(()=>{first=h.result.current.setFileKind(rows[0],"setting");void h.result.current.setFileKind(rows[0],"outline");});
  expect(api.novelSourceFileSetKind).toHaveBeenCalledTimes(1);
  expect(h.result.current.kindBusy).toBe("正文A");
  h.rerender({...props,open:false});
  h.rerender(props);
  await act(async()=>{reject(new Error("旧窗口改判失败"));await first;});
  expect(h.result.current.kindBusy).toBeNull();
  expect(h.result.current.error ?? "").not.toContain("旧窗口改判失败");
  expect(h.result.current.selectedFileIds.has("正文A")).toBe(true);
});
