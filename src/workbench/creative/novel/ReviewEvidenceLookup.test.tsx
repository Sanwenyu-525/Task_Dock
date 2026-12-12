/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { manuscriptObjectNavigation } from "../../useWorkspaceCreativeNavigation";
import { findReviewEvidence } from "./reviewEvidenceLocation";
import { issue } from "./reviewCliFixtures";
import { ReviewIssueDetail } from "./ReviewIssueDetail";
import { useManuscriptChapterEntry } from "./useManuscriptChapterEntry";

const get = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/bridge", () => ({ novelChapterGet: get }));
vi.mock("./ChapterBriefReferences", () => ({ ChapterBriefReferences: () => null }));
vi.mock("./ReviewIssueBetaReadSource", () => ({ ReviewIssueBetaReadSource: () => null }));
vi.mock("./ReviewIssueContinuitySource", () => ({ ReviewIssueContinuitySource: () => null }));

const evidence = "潮𠮷\n黎明";
const chapter = { id: "ch1", projectId: "p1", content: "🌫\r\n潮𠮷\r黎明。", contentSha256: "v1" };
const location = { projectId: "p1", chapterId: "ch1", contentHash: "v1", start: 3, end: 9 };
const origin = { moduleId: "review", issueId: "issue-1", evidenceLocation: location } as const;
const button = (name: string) => screen.getByRole("button", { name });
const lookup = () => fireEvent.click(button("在正文查找"));

function fixture() {
  return { projectId: "p1", issue: issue({ evidence }), history: [], hasManuscriptChapter: true,
    reveal: false as const, onRevealed: vi.fn(), navigateTo: vi.fn() };
}

beforeEach(() => { get.mockReset().mockResolvedValue({ chapter }); });
afterEach(cleanup);

it("字面匹配保留重叠、换行和 Unicode 字符，超出 200 处仍可前后翻页", () => {
  expect(findReviewEvidence("甲甲甲", "甲甲").matches.map(m => m.start)).toEqual([0, 1]);
  expect(findReviewEvidence("aXb", "a.b").matches).toHaveLength(0);
  expect(findReviewEvidence("空\n白", "  ").matches).toHaveLength(0);
  const before = "🌧".repeat(55), after = "𠮷".repeat(51);
  expect(findReviewEvidence(before + "潮\r\n水" + after, "潮\n水").matches).toEqual([{
    start: 110, end: 113, before: "🌧".repeat(38), after: "𠮷".repeat(38),
  }]);
  expect(findReviewEvidence("甲".repeat(20), "甲").next).toBeUndefined();
  let many = findReviewEvidence("甲".repeat(202), "甲甲");
  for (let i = 0; i < 10; i++) many = many.next!();
  expect(many.offset).toBe(200);
  expect(many.matches.map(match => match.start)).toEqual([200]);
  expect(many.next).toBeUndefined();
  expect(many.previous!().matches.at(-1)?.start).toBe(199);
});

it("只在点击时读取当前章节，唯一匹配只传版本和位置，原问题往返不携带一次性选区", async () => {
  const props = fixture();
  render(<ReviewIssueDetail {...props} />);
  expect(get).not.toHaveBeenCalled();
  lookup();
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({
    moduleId: "manuscript", chapterId: "ch1", returnTo: origin,
  }));
  expect(get).toHaveBeenCalledExactlyOnceWith("ch1");
  const go = vi.fn();
  const actions = manuscriptObjectNavigation("p1", { projectId: "p1", chapterId: "ch1", target: origin }, go);
  expect(actions.issueReturn?.target).toEqual(origin);
  actions.onOpenRevisions("ch1");
  actions.issueReturn?.onReturn();
  const back = { moduleId: "review", issueId: "issue-1" };
  expect(go.mock.calls).toEqual([[{ moduleId: "revisions", chapterId: "ch1", returnTo: back }], [back]]);
});

it("正文内定位只替换返回问题，同章版本页沿用该问题，换章不继承", () => {
  const go = vi.fn(), setOrigin = vi.fn();
  const source = { projectId: "p1", chapterId: "ch1", target: origin };
  manuscriptObjectNavigation("p1", source, go, setOrigin).onLocateReviewIssue?.("ch1", "issue-2");
  expect(go).not.toHaveBeenCalled();
  const target = { moduleId: "review", issueId: "issue-2" };
  expect(setOrigin).toHaveBeenCalledExactlyOnceWith({ projectId: "p1", chapterId: "ch1", target });
  const actions = manuscriptObjectNavigation("p1", setOrigin.mock.calls[0][0], go);
  actions.onOpenRevisions("ch1");
  actions.onOpenRevisions("ch2");
  expect(go.mock.calls).toEqual([[{ moduleId: "revisions", chapterId: "ch1", returnTo: target }],
    [{ moduleId: "revisions", chapterId: "ch2" }]]);
});

it("重复原句先选择上下文，翻到第二页仍按全章偏移定位", async () => {
  const props = fixture();
  const text = Array.from({ length: 22 }, (_, i) => `场景${i + 1}：${evidence}`).join("\n");
  get.mockResolvedValueOnce({ chapter: { ...chapter, content: text } });
  render(<ReviewIssueDetail {...props} />);
  lookup();
  await screen.findByRole("group", { name: "证据匹配位置" });
  expect(props.navigateTo).not.toHaveBeenCalled();
  expect(screen.getAllByRole("button", { name: /定位第/ })).toHaveLength(20);
  fireEvent.click(button("下一页"));
  expect(screen.getAllByRole("button", { name: /定位第/ })).toHaveLength(2);
  expect(button("定位第 22 处").textContent).toContain("场景22");
  fireEvent.click(button("定位第 22 处"));
  expect(props.navigateTo.mock.calls[0][0].returnTo.evidenceLocation.start).toBe(text.lastIndexOf(evidence));
});

it("原句已改写时留在当前问题，重查才使用新稿", async () => {
  const props = fixture();
  get.mockResolvedValueOnce({ chapter: { ...chapter, content: "已改写" } });
  render(<ReviewIssueDetail {...props} />);
  lookup();
  await screen.findByText(/未找到这段证据/);
  expect(props.navigateTo).not.toHaveBeenCalled();
  lookup();
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledOnce());
});

it.each([{ projectId: "other" }, { id: "other" }, { contentSha256: "" }])("不使用越界或无版本的原文 %#", async patch => {
  const props = fixture();
  get.mockResolvedValueOnce({ chapter: { ...chapter, ...patch } });
  render(<ReviewIssueDetail {...props} />);
  lookup();
  await screen.findByRole("alert");
  expect(props.navigateTo).not.toHaveBeenCalled();
});

it("换问题时忽略迟到响应，已失联章节和其他项目均不提供查找", async () => {
  const props = fixture();
  let resolve!: (value: unknown) => void;
  get.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const view = render(<ReviewIssueDetail {...props} />);
  lookup();
  view.rerender(<ReviewIssueDetail {...props} issue={issue({ id: "another", evidence })} />);
  await act(async () => resolve({ chapter }));
  expect(props.navigateTo).not.toHaveBeenCalled();
  view.rerender(<ReviewIssueDetail {...props} hasManuscriptChapter={false} />);
  expect(screen.queryByRole("button", { name: "在正文查找" })).toBeNull();
  view.rerender(<ReviewIssueDetail {...props} projectId="other" />);
  expect(screen.queryByRole("button", { name: "在正文查找" })).toBeNull();
});

it("定位途中章节被移除时返回原问题，不打开第一章或同名章", () => {
  const onReturn = vi.fn(), select = vi.fn(), onNotice = vi.fn();
  const { result } = renderHook(() => useManuscriptChapterEntry("p1", {
    initialChapterId: "ch1", onNotice, issueReturn: { chapterId: "ch1", target: origin, onReturn },
  }));
  result.current.selectFromDirectory([{ id: "other", title: "B 第一章", projectId: "p1",
    volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" }], null, select);
  expect(select).not.toHaveBeenCalled();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已返回审校问题"));
});
