/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { compareExports } from "./compareExports";
import { ExportComparison } from "./ExportComparison";
import { DeliveryTextDiff } from "./DeliveryTextDiff";
import type { NovelExportDetail } from "./exportIpc";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import type { NovelRevisionDiff } from "./manuscriptTypes";

vi.mock("./manuscriptIpc", () => ({ novelManuscriptRevisionDiff: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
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

function compareTwoChapters() {
  const base = edition("base", ["a", "b", "c"]);
  const selected = edition("next", ["a", "b", "d"]);
  for (const row of selected.chapters) {
    row.revisionId = row.chapterId + "-2";
    row.revisionNo = 2;
    row.contentSha256 += "-new";
  }
  const view = render(<ExportComparison detail={base} />);
  fireEvent.click(screen.getByRole("button", { name: "设为对比基准" }));
  view.rerender(<ExportComparison detail={selected} />);
  return { base, selected };
}

function difference(id: string): NovelRevisionDiff {
  return {
    from: { revisionId: id + "-1", revisionNo: 1, contentSha256: id, wordCount: 1, charCount: 1, label: "原稿" },
    to: { revisionId: id + "-2", revisionNo: 2, contentSha256: id + "-new", wordCount: 1, charCount: 1, label: "改稿" },
    stats: { added: 0, removed: 0, changed: 1, equal: 0 },
    lines: [{ kind: "changed", oldLine: 1, newLine: 1, oldText: id + "原稿", newText: id + "改稿" }],
  };
}

it("只按需读取共同改稿章的两个历史版本，切换同名章后丢弃旧响应", async () => {
  let finish!: (value: NovelRevisionDiff) => void;
  const request = vi.mocked(novelManuscriptRevisionDiff);
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(difference("b"));
  compareTwoChapters();
  expect(request).not.toHaveBeenCalled();
  const buttons = screen.getAllByRole("button", { name: /^查看正文差异/ });
  expect(buttons).toHaveLength(2);
  fireEvent.click(buttons[0]);
  expect(request).toHaveBeenCalledWith("book", "a", "a-1", "a-2");
  fireEvent.click(buttons[1]);
  expect(request).toHaveBeenCalledWith("book", "b", "b-1", "b-2");
  const lines = await screen.findByRole("list", { name: "正文差异" });
  await act(async () => finish(difference("a")));
  expect(lines.textContent).toMatch(/b原稿.*b改稿/);
  expect(screen.queryByText(/a改稿/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /^收起正文差异/ }));
  expect(screen.queryByRole("list", { name: "正文差异" })).toBeNull();
});

it.each([{ contentSha256: "wrong" }, { revisionNo: 3 }, { revisionId: null, revisionNo: null }])(
  "选中稿端点错误时拒绝显示差异，重试仍读取历史版本 %j", async mismatch => {
    const invalid = difference("a");
    Object.assign(invalid.to, mismatch);
    const request = vi.mocked(novelManuscriptRevisionDiff).mockResolvedValueOnce(invalid)
      .mockRejectedValueOnce(new Error("快照已删除"));
    compareTwoChapters();
    fireEvent.click(screen.getAllByRole("button", { name: /^查看正文差异/ })[0]);
    expect((await screen.findByRole("alert")).textContent).toContain("不匹配");
    fireEvent.click(screen.getByRole("button", { name: "重试对比" }));
    expect((await screen.findByRole("alert")).textContent).toContain("快照已删除");
    expect(request).toHaveBeenLastCalledWith("book", "a", "a-1", "a-2");
    expect(screen.queryByRole("list", { name: "正文差异" })).toBeNull();
  });

it("相同快照 ID 更换了预期摘要时，立即隐藏上次正文差异并核对新摘要",async()=>{
  const base=edition("old",["a"]).chapters[0];
  const after={...base,revisionId:"a-2",revisionNo:2,contentSha256:"a-new"};
  let complete!:(value:NovelRevisionDiff)=>void;
  vi.mocked(novelManuscriptRevisionDiff)
    .mockResolvedValueOnce(difference("a"))
    .mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
  const view=render(<DeliveryTextDiff projectId="book" before={base} after={after}/>);
  await screen.findByText("a改稿");
  view.rerender(<DeliveryTextDiff projectId="book" before={base} after={{...after,contentSha256:"expected-new"}}/>);
  expect(screen.queryByText("a改稿")).toBeNull();
  await act(async()=>complete(difference("a")));
  expect((await screen.findByRole("alert")).textContent).toContain("不匹配");
  expect(screen.queryByRole("list",{name:"正文差异"})).toBeNull();
});

it("正文一致但保存版本号变化也应列入历史差异，不误作完全一致",()=>{
  const base=edition("old",["a"]), current=edition("new",["a"]);
  current.chapters[0].revisionNo=7;
  expect(compareExports(base,current).changes[0].labels).toContain("版本变化，正文一致");
});
