/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewIssueMobileDrafts } from "./ReviewIssueMobileDrafts";
import type { NovelReviewMobileDraft } from "../../../lib/bridge";
import type { NovelReviewIssue } from "./revisionsReview";

const draftsMock = vi.fn();
const resolveMock = vi.fn();

vi.mock("../../../lib/bridge", () => ({
  novelReviewIssueMobileDrafts: (...args: unknown[]) => draftsMock(...args),
  novelMobileReviewResolve: (...args: unknown[]) => resolveMock(...args),
}));

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);

function issue(status: NovelReviewIssue["status"] = "open"): NovelReviewIssue {
  return {
    id: "i1",
    projectId: "p1",
    roundId: "r1",
    roundName: "第一轮",
    issueType: "continuity",
    severity: "high",
    title: "灯塔位置不一致",
    description: "",
    status,
    chapterId: "ch1",
    chapterTitle: "第一章",
    sceneId: null,
    sceneTitle: "",
    revisionId: null,
    revisionNo: null,
    locationState: "current",
    evidence: "灯塔在东侧",
    suggestedAction: "",
    source: "rule",
    sourceDetail: "",
    createdAt: "",
    updatedAt: "",
  };
}

function draft(): NovelReviewMobileDraft {
  return {
    id: "d1",
    chapterId: "ch1",
    proposedTitle: "第一章 修改稿",
    wordCount: 980,
    sentAt: NOW - 120_000,
    status: "pending",
    merged: false,
    resolvedAt: null,
    reviewIssueIds: ["i1"],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  draftsMock.mockResolvedValue([draft()]);
  resolveMock.mockResolvedValue({ issueId: "i1", status: "fixed", pushedAt: NOW, changes: [] });
});

afterEach(cleanup);

it("展示实际关联手机草稿和待接收状态，不提供旧无证据关闭动作", async () => {
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);
  expect(await screen.findByRole("region", { name: "关联手机草稿" })).toBeTruthy();
  expect(await screen.findByText("第一章 修改稿")).toBeTruthy();
  expect(screen.getByText("待接收")).toBeTruthy();
  expect(screen.getByText(/980 字/)).toBeTruthy();
  expect(screen.getByText(/已关联当前意见/)).toBeTruthy();
  expect(screen.getByText(/使用下方「修订与人工复核」核对实际正文版本/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /复核通过并关闭|确认关闭/ })).toBeNull();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("已套用或合并草稿以及已修复状态不是人工复核通过证明", async () => {
  draftsMock.mockResolvedValue([{ ...draft(), status: "applied", merged: true }]);
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue("fixed")} />);
  expect(await screen.findByText("已套用")).toBeTruthy();
  expect(screen.getByText("草稿已合并")).toBeTruthy();
  expect(screen.getByText(/问题状态：已修复/)).toBeTruthy();
  expect(screen.getByText(/不能替代人工复核凭证/)).toBeTruthy();
  expect(screen.queryByText(/该问题已复核关闭/)).toBeNull();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("草稿为空时明确展示真实空态，仍不提供关闭操作", async () => {
  draftsMock.mockResolvedValue([]);
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);
  expect(await screen.findByText(/还没有手机回传草稿/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("草稿读取失败可重试", async () => {
  draftsMock.mockRejectedValueOnce(new Error("boom"));
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);
  expect(await screen.findByText(/关联草稿读取失败/)).toBeTruthy();
  draftsMock.mockResolvedValueOnce([draft()]);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("第一章 修改稿")).toBeTruthy();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("归档可看历史，不提供复核关闭按钮", async () => {
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} archived />);
  expect(await screen.findByText(/项目已归档/)).toBeTruthy();
  expect(await screen.findByText("第一章 修改稿")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("切换审校问题后旧草稿结果不可覆盖当前问题或形成错误关联", async () => {
  let resolve!: (rows: NovelReviewMobileDraft[]) => void;
  draftsMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const { rerender } = render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);
  draftsMock.mockResolvedValueOnce([{ ...draft(), id: "new-draft", proposedTitle: "新问题草稿", reviewIssueIds: ["i2"] }]);
  rerender(<ReviewIssueMobileDrafts projectId="p1" issue={{ ...issue(), id: "i2" }} />);
  await screen.findByText("新问题草稿");
  await act(async () => resolve([draft()]));
  expect(screen.queryByText("第一章 修改稿")).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});

it("错误归属的非空草稿列表不是无草稿或可复核证据", async () => {
  draftsMock.mockResolvedValue([{ ...draft(), reviewIssueIds: ["elsewhere"] }]);
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("草稿来源与当前意见不一致"));
  expect(screen.queryByText("第一章 修改稿")).toBeNull();
  expect(screen.queryByText(/还没有手机回传草稿/)).toBeNull();
  expect(resolveMock).not.toHaveBeenCalled();
});
