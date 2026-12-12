/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeNavigationRequest, ManuscriptReturnTarget } from "../types";
import { revisionListFixture } from "./revisionCliFixtures";
import { props, snapshotOf } from "./reviewCliFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(), novelManuscriptRevisionGet: vi.fn(),
  novelManuscriptRevisionDiff: vi.fn(), novelManuscriptRevisionCreate: vi.fn(),
  novelManuscriptRevisionRestore: vi.fn(), novelManuscriptRevisionDelete: vi.fn(),
  novelManuscriptRevisionPreview: vi.fn(),
}));
vi.mock("./ipc", () => api);

import { RevisionPanel } from "./RevisionPanel";
import { useProjectManuscriptIssueReturn } from "./useRevisionChapterNavigation";

const issue: ManuscriptReturnTarget = { moduleId: "review", issueId: "issue-original" };
const finding: ManuscriptReturnTarget = { moduleId: "continuity", findingId: "finding-original" };
function request(returnTo?: ManuscriptReturnTarget, id = "from-manuscript"): CreativeNavigationRequest {
  return { id, createdAt: Date.now(), target: { moduleId: "revisions", chapterId: "ch2", ...(returnTo ? { returnTo } : {}) } };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockImplementation(async (projectId: string) => ({
    chapters: ["ch1", "ch2"].map((id, sortOrder) => ({ id, projectId, title: id === "ch1" ? "第一章" : "第二章",
      volumeId: null, wordCount: 4, sortOrder, createdAt: "2026-12-07", updatedAt: "2026-12-07" })),
  }));
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
  api.novelManuscriptRevisionList.mockImplementation(async (_projectId: string, id: string) => ({
    chapter: { ...revisionListFixture().chapter, id, title: id === "ch1" ? "第一章" : "第二章" }, revisions: [],
  }));
});
afterEach(cleanup);

it.each([issue, finding])("查阅同章版本后仍携带原问题返回正文：$moduleId", async (returnTo) => {
  const navigateTo = vi.fn(), openManuscriptChapter = vi.fn();
  render(<RevisionPanel {...props({ navigateTo })} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(returnTo)} />);
  fireEvent.click(await screen.findByRole("button", { name: "回正文" }));
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: "ch2", returnTo });
  expect(openManuscriptChapter).not.toHaveBeenCalled();
});

it("主动换章后丢弃原问题，切回原章也不恢复旧入口", async () => {
  const navigateTo = vi.fn(), openManuscriptChapter = vi.fn();
  render(<RevisionPanel {...props({ navigateTo })} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(issue)} />);
  await screen.findByRole("button", { name: "回正文" });
  fireEvent.click(screen.getByRole("button", { name: "第一章" }));
  fireEvent.click(screen.getByRole("button", { name: "第二章" }));
  fireEvent.click(screen.getByRole("button", { name: "回正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("ch2");
  expect(navigateTo).not.toHaveBeenCalled();
});

it.each([
  ["返回叙事呈现", { moduleId: "timeline", eventId: "event", presentationId: "presentation", returnTo: finding }],
  ["返回弧光节点", { moduleId: "characterArcs", arcId: "arc", nodeId: "node", fromChapterId: "ch2" }],
  ["返回大纲节点", { moduleId: "storyPlanning", outlineNodeId: "outline-2" }],
] as const)("%s：可从版本页直接返回或经原章再返回；换章后撤去入口", async (label, target) => {
  const navigateTo = vi.fn();
  render(<RevisionPanel {...props({ navigateTo })} openManuscriptChapter={vi.fn()} navigationRequest={request(target)} />);
  fireEvent.click(await screen.findByRole("button", { name: label }));
  expect(navigateTo).toHaveBeenLastCalledWith(target);
  fireEvent.click(screen.getByRole("button", { name: "回正文" }));
  expect(navigateTo).toHaveBeenLastCalledWith({ moduleId: "manuscript", chapterId: "ch2", returnTo: target });
  fireEvent.click(screen.getByRole("button", { name: "第一章" }));
  expect(screen.queryByRole("button", { name: label })).toBeNull();
});

it("离开修订后从普通入口重开，不沿用原问题上下文", async () => {
  const navigateTo = vi.fn(), openManuscriptChapter = vi.fn();
  const view = render(<RevisionPanel {...props({ navigateTo })} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(issue)} />);
  await screen.findByRole("button", { name: "回正文" });
  view.unmount();
  render(<RevisionPanel {...props({ navigateTo })} openManuscriptChapter={openManuscriptChapter} />);
  fireEvent.click(await screen.findByRole("button", { name: "回正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("ch1");
  expect(navigateTo).not.toHaveBeenCalled();
});

it("后发的普通定位请求清除同章的原问题", async () => {
  const navigateTo = vi.fn(), openManuscriptChapter = vi.fn(), onNavigationConsumed = vi.fn();
  const p = props({ navigateTo, onNavigationConsumed });
  const view = render(<RevisionPanel {...p} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(issue)} />);
  await screen.findByRole("button", { name: "回正文" });
  view.rerender(<RevisionPanel {...p} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(undefined, "ordinary-entry")} />);
  await waitFor(() => expect(onNavigationConsumed).toHaveBeenLastCalledWith("ordinary-entry"));
  fireEvent.click(screen.getByRole("button", { name: "回正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("ch2");
  expect(navigateTo).not.toHaveBeenCalled();
});

it("切换项目后即使章节 ID 相同也不沿用原问题", async () => {
  const navigateTo = vi.fn(), openManuscriptChapter = vi.fn();
  const p = props({ navigateTo });
  const view = render(<RevisionPanel {...p} openManuscriptChapter={openManuscriptChapter}
    navigationRequest={request(finding)} />);
  await screen.findByRole("button", { name: "回正文" });
  view.rerender(<RevisionPanel {...p} projectId="p2" openManuscriptChapter={openManuscriptChapter} />);
  fireEvent.click(await screen.findByRole("button", { name: "第二章" }));
  fireEvent.click(screen.getByRole("button", { name: "回正文" }));
  expect(openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("ch2");
  expect(navigateTo).not.toHaveBeenCalled();
});

it("壳层问题入口按项目清理，切回原项目也不复活旧入口", () => {
  const { result, rerender } = renderHook(({ projectId }) => useProjectManuscriptIssueReturn(projectId),
    { initialProps: { projectId: "p1" } });
  act(() => result.current[1]({ projectId: "p1", chapterId: "ch2", target: issue }));
  expect(result.current[0]?.target).toEqual(issue);
  rerender({ projectId: "p2" });
  expect(result.current[0]).toBeNull();
  rerender({ projectId: "p1" });
  expect(result.current[0]).toBeNull();
});
