/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    novelMobileIntakeList: vi.fn(async () => ({ items: [], nextCursor: null })),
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

const savedDailyGoal: NovelDailyGoalState = {
  ...dailyGoal,
  todayWords: { computer: 422, phone: 230, total: 652 },
  remaining: 348,
  snapshotPublication: "pending",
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
    dailyGoal: savedDailyGoal,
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
    api.novelHandoffGet.mockResolvedValue({ ...handoff, phone: { ...handoff.phone!, paragraphIndex: 0 } });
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

  it("手机跨章接力等待目标正文，再选中单换行后的确切段落，不写回正文", async () => {
    const target = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, content: "首段\r\n\t\n  目标😀段  \n尾段" };
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, target], truncated: false });
    api.novelChapterGet.mockImplementation(async (id: string) => ({ chapter: id === "c2" ? target : chapter }));
    api.novelHandoffGet.mockResolvedValue({ ...handoff, chapters: [chapter, target],
      phone: { ...handoff.phone!, chapterId: "c2", chapterTitle: "第二章", paragraphIndex: 1 } });
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    await screen.findByLabelText("第一章正文");
    fireEvent.click(await screen.findByRole("button", { name: "定位到该章" }));
    const input = await screen.findByLabelText("第二章正文") as HTMLTextAreaElement;
    await waitFor(() => expect(input.value.slice(input.selectionStart, input.selectionEnd)).toBe("目标😀段"));
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("A 章的滚动防抖在 B 章加载期间到达时，不能替 B 上报空正文的位置", async () => {
    const second = { ...chapter, id: "c2", title: "第二章", sortOrder: 1, content: "乙章正文" };
    let resolveSecond!: (value: { chapter: typeof second }) => void;
    const pendingSecond = new Promise<{ chapter: typeof second }>(resolve => { resolveSecond = resolve; });
    api.novelChapterList.mockResolvedValue({ chapters: [chapter, second], truncated: false });
    api.novelChapterGet.mockImplementation((id: string) => id === "c2" ? pendingSecond : Promise.resolve({ chapter }));
    api.novelHandoffGet.mockResolvedValue({ ...handoff, chapters: [chapter, second],
      phone: { ...handoff.phone!, chapterId: "c2", chapterTitle: "第二章", paragraphIndex: 0 } });
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    const first = await screen.findByLabelText("第一章正文");
    const timer = vi.spyOn(window, "setTimeout");
    try {
      fireEvent.scroll(first);
      const slot = timer.mock.calls.findIndex(([, wait]) => wait === 700);
      expect(slot).toBeGreaterThanOrEqual(0);
      const callback = timer.mock.calls[slot][0];
      if (typeof callback !== "function") throw new Error("缺少滚动进度回调");
      window.clearTimeout(timer.mock.results[slot].value);
      fireEvent.click(await screen.findByRole("button", { name: "定位到该章" }));
      await waitFor(() => expect(api.novelChapterGet).toHaveBeenCalledWith("c2", "p1"));
      api.novelHandoffSaveComputer.mockClear();
      await act(async () => { callback(); });
      expect(api.novelHandoffSaveComputer).not.toHaveBeenCalled();
      await act(async () => { resolveSecond({ chapter: second }); });
      await screen.findByLabelText("第二章正文");
    } finally { timer.mockRestore(); }
  });

  it("同一章的旧进度已越界，不冒充末段或覆盖原有选择", async () => {
    const onNotice = vi.fn();
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={onNotice} initialChapterId="c1" />);
    const input = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    input.setSelectionRange(1, 2);
    fireEvent.click(await screen.findByRole("button", { name: "定位到该章" }));
    expect(onNotice).toHaveBeenCalledWith("info", "手机记录的段落已不在当前正文中。");
    expect([input.selectionStart, input.selectionEnd]).toEqual([1, 2]);
    expect(api.novelChapterSaveContent).not.toHaveBeenCalled();
  });

  it("consumes the saved counter without a second additive operation and reads publication after handoff", async () => {
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;

    api.novelDailyGoalGet.mockResolvedValue({ ...savedDailyGoal, snapshotPublication: "published" });
    fireEvent.change(textarea, { target: { value: "初稿内容新增" } });
    fireEvent.blur(textarea);

    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalledWith(
      "c1",
      "初稿内容新增",
      "sha-first",
    ));
    await waitFor(() => expect(api.novelHandoffSaveComputer).toHaveBeenCalledWith(expect.objectContaining({
      projectId: "p1",
      chapterId: "c1",
      mode: "edit",
    })));
    const entry = await screen.findByRole("button", { name: /今日写作目标：已写 652 字/ });
    fireEvent.click(entry);
    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("422 字");
    expect(api.novelDailyGoalRecordDesktop).not.toHaveBeenCalled();
  });

  it("retains confirmed local words when the existing handoff fails, without claiming mobile delivery", async () => {
    api.novelHandoffSaveComputer.mockRejectedValue(new Error("synthetic publication failure"));
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "初稿内容新增" } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(api.novelHandoffSaveComputer).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /今日写作目标：已写 652 字/ }));
    expect(await screen.findByText("字数已在本地记录，待手机快照发布。")).toBeTruthy();
    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("422 字");
    expect(api.novelDailyGoalRecordDesktop).not.toHaveBeenCalled();
  });

  it("does not guess an additive delta when an old runtime omits the new receipt", async () => {
    api.novelChapterSaveContent.mockResolvedValueOnce({ chapter: { ...chapter, contentSha256: "sha-old-runtime", wordCount: 6 } });
    render(<NovelManuscriptPanel projectId="p1" archived={false} onNotice={vi.fn()} initialChapterId="c1" />);
    const textarea = await screen.findByLabelText("第一章正文") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "初稿内容新增" } });
    fireEvent.blur(textarea);
    await waitFor(() => expect(api.novelChapterSaveContent).toHaveBeenCalled());
    fireEvent.click(await screen.findByRole("button", { name: /今日写作目标：已写 650 字/ }));
    expect(await screen.findByText("本次字数未确认，请更新桌面运行版本。")).toBeTruthy();
    expect(api.novelDailyGoalRecordDesktop).not.toHaveBeenCalled();
  });

  it("A 项目的保存迟到不覆盖 B 的计数、设置草稿或退出 B 的弹窗", async () => {
    const other = { ...chapter, id: "b1", projectId: "p2", title: "B 的章节" };
    api.novelChapterList.mockImplementation(async id => ({ chapters: id === "p1" ? [chapter] : [other], volumes: [{ ...volume, projectId: id }], truncated: false }));
    api.novelChapterGet.mockImplementation(async id => ({ chapter: id === "c1" ? chapter : other }));
    api.novelDailyGoalGet.mockImplementation(async id => id === "p1" ? dailyGoal : {
      ...dailyGoal, projectId:"p2",target:2000,restDays:[],todayWords:{computer:819,phone:0,total:819},
    });
    let resolveA!: (value: NovelDailyGoalState) => void;
    api.novelDailyGoalSet.mockReturnValueOnce(new Promise(resolve => { resolveA = resolve; }));
    const panel = (projectId:string) => <NovelManuscriptPanel projectId={projectId} archived={false} onNotice={vi.fn()} />;
    const view = render(panel("p1"));
    await screen.findByLabelText("第一章正文");
    fireEvent.click(await screen.findByRole("button", { name: /今日写作目标：已写 650 字/ }));
    fireEvent.click(await screen.findByRole("button", { name: "设置今日写作目标" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(api.novelDailyGoalSet).toHaveBeenCalledWith("p1", 1000, [0]));
    view.rerender(panel("p2"));
    await screen.findByLabelText("B 的章节正文");
    expect(screen.queryByRole("dialog", { name: "设置今日写作目标" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /今日写作目标：已写 819 字/ }));
    fireEvent.click(await screen.findByRole("button", { name: "设置今日写作目标" }));
    fireEvent.click(screen.getByRole("button", { name: "500" }));
    await act(async () => { resolveA(dailyGoal); });
    expect(screen.getByRole("button", { name: "500" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: /今日写作目标：已写 819 字/ })).toBeTruthy();
    expect(api.novelDailyGoalSet).toHaveBeenCalledTimes(1);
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
