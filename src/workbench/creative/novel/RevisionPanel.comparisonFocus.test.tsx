/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";
import { props, round, snapshotOf } from "./reviewCliFixtures";
import { RevisionChapterDirectory } from "./RevisionChapterDirectory";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionGet: vi.fn(), novelManuscriptRevisionDiff: vi.fn(),
  novelManuscriptRevisionCreate: vi.fn(), novelManuscriptRevisionRestore: vi.fn(), novelManuscriptRevisionDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
import { RevisionPanel } from "./RevisionPanel";

const volumes = [{ id: "v", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: "t", updatedAt: "t" }];
const chapters = Array.from({ length: 5003 }, (_, index) => ({
  id: `ch${index}`, projectId: "p1", volumeId: "v", title: index === 5002 ? "第二章 退潮" : `第 ${index + 1} 章 片段`,
  wordCount: 20, sortOrder: index, createdAt: "t", updatedAt: "t",
}));
const comparison = {
  from: { revisionId: "before", revisionNo: 1, label: "修订前", wordCount: 20 },
  to: { revisionId: "after", revisionNo: 2, label: "复核时", wordCount: 20 },
  stats: { equal: 0, added: 0, removed: 0, changed: 1 },
  lines: [{ kind: "changed", oldLine: 1, newLine: 1, oldText: "今晨离港", newText: "昨夜离港" }],
};
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
const scrollIntoView = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;
  api.novelVolumeList.mockResolvedValue({ volumes });
  api.novelChapterList.mockImplementation(async (_project: string, page: { offset: number; limit: number }) => ({
    chapters: chapters.slice(page.offset, page.offset + page.limit), truncated: page.offset + page.limit < chapters.length,
    ...(page.offset === 0 ? { volumes, pageTokens: ["p1", "p2", "p3", "p4", "p5"] } : {}),
  }));
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], []));
  api.novelManuscriptRevisionList.mockImplementation(async (_project: string, chapterId: string) => ({
    ...revisionListFixture(), chapter: { ...revisionListFixture().chapter, ...chapters.find(chapter => chapter.id === chapterId) },
    revisions: [revisionFixture({ id: "after", chapterId, revisionNo: 2 }), revisionFixture({ id: "before", chapterId, revisionNo: 1 })],
  }));
});
afterEach(() => {
  cleanup(); vi.restoreAllMocks();
  if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("末位同名章等目标差异返回后才一次性定位，不在加载态消费对焦", async () => {
  let resolve!: (value: typeof comparison) => void;
  api.novelManuscriptRevisionDiff.mockImplementation(async (_project, _chapter, _before, after) => after === "after"
    ? new Promise<typeof comparison>(done => { resolve = done; }) : comparison);
  const p = props({ onNavigationConsumed: vi.fn() });
  const navigationRequest = { id: "tail-comparison", createdAt: Date.now(), target: {
    moduleId: "revisions" as const, chapterId: "ch5002", comparison: { beforeId: "before", afterId: "after" },
    returnTo: { moduleId: "review" as const, issueId: "original-issue" },
  } };
  const view = render(<RevisionPanel {...p} navigationRequest={navigationRequest} />);
  await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenLastCalledWith("p1", "ch5002", "before", "after"));
  expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("tail-comparison");
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(screen.getByRole("region", { name: "版本对比" }));
  await act(async () => resolve(comparison));
  const section = screen.getByRole("region", { name: "版本对比" });
  expect(document.activeElement).toBe(section);
  expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "start", inline: "nearest", behavior: "instant" });
  expect(scrollIntoView.mock.contexts[0]).toBe(section);
  expect(screen.getByRole("button", { name: "第二章 退潮" }).getAttribute("aria-current")).toBe("true");
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  expect(document.querySelectorAll(".novel-rev-chapter-row").length).toBeLessThanOrEqual(100);
  view.rerender(<RevisionPanel {...p} navigationRequest={navigationRequest} />);
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "第 2 版快照" }));
  expect(scrollIntoView).toHaveBeenCalledTimes(1);
});

it("目录异步翻到末页只滚自身列表，单列布局也不拉回外层页面或抢差异焦点", async () => {
  const directoryProps = { projectId: "p1", chapters, volumes, onSelect: vi.fn(), query: "", onQuery: vi.fn(),
    collapsedVolumes: new Set<string>(), setCollapsedVolumes: vi.fn(), issueCounts: new Map<string, number>() };
  const view = render(<div data-testid="page"><RevisionChapterDirectory {...directoryProps} chapterId="ch0" />
    <section tabIndex={-1} aria-label="版本对比" /></div>);
  const page = screen.getByTestId("page");
  const body = document.querySelector<HTMLElement>(".novel-rev-tree-body")!;
  page.scrollTop = 800; body.scrollTop = 10;
  Object.defineProperty(body, "clientHeight", { configurable: true, value: 200 });
  vi.spyOn(body, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 300 } as DOMRect);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    return { top: this.classList.contains("is-selected") ? 600 : 0, bottom: this.classList.contains("is-selected") ? 630 : 0 } as DOMRect;
  });
  // 模拟浏览器原生 scrollIntoView 的祖先滚动副作用；原实现会把 page 拉回目录。
  scrollIntoView.mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("novel-rev-chapter-row")) page.scrollTop = 0;
  });
  act(() => screen.getByRole<HTMLElement>("region", { name: "版本对比" }).focus());
  view.rerender(<div data-testid="page"><RevisionChapterDirectory {...directoryProps} chapterId="ch5002" />
    <section tabIndex={-1} aria-label="版本对比" /></div>);
  await screen.findByRole("button", { name: "第二章 退潮" });
  expect(screen.getByText("第 51 / 51 页")).toBeTruthy();
  expect(scrollIntoView).not.toHaveBeenCalled();
  expect(body.scrollTop).toBe(340);
  expect(page.scrollTop).toBe(800);
  expect(document.activeElement).toBe(screen.getByRole("region", { name: "版本对比" }));
});
