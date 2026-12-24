/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

it("展示关联手机草稿，确认后调用 resolve 并通知父级刷新", async () => {
  const onResolved = vi.fn();
  const onNotice = vi.fn();
  render(
    <ReviewIssueMobileDrafts
      projectId="p1"
      issue={issue()}
      onNotice={onNotice}
      onResolved={onResolved}
    />,
  );

  expect(await screen.findByText("手机修改草稿 · 待复核")).toBeTruthy();
  expect(await screen.findByText("第一章 修改稿")).toBeTruthy();
  expect(screen.getByText(/980 字/)).toBeTruthy();
  expect(screen.getByText(/已关联当前意见/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: /复核通过并关闭/ }));
  const confirm = await screen.findByRole("dialog", { name: "复核通过并关闭这条意见？" });
  fireEvent.click(within(confirm).getByRole("button", { name: "确认关闭" }));

  await waitFor(() => expect(resolveMock).toHaveBeenCalledWith("p1", "i1", undefined));
  expect(onResolved).toHaveBeenCalledTimes(1);
  expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已关闭"));
});

it("已修复问题显示已解决且关闭按钮禁用", async () => {
  draftsMock.mockResolvedValue([]);
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue("fixed")} />);

  expect(await screen.findByText(/该问题已复核关闭/)).toBeTruthy();
  const button = screen.getByRole("button", { name: "复核通过并关闭" }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(resolveMock).not.toHaveBeenCalled();
});

it("草稿为空时给出说明，不显示关闭确认", async () => {
  draftsMock.mockResolvedValue([]);
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);

  expect(await screen.findByText(/还没有手机回传草稿/)).toBeTruthy();
  expect(screen.getByRole("button", { name: /复核通过并关闭/ })).toBeTruthy();
});

it("草稿读取失败可重试", async () => {
  draftsMock.mockRejectedValueOnce(new Error("boom"));
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} />);

  expect(await screen.findByText(/关联草稿读取失败/)).toBeTruthy();
  draftsMock.mockResolvedValueOnce([draft()]);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("第一章 修改稿")).toBeTruthy();
});

it("归档项目禁用复核按钮", async () => {
  render(<ReviewIssueMobileDrafts projectId="p1" issue={issue()} archived />);
  const button = (await screen.findByRole("button", { name: /复核通过并关闭/ })) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});
