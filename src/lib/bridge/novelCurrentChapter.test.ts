import { beforeEach, expect, it, vi } from "vitest";

const invokeCommand = vi.hoisted(() => vi.fn());
vi.mock("../errors", () => ({ invokeCommand }));
import { novelChapterGet } from "./novel";

beforeEach(() => { invokeCommand.mockReset(); });

const chapter = { id: "chapter", projectId: "project", content: "current manuscript" };

it("returns only a chapter whose backend receipt matches the requested current scope", async () => {
  invokeCommand.mockResolvedValue({ chapter, activeProjectId: "project" });
  expect(await novelChapterGet("chapter", "project")).toEqual({ chapter });
  expect(invokeCommand.mock.calls).toEqual([["novel_chapter_get", { id: "chapter", activeProjectId: "project" }]]);
});

it.each([
  { chapter: { ...chapter, content: "retained old chapter" } }, // An old Rust process ignores activeProjectId.
  { chapter, activeProjectId: "other" },
  { chapter: { ...chapter, projectId: "other" }, activeProjectId: "project" },
  { chapter: { ...chapter, id: "different" }, activeProjectId: "project" },
  { activeProjectId: "project" },
  null,
])("refuses an unverified or mismatched response without falling back to raw history: %j", async payload => {
  invokeCommand.mockResolvedValueOnce(payload).mockResolvedValue({ chapter, activeProjectId: "project" });
  await expect(novelChapterGet("chapter", "project")).rejects.toThrow("后端未确认");
  expect(invokeCommand).toHaveBeenCalledTimes(1);
});

it("binds the current body read to its project and never retries the raw history route", async () => {
  const retired = new Error("当前作品目录中没有该章节");
  invokeCommand.mockRejectedValueOnce(retired).mockResolvedValue({ chapter: { content: "history only" } });
  await expect(novelChapterGet("old", "project")).rejects.toBe(retired);
  expect(invokeCommand.mock.calls).toEqual([["novel_chapter_get", { id: "old", activeProjectId: "project" }]]);
});

it("rejects an absent current project without allowing a legacy unscoped request", async () => {
  await expect(novelChapterGet("known-chapter", "")).rejects.toThrow("作品");
  expect(invokeCommand).not.toHaveBeenCalled();
});
