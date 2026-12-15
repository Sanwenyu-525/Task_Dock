/**
 * @vitest-environment jsdom
 */
//! 出版与交付面板：卷章目录、真实正文预览、准备清单、辅助维度局部失败与只读降级。
//! 只 mock 本目录 IPC 包装层与既有桥接包装（章节正文读取链路），不 mock React/DOM。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelVolumeList: vi.fn(),
  novelChapterList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
}));

const bridgeApi = vi.hoisted(() => ({
  novelChapterGet: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("./exportIpc", () => ({ novelExportList: vi.fn(async () => ({ items: [], total: 0 })) }));
vi.mock("../../../lib/bridge", () => ({
  novelChapterGet: bridgeApi.novelChapterGet,
}));

import { PublishOverviewPanel } from "./PublishOverviewPanel";

const createdAt = "2026-11-16T09:00:00+00:00";
const updatedAt = "2026-11-16T10:30:00+00:00";

const baseStats = {
  volumes: 1,
  chapters: 3,
  words: 2714,
  characters: 3,
  locations: 2,
  worldviews: 1,
  recentChapters: 1,
  recentWords: 1428,
  lastChapter: {
    chapterId: "ch-b",
    title: "失利的雨",
    volumeTitle: "第一卷",
    wordCount: 1286,
    updatedAt,
  },
  targetWords: 32000,
  targetUpdatedAt: "2026-11-15T09:00:00+00:00",
};

function statsFixture(overrides: Record<string, unknown> = {}) {
  return { ...baseStats, ...overrides } as typeof baseStats;
}

const volume = {
  id: "v1",
  projectId: "p1",
  title: "第一卷",
  sortOrder: 0,
};

function chapterFixture(overrides: Partial<{
  id: string;
  title: string;
  wordCount: number;
  sortOrder: number;
  volumeId: string | null;
}> = {}) {
  return {
    id: "ch-a",
    projectId: "p1",
    volumeId: "v1",
    title: "开学的风",
    wordCount: 1428,
    sortOrder: 0,
    createdAt,
    updatedAt,
    ...overrides,
  };
}

const chapterBody: Record<string, string> = {
  "ch-a": "开学正文第一段。\n\n开学正文第二段。",
  "ch-b": "失利正文，落在雨夜。",
  "ch-c": "",
};

function chapterGetResult(id: string) {
  return {
    chapter: {
      id,
      projectId: "p1",
      volumeId: "v1",
      title: id === "ch-a" ? "开学的风" : id === "ch-b" ? "失利的雨" : "未写章节",
      wordCount: id === "ch-c" ? 0 : 1286,
      sortOrder: 0,
      createdAt,
      updatedAt,
      content: chapterBody[id] ?? "",
    },
  };
}

const revision = {
  id: "rev-1",
  projectId: "p1",
  chapterId: "ch-b",
  revisionNo: 12,
  wordCount: 1286,
  charCount: 1300,
  contentSha256: "abc123",
  source: "manual",
  note: "定稿前自检",
  createdBy: "self",
  createdAt: "2026-11-16T10:20:00+00:00",
  matchesCurrent: true,
};

function renderPanel(
  props: Partial<{
    projectId: string;
    projectName: string;
    archived: boolean;
    switchModule: () => void;
    openManuscriptChapter: (chapterId: string | null) => void;
  }> = {},
) {
  const switchModule = vi.fn(() => Promise.resolve(true));
  const fallbackOpen = vi.fn();
  const openChapter = Object.prototype.hasOwnProperty.call(props, "openManuscriptChapter")
    ? props.openManuscriptChapter
    : fallbackOpen;
  return render(
    <PublishOverviewPanel
      projectId={props.projectId ?? "p1"}
      projectName={props.projectName ?? "开学与失利"}
      kind="novel"
      archived={props.archived ?? false}
      rootPath={null}
      rootExists
      devProjectId={null}
      onNotice={vi.fn()}
      switchModule={props.switchModule ?? switchModule}
      openManuscriptChapter={openChapter}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(statsFixture());
  api.novelVolumeList.mockResolvedValue({ volumes: [volume] });
  api.novelChapterList.mockResolvedValue({
    chapters: [
      chapterFixture(),
      chapterFixture({ id: "ch-b", title: "失利的雨", wordCount: 1286, sortOrder: 1 }),
      chapterFixture({ id: "ch-c", title: "未写章节", wordCount: 0, sortOrder: 2 }),
    ],
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: { genre: ["校园", "青春"] },
  });
  api.novelReviewSnapshot.mockResolvedValue({ summary: { rounds: 2 } });
  api.novelManuscriptRevisionList.mockResolvedValue({
    chapter: { id: "ch-b", title: "失利的雨" },
    revisions: [revision],
  });
  bridgeApi.novelChapterGet.mockImplementation((id: string) =>
    Promise.resolve(chapterGetResult(id)),
  );
});

afterEach(() => {
  cleanup();
});

describe("出版与交付面板", () => {
  it("首次加载：渲染卷章目录、字数与完成率，并展示真实章节正文", async () => {
    renderPanel();

    await waitFor(() => {
      expect(screen.getByText("第一卷")).toBeTruthy();
    });
    expect(screen.getByText("开学的风")).toBeTruthy();
    expect(screen.getByText("失利的雨")).toBeTruthy();
    expect(screen.getByText("1,428 字")).toBeTruthy();
    expect(screen.getByText("1,286 字")).toBeTruthy();
    expect(screen.getByText("2,714 字")).toBeTruthy();
    expect(screen.getByLabelText("目标完成率").textContent).toContain("8%");

    // 默认选中最近更新章节，正文预览渲染该章真实内容。
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: /在正文中打开本章/ })).toBeTruthy();
  });

  it("分栏结构：目录区与正文预览区同时存在且各自有内容（中间档不塌陷）", async () => {
    const { container } = renderPanel();
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });

    const sidebar = container.querySelector(".workspace-split__sidebar");
    const main = container.querySelector(".workspace-split__main");
    // 两区节点必须同时挂载；jsdom 不计算布局高度，像素结论以真机/浏览器截图复核。
    expect(sidebar).toBeTruthy();
    expect(main).toBeTruthy();
    // 目录区有真实章节行，预览区有真实正文段落，都不是空壳。
    expect(sidebar?.querySelectorAll(".novel-pub-chapter").length).toBeGreaterThan(0);
    expect(main?.querySelectorAll(".novel-pub-prose p").length).toBeGreaterThan(0);
    expect(main?.textContent).toContain("失利的雨");
  });

  it("目标字数未设置：不计算完成率，不显示假百分比", async () => {
    api.novelOverviewStats.mockResolvedValue(
      statsFixture({ targetWords: null, lastChapter: null }),
    );
    renderPanel();

    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
    expect(screen.queryByLabelText("目标完成率")).toBeNull();
  });

  it("全书 TXT 有真实入口，其余格式与发布渠道保留只读状态", async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByTestId("publish-export-unavailable")).toBeTruthy();
    });

    const exportPanel = screen.getByTestId("publish-formats");
    expect(exportPanel.textContent).toContain("EPUB 电子书");
    expect(exportPanel.textContent).toContain("PDF 文档");
    expect(exportPanel.textContent).toContain("平台连载");
    expect(screen.getByRole("button", { name: "导出全书 TXT" })).toBeTruthy();
    expect(exportPanel.querySelectorAll(".novel-pub-tag")).toHaveLength(6);

    // 未接入区不得出现可操作控件、复选框或虚构的导出状态。
    expect(exportPanel.querySelector("button")).toBeNull();
    expect(exportPanel.querySelector('input[type="checkbox"]')).toBeNull();
    expect(exportPanel.textContent).not.toContain("导出成功");
    expect(exportPanel.textContent).not.toContain("导出中");
    expect(exportPanel.textContent).not.toContain("进度");
  });

  it("无卷无章：显示真实空态与创建入口，不渲染目录假数据", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const switchModule = vi.fn(() => Promise.resolve(true));
    renderPanel({ switchModule, openManuscriptChapter: undefined });

    await waitFor(() => {
      expect(screen.getByText("还没有章节")).toBeTruthy();
    });
    expect(screen.queryByText("未分卷")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /前往正文创建章节/ }));
    expect(switchModule).toHaveBeenCalledWith("manuscript");
  });

  it("章节未分卷时提示尚未创建卷", async () => {
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterList.mockResolvedValue({
      chapters: [chapterFixture({ volumeId: null })],
    });
    renderPanel();

    await waitFor(() => {
      expect(screen.getByText(/尚未创建卷/)).toBeTruthy();
    });
    expect(screen.getByText("未分卷")).toBeTruthy();
  });

  it("主数据首次失败：可见错误与重试入口，不把失败显示成空列表", async () => {
    api.novelOverviewStats.mockRejectedValueOnce(new Error("统计读取失败"));
    renderPanel();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("统计读取失败");
    });

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
  });

  it("统计返回 null：整页错误态与重试，不把空载荷渲染成空目录", async () => {
    api.novelOverviewStats.mockResolvedValue(null);
    renderPanel();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("项目统计返回为空");
    });
    expect(screen.queryByText("开学的风")).toBeNull();

    api.novelOverviewStats.mockResolvedValue(statsFixture());
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
  });

  it("后台刷新失败：保留卷章目录、当前正文与准备项，挂 stale 内联提示，不退整页错误", async () => {
    const { container } = renderPanel();
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });

    // 已有数据后手动刷新：主统计 / 卷 / 章本次全部 reject。
    api.novelOverviewStats.mockRejectedValueOnce(new Error("刷新时数据库不可用"));
    api.novelVolumeList.mockRejectedValueOnce(new Error("刷新时数据库不可用"));
    api.novelChapterList.mockRejectedValueOnce(new Error("刷新时数据库不可用"));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    // stale-error 内联提示（status 级）出现，原因文案可见。
    await waitFor(() => {
      expect(screen.getByTestId("publish-stale-error")).toBeTruthy();
    });
    expect(screen.getByText("刷新时数据库不可用")).toBeTruthy();

    // 旧目录条目、当前章节正文段落、准备清单仍在 DOM，未被清空。
    const sidebar = container.querySelector(".workspace-split__sidebar");
    expect(sidebar?.querySelectorAll(".novel-pub-chapter").length).toBe(3);
    expect(within(sidebar as HTMLElement).getByText("开学的风")).toBeTruthy();
    expect(within(sidebar as HTMLElement).getByText("失利的雨")).toBeTruthy();
    expect(within(sidebar as HTMLElement).getByText("未写章节")).toBeTruthy();
    expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    expect(screen.getByTestId("publish-readiness")).toBeTruthy();

    // 不退回整页首载错误：页面级 LoadError 节点为 0，无 alert 整页错误。
    expect(container.querySelectorAll(".novel-load-error")).toHaveLength(0);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("首载即失败：整页错误态 + 重试，不出现 stale 提示，也不残留旧目录", async () => {
    api.novelOverviewStats.mockRejectedValueOnce(new Error("首载统计失败"));
    renderPanel();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("首载统计失败");
    });
    // 与后台 stale 路径互斥：无 stale 内联横幅，无任何旧条目。
    expect(screen.queryByTestId("publish-stale-error")).toBeNull();
    expect(screen.queryByText("开学的风")).toBeNull();
    expect(screen.queryByText("失利的雨")).toBeNull();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("归档只读：写入口禁用，正文浏览与打开入口保留", async () => {
    renderPanel({ archived: true });
    await waitFor(() => {
      expect(screen.getByText("失利的雨")).toBeTruthy();
    });

    expect(screen.getByText(/项目已归档/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: /前往正文新建卷/ }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /在正文中打开本章/ }),
      ).toBeTruthy();
    });
    expect(
      (screen.getByRole("button", { name: /在正文中打开本章/ }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it.each([true, false])("版本标记取决于快照是否匹配当前正文（%s）", async (matchesCurrent) => {
    api.novelManuscriptRevisionList.mockResolvedValue({ revisions: [{ ...revision, matchesCurrent }] });
    renderPanel();
    expect(await screen.findByText("v12 · 定稿前自检")).toBeTruthy();
    expect(screen.queryAllByText("与当前正文一致")).toHaveLength(matchesCurrent ? 1 : 0);
    expect(screen.queryAllByText("当前正文尚无对应快照。")).toHaveLength(matchesCurrent ? 0 : 1);
  });

  it("正文预览跳转：带章节 id 打开正文模块；入口未注入时退回模块切换", async () => {
    const openManuscriptChapter = vi.fn();
    renderPanel({ openManuscriptChapter });
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /在正文中打开本章/ }));
    expect(openManuscriptChapter).toHaveBeenCalledWith("ch-b");

    // 未注入定位入口时，只退回到正文模块，不假装已经定位章节。
    cleanup();
    const switchModule = vi.fn(() => Promise.resolve(true));
    renderPanel({ switchModule, openManuscriptChapter: undefined });
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: /在正文中打开本章/ }));
    expect(switchModule).toHaveBeenCalledWith("manuscript");
  });

  it("新建卷 / 章节：跳转正文模块并带空章节定位", async () => {
    const openManuscriptChapter = vi.fn();
    renderPanel({ openManuscriptChapter });
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /前往正文新建卷/ }));
    expect(openManuscriptChapter).toHaveBeenCalledWith(null);
  });

  it("准备清单区分完成 / 待处理 / 未接入", async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });

    const readiness = screen.getByTestId("publish-readiness");
    await waitFor(() => {
      expect(within(readiness).getAllByText("已完成")).toHaveLength(4);
    });
    expect(within(readiness).getAllByText("未接入")).toHaveLength(3);
  });

  it("切换到没有快照的章节只改变版本管理，不改变全书出版准备进度", async () => {
    api.novelManuscriptRevisionList.mockImplementation(async (_projectId, chapterId) => ({
      revisions: chapterId === "ch-b" ? [revision] : [],
    }));
    renderPanel();
    const readiness = await screen.findByTestId("publish-readiness");
    const versions = await screen.findByTestId("publish-versions");
    const summary = "已接入的出版检查项 4 / 4 完成；未接入的检查项不计入进度。";
    expect(await within(versions).findByText("v12 · 定稿前自检")).toBeTruthy();
    expect(await within(readiness).findByText(summary)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /开学的风/ }));
    expect(await within(versions).findByText("当前章节暂无版本快照")).toBeTruthy();
    expect(within(versions).queryByText("v12 · 定稿前自检")).toBeNull();
    expect(within(readiness).getByText(summary)).toBeTruthy();
    expect(within(readiness).queryByText("存在版本快照")).toBeNull();
    expect(within(readiness).getAllByText("未接入")).toHaveLength(3);
  });

  it("题材读取失败：局部错误 + 重试，不落成空题材", async () => {
    api.novelStoryPlanningSnapshot.mockRejectedValueOnce(new Error("企划读取失败"));
    api.novelStoryPlanningSnapshot.mockResolvedValueOnce({ brief: { genre: ["校园"] } });
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText(/题材读取失败/)).toBeTruthy();
    });
    const infoRow = screen.getByText("基础信息完善").closest("li");
    const retryButton = infoRow?.querySelector("button");
    fireEvent.click(retryButton as HTMLButtonElement);
    await waitFor(() => {
      expect(screen.getByText("校园")).toBeTruthy();
    });
  });

  it("审校轮次读取失败：不显示成 0 轮，准备项进入读取失败态", async () => {
    api.novelReviewSnapshot.mockRejectedValue(new Error("审校读取失败"));
    renderPanel();
    await waitFor(() => {
      expect(screen.getByTestId("publish-readiness")).toBeTruthy();
    });
    const reviewRow = screen.getByText("已有审校轮次").closest("li");
    expect(reviewRow?.textContent).toContain("读取失败");
    expect(await within(screen.getByTestId("publish-readiness")).findByText(
      "已接入的出版检查项 3 / 4 完成；未接入的检查项不计入进度。",
    )).toBeTruthy();
  });

  it("版本快照读取失败：版本区局部错误与重试，目录与正文不受影响", async () => {
    api.novelManuscriptRevisionList.mockRejectedValue(new Error("快照读取失败"));
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("快照读取失败");
    });
  });

  it("项目切换：旧项目内容立即清空，迟到响应被丢弃", async () => {
    const { rerender } = renderPanel({ projectId: "p1" });
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });

    api.novelOverviewStats.mockRejectedValue(new Error("新项目统计失败"));
    rerender(
      <PublishOverviewPanel
        projectId="p2"
        projectName="新项目"
        kind="novel"
        archived={false}
        rootPath={null}
        rootExists
        devProjectId={null}
        onNotice={vi.fn()}
        switchModule={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole("alert")).toBeTruthy();
    });
    expect(screen.queryByText("开学的风")).toBeNull();
    expect(screen.queryByText("失利的雨")).toBeNull();
  });

  it("正文读取失败：预览区局部错误与重试，卷章目录保留", async () => {
    bridgeApi.novelChapterGet.mockRejectedValueOnce(new Error("章节正文读取失败"));
    renderPanel();

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("正文读取失败");
    });
    // 目录仍在，不因正文读取失败被清空。
    expect(screen.getByText("开学的风")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });
  });

  it("空正文：显示本章无正文空态，不渲染正文段落", async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /未写章节/ }));
    await waitFor(() => {
      expect(screen.getByTestId("publish-body-empty")).toBeTruthy();
    });
    expect(screen.getByText("本章还没有正文")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "本章正文" })).toBeNull();
  });

  it("切换章节：正文同步更新，不残留上一章旧正文", async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByText("失利正文，落在雨夜。")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: /开学的风/ }));
    await waitFor(() => {
      expect(screen.getByText("开学正文第一段。")).toBeTruthy();
    });
    expect(screen.queryByText("失利正文，落在雨夜。")).toBeNull();
  });

  it("首次加载期间显示加载占位，不先渲染空目录", async () => {
    let resolveStats: (value: ReturnType<typeof statsFixture>) => void = () => {};
    api.novelOverviewStats.mockReturnValue(
      new Promise((resolve) => {
        resolveStats = resolve;
      }),
    );
    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId("publish-loading")).toBeTruthy();
    });
    expect(screen.queryByText("开学的风")).toBeNull();

    act(() => resolveStats(statsFixture()));
    await waitFor(() => {
      expect(screen.getByText("开学的风")).toBeTruthy();
    });
  });
});
