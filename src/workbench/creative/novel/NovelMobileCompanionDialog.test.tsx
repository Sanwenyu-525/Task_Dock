/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NovelMobileCompanionDialog } from "./NovelMobileCompanionDialog";
import type {
  NovelCompanionReviewIssue,
  NovelMobileCompanionState,
  NovelReviewMobileDraft,
} from "../../../lib/bridge";

const getMock = vi.fn();
const pushMock = vi.fn();
const resolveMock = vi.fn();
const draftsMock = vi.fn();

vi.mock("../../../lib/bridge", () => ({
  novelMobileCompanionGet: (...args: unknown[]) => getMock(...args),
  novelMobileCompanionPush: (...args: unknown[]) => pushMock(...args),
  novelMobileReviewResolve: (...args: unknown[]) => resolveMock(...args),
  novelReviewIssueMobileDrafts: (...args: unknown[]) => draftsMock(...args),
}));

const NOW = Date.UTC(2026, 11, 23, 12, 0, 0);

function issue(overrides: Partial<NovelCompanionReviewIssue> = {}): NovelCompanionReviewIssue {
  return {
    id: "i1",
    projectId: "p1",
    chapterId: "ch1",
    chapterTitle: "第一章 雾里的灯塔",
    issueType: "continuity",
    type: "continuity",
    severity: "high",
    title: "灯塔位置前后不一致",
    description: "前文说灯塔在北岸，后文又写在东侧。",
    evidence: "灯塔立在北堤东侧的礁石上。",
    suggestedAction: "统一为北堤东侧。",
    status: "open",
    paragraphIndex: 2,
    updatedAt: NOW,
    source: "rule",
    ...overrides,
  };
}

function draft(overrides: Partial<NovelReviewMobileDraft> = {}): NovelReviewMobileDraft {
  return {
    id: "d1",
    chapterId: "ch1",
    proposedTitle: "第一章 雾里的灯塔（修改稿）",
    wordCount: 1280,
    sentAt: NOW - 60_000,
    status: "pending",
    merged: false,
    resolvedAt: null,
    reviewIssueIds: ["i1"],
    ...overrides,
  };
}

function companionState(
  overrides: Partial<NovelMobileCompanionState> = {},
): NovelMobileCompanionState {
  return {
    projectId: "p1",
    projectName: "雾港纪事",
    pushedAt: NOW - 3_600_000,
    generatedAt: NOW - 3_600_000,
    counts: { characters: 2, locations: 1, worldview: 1, timeline: 1, reviewIssues: 2 },
    changes: ["新增人物：林夏", "地点：旧码头 已更新摘要"],
    settings: {
      characters: [
        {
          id: "c1",
          name: "老周",
          aliases: "守塔人",
          faction: "灯塔值守",
          intro: "在北堤守塔多年的老人。",
          personality: "",
          background: "",
          motivation: "",
          status: "",
          notes: "",
          chapterIds: ["ch1"],
          relations: [],
        },
      ],
      locations: [
        { id: "l1", name: "旧码头", kind: "地点", description: "退潮后露出的旧码头。", chapterIds: ["ch1"] },
      ],
      worldview: [
        { id: "w1", name: "北堤", kind: "世界观", description: "港口北侧的长堤。", chapterIds: ["ch1"] },
      ],
      timeline: [
        { id: "t1", title: "退潮", summary: "潮汐退去，航线显露。", timeLabel: "秋", chapterIds: ["ch1"] },
      ],
      chapterCast: {},
    },
    reviewIssues: [
      issue(),
      issue({ id: "i2", title: "已关闭的措辞问题", status: "fixed", type: "issue", issueType: "language" }),
    ],
    syncedDevices: 1,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  getMock.mockResolvedValue(companionState());
  pushMock.mockResolvedValue({
    generatedAt: NOW,
    pushedAt: NOW,
    counts: { characters: 2, locations: 1, worldview: 1, timeline: 1, reviewIssues: 2 },
    changes: ["新增人物：林夏"],
  });
  resolveMock.mockResolvedValue({ issueId: "i1", status: "fixed", pushedAt: NOW, changes: [] });
  draftsMock.mockResolvedValue([draft()]);
});

afterEach(cleanup);

function openDialog(props: Partial<Parameters<typeof NovelMobileCompanionDialog>[0]> = {}) {
  const onNotice = vi.fn();
  render(
    <NovelMobileCompanionDialog
      open
      projectId="p1"
      onClose={vi.fn()}
      onNotice={onNotice}
      {...props}
    />,
  );
  return { onNotice };
}

it("展示同步状态、分类计数、更新内容与电脑端只读来源", async () => {
  openDialog();

  expect(await screen.findByText(/已同步设备 1 台/)).toBeTruthy();
  expect(screen.getByText("新增人物：林夏")).toBeTruthy();
  expect(screen.getByText("地点：旧码头 已更新摘要")).toBeTruthy();
  expect(screen.getByText("老周")).toBeTruthy();
  expect(screen.getByText(/手机端快照为只读/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: /地点/ }));
  expect(await screen.findByText("旧码头")).toBeTruthy();
  expect(screen.getByText("退潮后露出的旧码头。")).toBeTruthy();
});

it("未推送或未配对时给出友好空态，且不伪造同步时间", async () => {
  getMock.mockResolvedValue(
    companionState({ pushedAt: null, generatedAt: null, syncedDevices: 0, changes: [] }),
  );
  openDialog();

  expect(await screen.findByText("还没有推送过手机设定快照")).toBeTruthy();
  expect(screen.getByText(/尚未配对手机设备/)).toBeTruthy();
  expect(screen.getByText(/尚未产生推送记录/)).toBeTruthy();
});

it("点击立即更新快照调用 push，成功后刷新并提示", async () => {
  const { onNotice } = openDialog();

  fireEvent.click(await screen.findByRole("button", { name: /立即更新手机快照/ }));

  await waitFor(() => expect(pushMock).toHaveBeenCalledWith("p1"));
  expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("手机快照已更新"));
  // 打开时一次、推送成功后静默刷新一次。
  expect(getMock).toHaveBeenCalledTimes(2);
});

it("加载失败可重试", async () => {
  getMock.mockRejectedValueOnce(new Error("网络断开"));
  openDialog();

  expect(await screen.findByText(/读取手机伴侣数据失败/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(getMock).toHaveBeenCalledTimes(2));
});

it("审校页按状态筛选，展开查看证据与手机草稿，并二次确认关闭", async () => {
  const { onNotice } = openDialog();

  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  expect(await screen.findByText("灯塔位置前后不一致")).toBeTruthy();
  expect(screen.getByText("连续性发现")).toBeTruthy();
  expect(screen.getByText("较高")).toBeTruthy();

  // 展开待处理问题
  fireEvent.click(screen.getByRole("button", { name: /灯塔位置前后不一致/ }));
  expect(await screen.findByText("灯塔立在北堤东侧的礁石上。")).toBeTruthy();
  expect(screen.getByText("统一为北堤东侧。")).toBeTruthy();

  // 关联手机草稿
  expect(await screen.findByText("第一章 雾里的灯塔（修改稿）")).toBeTruthy();
  expect(screen.getByText(/1280 字/)).toBeTruthy();
  expect(screen.getByText(/已关联当前意见/)).toBeTruthy();
  expect(screen.getByText(/可在「待接收草稿」收件箱查看完整正文/)).toBeTruthy();

  // 二次确认
  fireEvent.click(screen.getByRole("button", { name: /复核通过并关闭/ }));
  expect(await screen.findByText("复核通过并关闭这条意见？")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "确认关闭" }));

  await waitFor(() =>
    expect(resolveMock).toHaveBeenCalledWith("p1", "i1", undefined),
  );
  expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已关闭"));
});

it("传入收件箱跳转时，草稿提供「在收件箱查看」按钮", async () => {
  const onOpenInbox = vi.fn();
  openDialog({ onOpenInbox });

  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));

  const jump = await screen.findByRole("button", { name: "在收件箱查看" });
  fireEvent.click(jump);
  expect(onOpenInbox).toHaveBeenCalledTimes(1);
});

it("已关闭问题只读展示，复核按钮禁用", async () => {
  openDialog();
  await screen.findByText(/已同步设备 1 台/);
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));

  fireEvent.click(screen.getByRole("button", { name: /已解决/ }));
  const resolvedCard = await screen.findByText("已关闭的措辞问题");
  fireEvent.click(resolvedCard.closest(".nmc-issue-head") as HTMLElement);

  expect(await screen.findByText(/这条意见已关闭/)).toBeTruthy();
  const disabledClose = screen.getByRole("button", { name: "复核通过并关闭" }) as HTMLButtonElement;
  expect(disabledClose.disabled).toBe(true);
});

it("草稿读取失败时可重试且不影响问题详情", async () => {
  draftsMock.mockRejectedValueOnce(new Error("draft boom"));
  openDialog();
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));

  expect(await screen.findByText(/关联草稿读取失败/)).toBeTruthy();
  draftsMock.mockResolvedValueOnce([draft()]);
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("第一章 雾里的灯塔（修改稿）")).toBeTruthy();
});

it("确认框取消不会调用 resolve", async () => {
  openDialog();
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));
  fireEvent.click(screen.getByRole("button", { name: /复核通过并关闭/ }));
  const dialog = await screen.findByRole("dialog", { name: "复核通过并关闭这条意见？" });
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(screen.queryByText("复核通过并关闭这条意见？")).toBeNull());
  expect(resolveMock).not.toHaveBeenCalled();
});
