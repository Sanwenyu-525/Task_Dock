/**
 * @vitest-environment jsdom
 */
//! 小说概览摘要（第三轮）：只对小说项目显示、目标完成率的口径、空书与归档态、
//! 以及切项目时旧统计不得回写。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelProjectGoalSave: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { NovelOverviewSummary } from "./NovelOverviewSummary";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function stats(input: Partial<NovelOverviewStats> = {}): NovelOverviewStats {
  return {
    volumes: 2,
    chapters: 12,
    words: 345_678,
    characters: 18,
    locations: 7,
    worldviews: 24,
    recentChapters: 3,
    recentWords: 12_000,
    lastChapter: {
      chapterId: "ch-12",
      title: "第十二章 山门之变",
      volumeTitle: "第二卷",
      wordCount: 4321,
      updatedAt: "2026-11-22T21:30:00+08:00",
    },
    targetWords: null,
    targetUpdatedAt: null,
    ...input,
  };
}

function chapters(): NovelChapterSummary[] {
  return [
    {
      id: "ch-12",
      projectId: "p1",
      volumeId: "v2",
      title: "第十二章 山门之变",
      wordCount: 4321,
      sortOrder: 12,
      createdAt: "2026-11-20T10:00:00+08:00",
      updatedAt: "2026-11-22T21:30:00+08:00",
    },
    {
      id: "ch-11",
      projectId: "p1",
      volumeId: "v2",
      title: "第十一章 夜谈",
      wordCount: 3890,
      sortOrder: 11,
      createdAt: "2026-11-18T10:00:00+08:00",
      updatedAt: "2026-11-21T20:00:00+08:00",
    },
    {
      id: "ch-02",
      projectId: "p1",
      volumeId: "v1",
      title: "第二章 入山",
      wordCount: 3210,
      sortOrder: 2,
      createdAt: "2026-11-10T10:00:00+08:00",
      updatedAt: "2026-11-19T19:00:00+08:00",
    },
  ];
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(stats());
  api.novelProjectGoalSave.mockResolvedValue({ ok: true });
  api.novelChapterList.mockResolvedValue({ chapters: chapters() });
  api.novelVolumeList.mockResolvedValue({
    volumes: [
      { id: "v1", projectId: "p1", title: "第一卷", sortOrder: 1 },
      { id: "v2", projectId: "p1", title: "第二卷", sortOrder: 2 },
    ],
  });
});

afterEach(() => cleanup());

describe("NovelOverviewSummary", () => {
  it("展示分卷 / 章节 / 总字数 / 人物 / 地点 / 世界观与最近编辑章节", async () => {
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );

    expect(await screen.findAllByText("34.6 万字")).toBeTruthy();
    expect(screen.getAllByText("2").length).toBeGreaterThan(0); // 分卷
    expect(screen.getByText("12")).toBeTruthy(); // 章节
    expect(screen.getAllByText("18").length).toBeGreaterThan(0); // 人物
    expect(screen.getAllByText("7").length).toBeGreaterThan(0); // 地点
    expect(screen.getByText("24")).toBeTruthy(); // 世界观条目
    expect(screen.getByText(/第二卷 \/ 第十二章 山门之变/)).toBeTruthy();
    // 「近 7 天更新」按口径展示为章节数 + 字数，不冒充「新写了多少字」。
    expect(screen.getByText(/3 章 · 1\.2 万字/)).toBeTruthy();
  });

  it("最近编辑章节存在：继续写作把 chapterId 交给外层精准跳转", async () => {
    const open = vi.fn();
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={open} />);
    await screen.findByText(/第二卷 \/ 第十二章 山门之变/);
    fireEvent.click(screen.getByRole("button", { name: /继续写/ }));
    expect(open).toHaveBeenCalledWith("ch-12");
  });

  it("没有最近章节：开始写作不带章节 ID（由正文走默认选择）", async () => {
    api.novelOverviewStats.mockResolvedValue(stats({ lastChapter: null }));
    const open = vi.fn();
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={open} />);
    fireEvent.click(await screen.findByRole("button", { name: /开始写作/ }));
    expect(open.mock.calls[0]).toEqual([]);
  });

  it("未设置目标时不显示完成率，只提示未设置", async () => {
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");

    expect(screen.getByText(/未设置目标，设置后才显示完成率/)).toBeTruthy();
    // 分卷大纲另有「占全书字数」的进度条，这里只断言全书目标本身没有进度条。
    expect(screen.queryByRole("progressbar", { name: "全书目标完成率" })).toBeNull();
    expect(screen.queryByText(/万字 \/ /)).toBeNull();
    expect(screen.getByRole("button", { name: "设置目标" })).toBeTruthy();
  });

  it("设置目标后显示目标、完成率与进度条，保存后重新取数", async () => {
    api.novelOverviewStats
      .mockResolvedValueOnce(stats())
      .mockResolvedValueOnce(stats({ targetWords: 500_000, targetUpdatedAt: "2026-11-23T10:00:00+08:00" }));
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");

    fireEvent.click(screen.getByRole("button", { name: "设置目标" }));
    const input = screen.getByLabelText("全书目标字数") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "500000" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(api.novelProjectGoalSave).toHaveBeenCalledWith("p1", 500000),
    );
    // 34.5678 / 50 万字 ≈ 69.1%
    await waitFor(() => expect(screen.getAllByText("69.1%").length).toBeGreaterThan(0));
    expect(
      screen.getByRole("progressbar", { name: "全书目标完成率" }).getAttribute("aria-valuenow"),
    ).toBe("69");
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("非法目标字数在前端就被拦下，不发起写入", async () => {
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");
    fireEvent.click(screen.getByRole("button", { name: "设置目标" }));

    fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toMatch(/目标字数/);
    });
    expect(api.novelProjectGoalSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("1 ~ 5000 万");
    });
    expect(api.novelProjectGoalSave).not.toHaveBeenCalled();
  });

  it("归档项目不提供目标编辑入口", async () => {
    render(
      <NovelOverviewSummary projectId="p1" archived onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");
    expect(screen.queryByRole("button", { name: "设置目标" })).toBeNull();
    expect(screen.getByText(/项目已归档，统计数据只读/)).toBeTruthy();
  });

  it("空书显示真实 0 与空状态，不编造最近章节", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelOverviewStats.mockResolvedValue(
      stats({
        volumes: 0,
        chapters: 0,
        words: 0,
        characters: 0,
        locations: 0,
        worldviews: 0,
        recentChapters: 0,
        recentWords: 0,
        lastChapter: null,
      }),
    );
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    expect(await screen.findByText(/还没有章节/)).toBeTruthy();
    expect(screen.getByText(/近 7 天没有保存记录/)).toBeTruthy();
    expect(screen.queryByText(/第二卷/)).toBeNull();
  });

  it("章节明细失败时统计照常展示，只把大纲区域降级", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");

    await waitFor(() =>
      expect(screen.getByText(/章节 \/ 分卷明细读取失败/)).toBeTruthy(),
    );
    // 统计与最近章节仍回退到 stats.lastChapter，不显示成空书。
    expect(screen.getAllByText(/第十二章 山门之变/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("读取失败保留旧统计并给重试，不显示成 0", async () => {
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findAllByText("34.6 万字");

    api.novelOverviewStats.mockRejectedValueOnce(new Error("数据库忙"));
    fireEvent.click(screen.getByRole("button", { name: "刷新小说统计" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("数据库忙"));
    expect(screen.getAllByText("34.6 万字").length).toBeGreaterThan(0);
  });

  it("切换项目时旧项目在途统计不得写回", async () => {
    const pendingP1 = deferred<NovelOverviewStats>();
    api.novelOverviewStats.mockReturnValueOnce(pendingP1.promise);
    const view = render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );

    api.novelOverviewStats.mockResolvedValueOnce(
      stats({ words: 1000, chapters: 1, lastChapter: null }),
    );
    view.rerender(
      <NovelOverviewSummary projectId="p2" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getAllByText("1,000 字").length).toBeGreaterThan(0));

    pendingP1.resolve(stats({ words: 345_678 }));
    await waitFor(() => expect(screen.queryByText("34.6 万字")).toBeNull());
    expect(screen.getAllByText("1,000 字").length).toBeGreaterThan(0);
  });
});
