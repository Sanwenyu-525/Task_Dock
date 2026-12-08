/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { searchHit, searchContent } from "./NovelTextSearchFixtures";
import { useManuscriptWritingFocus } from "./useManuscriptWritingFocus";

const { readChapter } = vi.hoisted(() => ({ readChapter: vi.fn() }));
vi.mock("./NovelTextSearchIpc", () => ({ novelTextSearchSource: readChapter }));

const chapter = {
  projectId: "book", kind: "chapter", id: searchHit.id, volumeId: searchHit.volumeId,
  content: searchContent, contentHash: searchHit.contentHash,
};

beforeEach(() => {
  readChapter.mockReset().mockResolvedValue(chapter);
});

function fixture() {
  const input = document.createElement("textarea");
  input.value = searchContent;
  const scope = {
    projectId: "book", selectedId: "previous", chapterReady: true, drawerActive: false,
    textarea: { current: input }, currentProject: { current: "book" }, currentChapter: { current: "previous" },
    draft: { current: searchContent }, hash: { current: searchHit.contentHash },
    flush: { current: vi.fn().mockResolvedValue(true) }, mounted: { current: true },
    selectChapter: vi.fn(), engageEditor: vi.fn(), rememberPosition: vi.fn(), onChanged: vi.fn(),
  };
  return { input, scope };
}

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
