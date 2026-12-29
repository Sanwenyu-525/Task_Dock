/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  resolveMock.mockRejectedValue(new Error("旧入口缺少修订与版本证据"));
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

it("审校页保留证据、关联草稿与真实状态，只导航到精确意见，不直接写复核通过", async () => {
  const onOpenReviewIssue = vi.fn();
  const onClose = vi.fn();
  const { onNotice } = openDialog({ onOpenReviewIssue, onClose });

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

  expect(screen.getByText(/草稿套用不等于复核通过/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  const jump = screen.getByRole("button", { name: "前往审校问题" });
  fireEvent.click(jump); fireEvent.click(jump);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(onOpenReviewIssue).toHaveBeenCalledExactlyOnceWith("i1");
  expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(onOpenReviewIssue.mock.invocationCallOrder[0]);
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(resolveMock).not.toHaveBeenCalled();
  expect(pushMock).not.toHaveBeenCalled();
  expect(onNotice).not.toHaveBeenCalled();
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

it("历史 fixed 状态与已套用稿独立展示，可回查真实意见但不表示手机草稿已复核", async () => {
  const onOpenReviewIssue = vi.fn();
  draftsMock.mockResolvedValueOnce([draft({ status: "applied", reviewIssueIds: ["i2"] })]);
  openDialog({ onOpenReviewIssue });
  await screen.findByText(/已同步设备 1 台/);
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));

  fireEvent.click(screen.getByRole("button", { name: /已关闭/ }));
  const resolvedCard = await screen.findByText("已关闭的措辞问题");
  fireEvent.click(resolvedCard.closest(".nmc-issue-head") as HTMLElement);

  expect(await screen.findByText(/当前问题状态：已修复（只读展示）/)).toBeTruthy();
  expect(await screen.findByText("已套用")).toBeTruthy();
  expect(screen.getByText(/草稿收件箱的处理历史/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  expect(screen.queryByText(/手机草稿已复核/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "前往审校问题" }));
  expect(onOpenReviewIssue).toHaveBeenCalledExactlyOnceWith("i2");
  expect(resolveMock).not.toHaveBeenCalled();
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

it("无审校导航宿主时只保留查看与准确引导，不提供伪关闭入口", async () => {
  openDialog();
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));
  expect(screen.getByText(/请在审校问题中使用「修订与人工复核」/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "前往审校问题" })).toBeNull();
  expect(screen.queryByRole("button", { name: /复核通过并关闭/ })).toBeNull();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(resolveMock).not.toHaveBeenCalled();
  expect(pushMock).not.toHaveBeenCalled();
});

it("关闭重开及切项目时，即使意见ID一样也不能显示上一会话迟到的手机草稿", async () => {
  const a = companionState();
  const b = companionState({ projectId: "p2", projectName: "另一合成书", reviewIssues: [
    issue({ projectId: "p2", title: "另一项目同ID意见" }),
  ] });
  let finishOld!: (rows: NovelReviewMobileDraft[]) => void;
  draftsMock.mockReturnValueOnce(new Promise<NovelReviewMobileDraft[]>(resolve => { finishOld = resolve; }))
    .mockResolvedValueOnce([draft({ id: "d2", proposedTitle: "新项目的真实草稿" })]);
  getMock.mockImplementation(async id => id === "p1" ? a : b);
  const onClose = vi.fn(), onOpenReviewIssue = vi.fn();
  const dialog = (projectId: string, open = true) => <NovelMobileCompanionDialog open={open}
    projectId={projectId} onClose={onClose} onOpenReviewIssue={onOpenReviewIssue} />;
  const view = render(dialog("p1"));
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));
  await waitFor(() => expect(draftsMock).toHaveBeenCalledWith("p1", "i1"));
  view.rerender(dialog("p1", false));
  expect(screen.queryByRole("dialog")).toBeNull();
  view.rerender(dialog("p2"));
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /另一项目同ID意见/ }));
  await screen.findByText("新项目的真实草稿");
  await act(async () => finishOld([draft({ proposedTitle: "旧项目迟到草稿" })]));
  expect(screen.queryByText("旧项目迟到草稿")).toBeNull();
  expect(screen.getByText("新项目的真实草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "前往审校问题" }));
  expect(onOpenReviewIssue).toHaveBeenCalledExactlyOnceWith("i1");
  expect(resolveMock).not.toHaveBeenCalled();
});

it.each([
  { name: "wrong-project", wrong: companionState({ projectId: "other" }) },
  { name: "foreign-issue", wrong: companionState({ reviewIssues: [issue({ projectId: "other" })] }) },
])("跨项目审校响应（$name）不可展示或跳转，重读真实响应后才恢复入口", async ({ wrong }) => {
  getMock.mockResolvedValueOnce(wrong);
  const onOpenReviewIssue = vi.fn();
  openDialog({ onOpenReviewIssue });
  expect((await screen.findByRole("alert")).textContent).toContain("当前项目不一致");
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  expect(screen.queryByRole("button", { name: /灯塔位置前后不一致/ })).toBeNull();
  expect(screen.queryByRole("button", { name: "前往审校问题" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));
  expect(screen.getByRole("button", { name: "前往审校问题" })).toBeTruthy();
  expect(onOpenReviewIssue).not.toHaveBeenCalled();
});

it("无对应意见ID的草稿不是本意见的收件箱证据，读取失败后可重试", async () => {
  draftsMock.mockResolvedValueOnce([draft({ reviewIssueIds: ["another-issue"], proposedTitle: "无关草稿" })]);
  openDialog();
  fireEvent.click(screen.getByRole("tab", { name: /手机审校/ }));
  fireEvent.click(await screen.findByRole("button", { name: /灯塔位置前后不一致/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("草稿与这条审校意见不一致");
  expect(screen.queryByText("无关草稿")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("第一章 雾里的灯塔（修改稿）")).toBeTruthy();
  expect(resolveMock).not.toHaveBeenCalled();
});
