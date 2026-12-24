/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NovelChapter, NovelDailyGoalState, NovelHandoffState } from "../lib/bridge";
import { useAgentOperationsStore } from "../store/useAgentOperationsStore";
import { __resetWindowHostForTests, setWindowHostRole } from "../lib/windowHost";

const api = vi.hoisted(() => ({
  novelVolumeList: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterGet: vi.fn(),
  novelChapterSave: vi.fn(),
  novelChapterSaveContent: vi.fn(),
  novelHandoffGet: vi.fn(),
  novelHandoffSaveComputer: vi.fn(),
  novelDailyGoalGet: vi.fn(),
  novelDailyGoalSet: vi.fn(),
  novelDailyGoalRecordDesktop: vi.fn(),
  saveGoal: vi.fn(),
}));

vi.mock("../lib/bridge", () => {
  Object.assign(api, {
    novelDraftInboxList: vi.fn(async () => ({ items: [] })),
    novelMobileCompanionGet: vi.fn(async () => null),
    novelMobileCompanionPush: vi.fn(async () => ({
      generatedAt: 0,
      pushedAt: 0,
      counts: { characters: 0, locations: 0, worldview: 0, timeline: 0, reviewIssues: 0 },
      changes: [],
    })),
    novelMobileReviewResolve: vi.fn(async () => ({ issueId: "", status: "fixed", pushedAt: 0, changes: [] })),
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
  });
  return api;
});

vi.mock("./creative/novel/chapterGoalIpc", () => ({ novelChapterGoalSave: api.saveGoal }));
vi.mock("./creative/novel/ChapterContextPanel", () => ({ ChapterContextPanel: () => null }));
vi.mock("./creative/novel/ChapterResearchPanel", () => ({
  ChapterResearchHistory: () => null,
  ChapterResearchPanel: () => null,
}));
vi.mock("./creative/novel/manuscriptRecoveryIpc", async () =>
  (await import("./creative/novel/manuscriptRecovery.testFixtures")).emptyManuscriptRecoveryApi,
);

import NovelManuscriptPanel from "./NovelManuscriptPanel";

const NOW = new Date(2026, 11, 24, 14, 25).getTime();
const volume = { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0, createdAt: "", updatedAt: "" };
const chapter: NovelChapter = {
  id: "c1",
  projectId: "p1",
  volumeId: "v1",
  title: "第一章",
  content: "初稿内容",
  wordCount: 4,
  targetWords: null,
  goalRevision: 0,
  sortOrder: 0,
  createdAt: "",
  updatedAt: "",
  contentSha256: "sha-first",
};

const handoff: NovelHandoffState = {
  projectId: "p1",
  computer: null,
  phone: {
    chapterId: "c1",
    chapterTitle: "第一章",
    paragraphIndex: 1,
    mode: "read",
    percent: 68,
    updatedAt: NOW,
  },
  chapterExists: true,
  chapters: [{ id: "c1", title: "第一章" }],
  syncedAt: NOW,
};

const dailyGoal: NovelDailyGoalState = {
  projectId: "p1",
  date: "2026-12-24",
  target: 1000,
  restDays: [0],
  isRestDay: false,
  todayWords: { computer: 420, phone: 230, total: 650 },
  achieved: false,
  remaining: 350,
  updatedAt: NOW,
};

beforeEach(() => {
  vi.clearAllMocks();
  setWindowHostRole("workbench");
  useAgentOperationsStore.setState({ recent: [] });
  localStorage.clear();

  api.novelVolumeList.mockResolvedValue({ volumes: [volume], truncated: false });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter], truncated: false });
  api.novelChapterGet.mockResolvedValue({ chapter });
  api.novelChapterSaveContent.mockImplementation(async (_id: string, content: string) => ({
    chapter: {
      ...chapter,
      content,
      wordCount: [...content].filter((char) => !/\s/.test(char)).length,
      contentSha256: `sha-${content}`,
      updatedAt: NOW,
    },
  }));
  api.novelHandoffGet.mockResolvedValue(handoff);
  api.novelHandoffSaveComputer.mockResolvedValue(handoff);
  api.novelDailyGoalGet.mockResolvedValue(dailyGoal);
  api.novelDailyGoalSet.mockResolvedValue(dailyGoal);
  api.novelDailyGoalRecordDesktop.mockResolvedValue({
    ...dailyGoal,
    todayWords: { computer: 422, phone: 230, total: 652 },
    remaining: 348,
  });
});

afterEach(() => {
  cleanup();
  __resetWindowHostForTests();
});

describe("NovelManuscriptPanel I/K integration", () => {
  it("loads handoff and daily goal, and locates the phone chapter without changing text", async () => {
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);

    const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    expect(await screen.findByRole("button", { name: "定位到该章" })).toBeTruthy();
    expect(screen.getByText(/手机上次读到/).textContent).toContain("68%");
    // 每日目标收进页脚图标入口：点开浮层才挂载完整卡片。
    const dailyEntry = await screen.findByRole("button", { name: /今日写作目标：已写 650 字/ });
    expect(document.querySelector(".novel-daily-goal-slot")).toBeNull();
    fireEvent.click(dailyEntry);
    expect(await screen.findByRole("dialog", { name: "今日写作目标" })).toBeTruthy();
    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("420 字");
    expect(screen.getByTestId("novel-daily-phone-words").textContent).toContain("230 字");
    fireEvent.click(dailyEntry);

    const setSelectionRange = vi.spyOn(HTMLTextAreaElement.prototype, "setSelectionRange");
    fireEvent.click(screen.getByRole("button", { name: "定位到该章" }));

    expect(textarea.value).toBe("初稿内容");
    expect(setSelectionRange).toHaveBeenCalled();
    expect(api.novelHandoffGet).toHaveBeenCalledWith("p1");
    expect(api.novelDailyGoalGet).toHaveBeenCalledWith("p1");
  });

  it("records only positive word delta after a successful save and reports computer handoff", async () => {
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;

    fireEvent.change(textarea, { target: { value: "初稿内容新增" } });
    fireEvent.blur(textarea);

    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith(
      "c1",
      "初稿内容新增",
      "sha-first",
    ));
    await waitFor(() => expect(api.novelDailyGoalRecordDesktop).toHaveBeenCalledTimes(1));
    expect(api.novelDailyGoalRecordDesktop).toHaveBeenCalledWith("p1", 2);
    expect(api.novelHandoffSaveComputer).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "p1",
      chapterId: "c1",
      mode: "edit",
    }));
  });

  it("saves daily goal settings through the dialog and refreshes the card", async () => {
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    await screen.findByLabelText("第一章正文");

    fireEvent.click(await screen.findByRole("button", { name: /今日写作目标：已写/ }));
    await screen.findByRole("dialog", { name: "今日写作目标" });
    fireEvent.click(await screen.findByRole("button", { name: "设置今日写作目标" }));
    await screen.findByRole("dialog", { name: "设置今日写作目标" });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    await waitFor(() => expect(api.novelDailyGoalSet).toHaveBeenCalledWith("p1", 1000, [0]));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "设置今日写作目标" })).toBeNull());
    // 进入设置时浮层已收起；重新点开入口读取保存后刷新的卡片。
    fireEvent.click(screen.getByRole("button", { name: /今日写作目标：/ }));
    expect((await screen.findByTestId("novel-daily-computer-words")).textContent).toContain("420 字");
  });
});
