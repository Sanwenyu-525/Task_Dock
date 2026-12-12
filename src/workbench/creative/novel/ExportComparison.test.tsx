/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { compareExports } from "./compareExports";
import { ExportComparison } from "./ExportComparison";
import type { NovelExportDetail } from "./exportIpc";

afterEach(cleanup);
function edition(id: string, ids: string[], projectId = "book"): NovelExportDetail {
  return {
    record: { id, projectId, fileName: "书.txt", projectName: "书", filePath: "", relativePath: "",
      createdAt: "2026-12-01T00:00:00Z", createdBy: "user", chapterCount: ids.length, byteCount: 8,
      format: "txt", encoding: "utf-8", fileExists: false, contentSha256: id, wordCount: ids.length },
    chapters: ids.map((chapterId, position) => ({ chapterId, position, chapterTitle: "同名章",
      volumeId: null, volumeTitle: "", wordCount: 1, charCount: 1, revisionId: chapterId + "-1",
      revisionNo: 1, contentSha256: chapterId })),
  };
}

it("交付范围缩减和新增不算调序，同字数不同正文按哈希识别", () => {
  const base = edition("old", ["a", "b", "c"]);
  const current = edition("new", ["b", "c", "d"]);
  current.chapters[1].contentSha256 = "different";
  const result = compareExports(base, current);
  expect(result).toMatchObject({ modified: 1, unchanged: 1, onlyBefore: 1, onlyAfter: 1 });
  expect(result.changes.map(row => [row.after?.chapterId ?? row.before?.chapterId, row.labels]))
    .toEqual([["c", ["正文改动"]], ["d", ["仅选中稿"]], ["a", ["仅基准稿"]]]);
});

it("同内容换版、改名、移卷、重新排序和缺失校验值分别标记", () => {
  const base = edition("old", ["a", "b", "c"]);
  const current = edition("new", ["b", "a", "c"]);
  Object.assign(current.chapters[0], { revisionId: "b2", revisionNo: 2, chapterTitle: "新章名" });
  current.chapters[1].volumeId = "v";
  current.chapters[2].contentSha256 = "";
  const result = compareExports(base, current);
  expect(result.modified).toBe(0);
  expect(result.changes.map(row => row.labels)).toEqual([
    ["版本变化，正文一致", "章名变化", "顺序变化"], ["所属卷变化", "顺序变化"], ["正文无法核对"],
  ]);
});

it("基准跨历史页保留，切稿重置差异页，项目变化清除基准", () => {
  const base = edition("old", ["a"]);
  const view = render(<ExportComparison detail={base} ordinal={1} />);
  const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
  click("设为对比基准");
  view.rerender(<ExportComparison detail={null} />);
  expect(screen.getByText(/基准稿 · 第 1 次/)).toBeTruthy();
  view.rerender(<ExportComparison detail={edition("new", Array.from({ length: 101 }, (_, i) => String(i)))} />);
  const rows = () => within(screen.getByRole("list", { name: "交付差异" })).getAllByRole("listitem");
  expect(rows()).toHaveLength(100);
  click("交付差异下一页");
  expect(rows()).toHaveLength(2);
  view.rerender(<ExportComparison detail={edition("other", ["a", "b"])} />);
  expect(rows()).toHaveLength(1);
  view.rerender(<ExportComparison detail={edition("same", ["a"])} />);
  expect(screen.getByText(/章节与版本无差异/)).toBeTruthy();
  view.rerender(<ExportComparison detail={edition("foreign", ["a"], "other-book")} />);
  expect(screen.queryByRole("region", { name: "交付稿对比" })).toBeNull();
});
