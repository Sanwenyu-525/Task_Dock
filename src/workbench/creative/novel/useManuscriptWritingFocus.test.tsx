/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { searchHit, searchContent } from "./NovelTextSearchFixtures";
import { useManuscriptWritingFocus } from "./useManuscriptWritingFocus";
import type { ChapterResearchRecord } from "./chapterResearchIpc";

const { readChapter } = vi.hoisted(() => ({ readChapter: vi.fn() }));
const { getManuscript } = vi.hoisted(() => ({ getManuscript: vi.fn() }));
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: getManuscript }));
vi.mock("./NovelTextSearchIpc", () => ({ novelTextSearchSource: readChapter }));

const chapter = {
  projectId: "book", kind: "chapter", id: searchHit.id, volumeId: searchHit.volumeId,
  content: searchContent, contentHash: searchHit.contentHash,
};

beforeEach(() => {
  readChapter.mockReset().mockResolvedValue(chapter);
  getManuscript.mockReset();
});

function fixture() {
  const input = document.createElement("textarea");
  input.value = searchContent;
  const scope = {
    projectId: "book", selectedId: "previous", chapterReady: true, drawerActive: false,
    textarea: { current: input }, currentProject: { current: "book" }, currentChapter: { current: "previous" },
    draft: { current: searchContent }, persisted: { current: searchContent }, hash: { current: searchHit.contentHash },
    flush: { current: vi.fn().mockResolvedValue(true) }, mounted: { current: true },
    navigationGeneration: { current: 0 }, selectChapter: vi.fn(() => true), engageEditor: vi.fn(), rememberPosition: vi.fn(), onChanged: vi.fn(),
  };
  return { input, scope };
}

const entry: ChapterResearchRecord = {
  id: "research", chapterId: "target", chapterTitle: "渡口", chapterAvailable: true, locationCurrent: true,
  contentSha256: "saved", anchor: { start: 4, end: 7, text: "🌊潮" }, noteId: "note", linkId: "link",
  noteTitle: "笔记", noteRevision: 1, sourceExcerpts: ["潮位"], appliedText: "退潮", sourceAvailable: true, createdAt: "",
};

function reviewEntry() {
  const { input, scope } = fixture();
  const issueReturn = {
    chapterId: scope.selectedId, onReturn: vi.fn(),
    target: { moduleId: "review" as const, issueId: "issue", evidenceLocation: {
      chapterId: scope.selectedId, projectId: scope.projectId, contentHash: searchHit.contentHash, start: 3, end: 6,
    } },
  };
  return { input, scope: { ...scope, issueReturn } };
}

it("审校查找等正文就绪且抽屉收起后选中原文，仅消费一次", () => {
  const { input, scope } = reviewEntry();
  const { rerender } = renderHook(state => useManuscriptWritingFocus(state), {
    initialProps: { ...scope, chapterReady: false },
  });
  expect(scope.rememberPosition).not.toHaveBeenCalled();
  rerender({ ...scope, drawerActive: true });
  expect(scope.engageEditor).toHaveBeenCalledOnce();
  rerender(scope);
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("🌊潮");
  input.setSelectionRange(0, 0);
  rerender({ ...scope, selectedId: "other" });
  rerender(scope);
  expect(input.selectionEnd).toBe(0);
  expect(scope.rememberPosition).toHaveBeenCalledOnce();
});

it.each(["hash", "draft", "textarea", "bounds"] as const)("审校证据打开时拒绝不一致的 %s，不保留可能误改的旧选区", reason => {
  const { input, scope } = reviewEntry();
  input.setSelectionRange(1, 3);
  if (reason === "hash") scope.hash.current = "new-hash";
  if (reason === "draft") {
    scope.draft.current += "待存稿";
    input.value = scope.draft.current;
  }
  if (reason === "textarea") input.value += "改写";
  if (reason === "bounds") scope.issueReturn.target.evidenceLocation.end = input.value.length + 1;
  renderHook(() => useManuscriptWritingFocus(scope));
  expect(input.selectionStart).toBe(input.selectionEnd);
  expect(scope.onChanged).toHaveBeenCalledWith(expect.stringContaining("未定位原证据"));
  expect(scope.rememberPosition).not.toHaveBeenCalled();
});
const manuscript = { id: entry.chapterId, projectId: "book", content: "🌊潮\r\n🌊潮", contentSha256: "saved" };

it("从全书调研记录定位后一个同文选段，按 textarea 的 UTF-16 和换行核对", async () => {
  const { scope, input } = fixture();
  getManuscript.mockResolvedValue({ chapter: manuscript });
  const { result, rerender } = renderHook(state => useManuscriptWritingFocus(state), { initialProps: scope });
  await act(async () => {
    expect(await result.current.openResearchRecord(entry)).toBe(true);
    rerender({ ...scope, selectedId: entry.chapterId, chapterReady: false });
  });
  expect(scope.rememberPosition).not.toHaveBeenCalled();
  scope.hash.current = manuscript.contentSha256;
  scope.draft.current = manuscript.content; scope.persisted.current = manuscript.content;
  input.value = manuscript.content;
  rerender({ ...scope, selectedId: entry.chapterId });
  expect([input.selectionStart, input.selectionEnd]).toEqual([4, 7]);
  expect(scope.rememberPosition).toHaveBeenCalledWith(input);
});

it("切换项目、编辑旧章、取消打开或当前章保存失败时保留原章", async () => {
  const { scope } = fixture();
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  scope.flush.current.mockResolvedValueOnce(false);
  expect(await result.current.openResearchRecord(entry)).toBe(false);
  expect(getManuscript).not.toHaveBeenCalled();
  const cancel = new AbortController();
  for (const interrupt of [
    () => { scope.draft.current += "待存文字"; },
    () => { cancel.abort(); },
    () => { scope.currentProject.current = "elsewhere"; },
  ]) {
    getManuscript.mockImplementationOnce(() => { interrupt(); return { chapter: manuscript }; });
    expect(await result.current.openResearchRecord(entry, cancel.signal.aborted ? undefined : cancel.signal)).toBe(false);
  }
  expect(scope.selectChapter).not.toHaveBeenCalled();
});

it("同名外书章节和刚失效的位置均拒绝跳转，已明确失效的记录仍能阅读当前正文", async () => {
  const { scope, input } = fixture();
  const { result, rerender } = renderHook(state => useManuscriptWritingFocus(state), { initialProps: scope });
  getManuscript.mockResolvedValueOnce({ chapter: { ...manuscript, projectId: "other" } })
    .mockResolvedValue({ chapter: { ...manuscript, contentSha256: "changed" } });
  await expect(result.current.openResearchRecord(entry)).rejects.toThrow("当前作品");
  await expect(result.current.openResearchRecord(entry)).rejects.toThrow("正文已变化");
  expect(scope.selectChapter).not.toHaveBeenCalled();
  await act(async () => {
    expect(await result.current.openResearchRecord({ ...entry, locationCurrent: false })).toBe(true);
    input.value = manuscript.content;
    input.setSelectionRange(1, 1);
    rerender({ ...scope, selectedId: entry.chapterId });
  });
  expect([input.selectionStart, input.selectionEnd]).toEqual([1, 1]);
});

it("keeps the current draft if the write fails or the result does not point to the current chapter version", async () => {
  const { scope } = fixture();
  scope.flush.current.mockResolvedValueOnce(false);
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  expect(await result.current.openTextSearchHit(searchHit)).toBe(false);
  expect(readChapter).not.toHaveBeenCalled();
  expect(await result.current.openTextSearchHit({ ...searchHit, contentHash: "old-hash" })).toBe(false);
  expect(scope.selectChapter).not.toHaveBeenCalled();
});

it("waits for the target editor to load before selecting and saving its exact position", async () => {
  const { input, scope } = fixture();
  const { result, rerender } = renderHook((state) => useManuscriptWritingFocus(state), { initialProps: scope });
  await act(async () => {
    const navigation = await result.current.openTextSearchHit(searchHit);
    expect(navigation).toBe(true);
    rerender({ ...scope, selectedId: searchHit.id, chapterReady: false });
  });
  expect(scope.selectChapter).toHaveBeenCalledWith(searchHit.id);
  expect(scope.rememberPosition).not.toHaveBeenCalled();
  rerender({ ...scope, selectedId: searchHit.id });
  expect(scope.rememberPosition).toHaveBeenCalledExactlyOnceWith(input);
  expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe(searchHit.matchText);
});

it("discards late navigation when the search dialog closes during the chapter read", async () => {
  const { scope } = fixture();
  const abort = new AbortController();
  readChapter.mockImplementationOnce(async () => {
    abort.abort();
    return chapter;
  });
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  expect(await result.current.openTextSearchHit(searchHit, abort.signal)).toBe(false);
  expect(scope.selectChapter).not.toHaveBeenCalled();
});

it("validates the current volume and rejects a retained chapter that no longer belongs to the manuscript", async () => {
  const { scope } = fixture();
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  readChapter.mockResolvedValueOnce({ ...chapter, volumeId: null });
  expect(await result.current.openTextSearchHit(searchHit)).toBe(false);
  readChapter.mockRejectedValueOnce(new Error("现行正文不存在，请重新搜索"));
  await expect(result.current.openTextSearchHit(searchHit)).rejects.toThrow("重新搜索");
  expect(readChapter).toHaveBeenLastCalledWith("book", searchHit);
  expect(scope.selectChapter).not.toHaveBeenCalled();
});

it.each(["dirty", "newer-intent", "unavailable"] as const)("全文搜索查询期间 %s 时不允许切章或伪造定位成功", async reason => {
  const { scope } = fixture();
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  readChapter.mockImplementationOnce(async () => {
    if (reason === "dirty") scope.draft.current += "作者刚输入的正文";
    if (reason === "newer-intent") ++scope.navigationGeneration.current;
    if (reason === "unavailable") scope.selectChapter.mockReturnValue(false);
    return chapter;
  });
  await expect(result.current.openTextSearchHit(searchHit)).resolves.toBe(false);
  expect(scope.engageEditor).not.toHaveBeenCalled();
  if (reason !== "unavailable") expect(scope.selectChapter).not.toHaveBeenCalled();
});

it("搜索和调研定位并行返回时仅允许最新导航意图生效", async () => {
  const { scope } = fixture();
  const { result } = renderHook(() => useManuscriptWritingFocus(scope));
  let resolveSearch!: (value: typeof chapter) => void;
  readChapter.mockImplementationOnce(() => new Promise(resolve => { resolveSearch = resolve; }));
  getManuscript.mockResolvedValue({chapter: manuscript});
  let search!: Promise<boolean>;
  await act(async () => { search = result.current.openTextSearchHit(searchHit); await Promise.resolve(); });
  await act(async () => { expect(await result.current.openResearchRecord(entry)).toBe(true); });
  resolveSearch(chapter);
  await expect(search).resolves.toBe(false);
  expect(scope.selectChapter.mock.calls).toEqual([[entry.chapterId]]);
});

it("搜索结果已打开但真正聚焦之前产生未保存正文时不沿用旧搜索选区", async () => {
  const { scope, input } = fixture();
  const { result, rerender } = renderHook(state => useManuscriptWritingFocus(state), { initialProps: scope });
  await act(async () => {
    expect(await result.current.openTextSearchHit(searchHit)).toBe(true);
    rerender({ ...scope, selectedId: searchHit.id, chapterReady: false });
  });
  scope.draft.current += "作者新写内容"; input.value = scope.draft.current;
  input.setSelectionRange(0, 0);
  rerender({ ...scope, selectedId: searchHit.id });
  expect(scope.onChanged).toHaveBeenCalledOnce();
  expect(scope.rememberPosition).not.toHaveBeenCalled();
  expect(input.selectionStart).toBe(0);
});
