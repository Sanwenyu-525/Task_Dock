/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BetaReadOriginalComparison } from "./BetaReadOriginalComparison";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import type { NovelRevisionDiff } from "./manuscriptTypes";
import type { BetaReadOriginal } from "./betaReadIpc";

vi.mock("./manuscriptIpc", () => ({ novelManuscriptRevisionDiff: vi.fn() }));
const request = vi.mocked(novelManuscriptRevisionDiff);
const original: BetaReadOriginal = {
  roundId: "reader", exportId: "edition", chapterId: "ch", chapterTitle: "旧名",
  revisionId: "v1", revisionNo: 1, contentSha256: "old", chapterState: "active",
  currentChapterTitle: "新名", mergedTargetChapterId: null, content: "原文",
  readFrom: "snapshot", unavailableReason: null,
};
const diff: NovelRevisionDiff = {
  from: { revisionId: "v1", revisionNo: 1, contentSha256: "old", label: "交付", wordCount: 2, charCount: 2 },
  to: { revisionId: null, revisionNo: null, contentSha256: "new", label: "现稿", wordCount: 2, charCount: 2 },
  stats: { added: 0, removed: 0, changed: 1, equal: 0 },
  lines: [{ kind: "changed", oldLine: 1, newLine: 1, oldText: "原文", newText: "改稿" }],
};
const panel = (changes: Partial<BetaReadOriginal> = {}) =>
  <BetaReadOriginalComparison projectId="p" original={{ ...original, ...changes }} />;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("按需比较交付快照与现稿，刷新失败不保留旧差异也不判为一致", async () => {
  request.mockResolvedValueOnce(diff).mockRejectedValueOnce(new Error("原章不可用"))
    .mockResolvedValueOnce({ ...diff, to: { ...diff.to, contentSha256: "old" },
      stats: { ...diff.stats, changed: 0, equal: 1 }, lines: [] });
  render(panel());
  expect(request).not.toHaveBeenCalled();
  click("与当前正文对比");
  expect((await screen.findByRole("list", { name: "正文差异" })).textContent).toMatch(/原文.*改稿/);
  expect(request).toHaveBeenCalledExactlyOnceWith("p", "ch", "v1", null);
  click("刷新对比");
  expect((await screen.findByRole("alert")).textContent).toContain("原章不可用");
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByText("内容一致")).toBeNull();
  click("重试对比");
  expect(await screen.findByText("内容一致")).toBeTruthy();
});

it.each([
  { from: { ...diff.from, contentSha256: "other" } },
  { from: { ...diff.from, revisionId: "other" } },
  { from: { ...diff.from, revisionNo: 9 } },
  { to: { ...diff.to, revisionId: "v2", revisionNo: 2 } },
])("拒绝不属于交付版本或现稿的对比结果", async mismatch => {
  request.mockResolvedValue({ ...diff, ...mismatch });
  render(panel());
  click("与当前正文对比");
  expect((await screen.findByRole("alert")).textContent).toContain("不匹配");
  expect(screen.queryByRole("list")).toBeNull();
});

it("切换同名章后不显示迟到的上一章结果", async () => {
  let finish!: (result: NovelRevisionDiff) => void;
  request.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(panel());
  click("与当前正文对比");
  view.rerender(panel({ chapterId: "other" }));
  await act(async () => finish(diff));
  expect(screen.queryByRole("region")).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
});

it("仅剩交付文件、正文失效或原章已合并删除时不请求现稿", () => {
  const view = render(panel({ readFrom: "export_file" }));
  expect(screen.getByText(/无法与当前正文逐行对比/)).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
  for (const changes of [{ content: null }, { chapterState: "deleted" }, { chapterState: "merged", mergedTargetChapterId: "other" }] as const) {
    view.rerender(panel(changes));
    expect(screen.queryByRole("button")).toBeNull();
  }
  expect(request).not.toHaveBeenCalled();
});
