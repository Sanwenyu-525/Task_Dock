/**
 * @vitest-environment jsdom
 */
//! 修订总览面板冒烟回归：章节树、本章问题计数与审校栏口径只来自真实快照。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelManuscriptRevisionCreate: vi.fn(),
  novelManuscriptRevisionDelete: vi.fn(),
  novelManuscriptRevisionDiff: vi.fn(),
  novelManuscriptRevisionGet: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
  novelManuscriptRevisionRestore: vi.fn(),
  novelManuscriptRevisionPreview: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
}));
const pendingHistory = vi.hoisted(() => vi.fn());

vi.mock("./ipc", () => api);
vi.mock("./projectAnnotationHistoryIpc", () => ({ listProjectAnnotationHistory: pendingHistory }));
vi.mock("./materialProposalIpc", () => ({ materialProposalHistory: async () => ({ items: [], nextBeforeSeq: null }) }));
vi.mock("./materialReviewIpc", () => ({ novelMaterialReviewHistory: async () => ({ reviews: [], nextCursor: null }), novelMaterialReviewRecord: vi.fn() }));

import type { CreativeModuleProps } from "../types";
import { RevisionPanel } from "./RevisionPanel";
import type { NovelReviewIssue, NovelReviewRound } from "./revisionsReview";

const round: NovelReviewRound = {
  id: "round-1",
  projectId: "p1",
  roundNo: 1,
  name: "第一轮",
  goal: "检查连续性",
  scopeKind: "chapter",
  scopeVolumeId: null,
  scopeChapterId: "ch1",
  scopeSceneId: null,
  scopeVolumeTitle: "",
  scopeChapterTitle: "B 第一章",
  scopeSceneTitle: "",
  scopeValid: true,
  dimensions: ["连续性"],
  status: "active",
  startedAt: "2026-11-27T10:00:00+08:00",
  endedAt: "",
  issueCount: 1,
  unresolvedCount: 1,
  fixedCount: 0,
  highCount: 0,
  createdAt: "2026-11-27T10:00:00+08:00",
  updatedAt: "2026-11-27T10:00:00+08:00",
};

function issue(overrides: Partial<NovelReviewIssue> = {}): NovelReviewIssue {
  return {
    id: "issue-1",
    projectId: "p1",
    roundId: "round-1",
    roundName: "第一轮",
    issueType: "continuity",
    severity: "high",
    title: "灯的颜色不一致",
    description: "前文暖黄，后文冷白",
    status: "open",
    chapterId: "ch1",
    chapterTitle: "B 第一章",
    sceneId: null,
    sceneTitle: "",
    revisionId: null,
    revisionNo: null,
    locationState: "chapter",
    evidence: "第二段",
    suggestedAction: "统一为暖黄",
    source: "human",
    sourceDetail: "",
    createdAt: "2026-11-27T10:00:00+08:00",
    updatedAt: "2026-11-27T10:00:00+08:00",
    ...overrides,
  };
}

function revision(overrides: Record<string, unknown> = {}) {
  return {
    id: "rev-2",
    projectId: "p1",
    chapterId: "ch1",
    revisionNo: 2,
    revision: 1,
    wordCount: 92,
    charCount: 92,
    contentSha256: "abc",
    source: "manual",
    note: "",
    createdBy: "",
    createdAt: "2026-11-27T11:00:00+08:00",
    matchesCurrent: false,
    ...overrides,
  };
}

function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel" as const,
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({
    chapters: [
      {
        id: "ch1",
        projectId: "p1",
        volumeId: null,
        title: "B 第一章",
        wordCount: 92,
        sortOrder: 0,
        createdAt: "2026-11-27T09:00:00+00:00",
        updatedAt: "2026-11-27T09:00:00+00:00",
      },
    ],
  });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewSnapshot.mockResolvedValue({
    rounds: [round],
    issues: [issue()],
    history: [],
    summary: {
      rounds: 1,
      activeRounds: 1,
      issues: 1,
      unresolved: 1,
      fixed: 0,
      high: 0,
      stale: 0,
    },
  });
  api.novelManuscriptRevisionList.mockResolvedValue({
    chapter: {
      revision: 7,
      historyRevision: 3,
      id: "ch1",
      title: "B 第一章",
      wordCount: 92,
      charCount: 92,
      contentSha256: "abc",
      updatedAt: "2026-11-27T09:00:00+00:00",
      revisionCount: 0,
    },
    revisions: [],
  });
  api.novelManuscriptRevisionDelete.mockResolvedValue({ ok: true });
  api.novelManuscriptRevisionGet.mockResolvedValue({
    ...revision({ id: "rev-2", revisionNo: 2 }),
    content: "这是第二版正文。",
  });
  api.novelManuscriptRevisionCreate.mockResolvedValue(
    revision({ id: "rev-3", revisionNo: 3, matchesCurrent: true }),
  );
  api.novelManuscriptRevisionDiff.mockResolvedValue({
    from: { revisionId: null, revisionNo: null, label: "当前正文", wordCount: 92, charCount: 92, contentSha256: "abc" },
    to: { revisionId: null, revisionNo: null, label: "当前正文", wordCount: 92, charCount: 92, contentSha256: "abc" },
    stats: { equal: 0, added: 0, removed: 0, changed: 0 },
    lines: [],
  });
});

afterEach(cleanup);

describe("RevisionPanel 修订总览", () => {
  it("当前章目录不可读时，仍可在本书内独立展开旧批注待核对历史", async () => {
    api.novelChapterList.mockRejectedValue(new Error("目录读取异常"));
    pendingHistory.mockResolvedValue({
      protocol: 1, projectId: "p1", generation: "a".repeat(64), items: [{
        projectId: "p1", generation: "b".repeat(64), currentGeneration: false,
        chapterId: "retired-chapter", annotationId: "20000000-0000-4000-8000-000000000001",
        requestId: "10000000-0000-4000-8000-000000000001", action: "annotation_handoff",
        createdAt: "2026-12-29T10:00:00+08:00", packageId: "c".repeat(64),
        annotationRevision: 4, chapterRevision: 6, state: "pending",
      }], nextCursor: null,
    });
    render(<RevisionPanel {...props()} />);

    const label = await screen.findByText("本书 AI 待核对历史");
    expect(screen.getByText(/目录读取异常/)).toBeTruthy();
    expect(pendingHistory).not.toHaveBeenCalled();
    const details = label.closest("details")!;
    details.open = true;
    fireEvent(details, new Event("toggle"));
    const row = await screen.findByRole("button", { name: /Agent 交接.*恢复前记录/ });
    fireEvent.click(row);
    expect(screen.getByText("retired-chapter")).toBeTruthy();
    expect(pendingHistory.mock.calls).toEqual([["p1", null]]);
  });

  it("渲染章节树、本章问题计数与审校栏", async () => {
    render(<RevisionPanel {...props()} />);

    const chapterButton = await screen.findByRole("button", { name: "B 第一章" });
    expect(chapterButton).toBeTruthy();
    expect(within(chapterButton).getByText("1 个问题")).toBeTruthy();

    expect(await screen.findByText("审校问题（1）")).toBeTruthy();
    expect(screen.getByText("灯的颜色不一致")).toBeTruthy();
    expect(screen.getByText("1 轮审校")).toBeTruthy();
    expect(screen.getByText("1 未关闭")).toBeTruthy();
  });

  it("未绑定本章的问题不计入本章问题栏", async () => {
    api.novelReviewSnapshot.mockResolvedValue({
      rounds: [round],
      issues: [issue({ id: "issue-2", chapterId: "ch-other", chapterTitle: "其他章" })],
      history: [],
      summary: { rounds: 1, activeRounds: 1, issues: 1, unresolved: 1, fixed: 0, high: 0, stale: 0 },
    });
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByText("审校问题（0）")).toBeTruthy();
    expect(screen.queryByText("灯的颜色不一致")).toBeNull();
  });

  it("首屏并行加载失败后，错误页重试重新执行完整首屏加载", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/章节表读取失败/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    // 重试重新读取目录与审校；首轮章节失败不补读卷，第二轮旧版完整页再补读卷。
    expect(await screen.findByRole("button", { name: "B 第一章" })).toBeTruthy();
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelVolumeList).toHaveBeenCalledTimes(1);
    expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2);
    expect(api.novelManuscriptRevisionList).toHaveBeenCalledWith("p1", "ch1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("初始快照返回 null：页面错误与重试，原因不泄漏原始 TypeError", async () => {
    api.novelReviewSnapshot.mockResolvedValue(null);
    render(<RevisionPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("修订初始数据返回为空");
    expect(alert.textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("B 第一章")).toBeNull();

    api.novelReviewSnapshot.mockResolvedValue({ rounds: [round], issues: [issue()] });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("button", { name: "B 第一章" })).toBeTruthy();
  });

  it("章节已加载但版本列表失败时显示错误与重试，不伪装成没有快照", async () => {
    api.novelManuscriptRevisionList.mockRejectedValueOnce(new Error("版本表读取失败"));
    render(<RevisionPanel {...props()} />);

    await screen.findByRole("button", { name: "B 第一章" });
    expect(await screen.findByText(/版本表读取失败/)).toBeTruthy();
    expect(screen.queryByText("还没有历史快照")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByText("还没有历史快照")).toBeTruthy());
    expect(screen.queryByText(/版本表读取失败/)).toBeNull();
  });
});

describe("RevisionPanel 快照列表与全文预览", () => {
  function listData() {
    return {
      chapter: {
        revision: 7,
        historyRevision: 3,
        id: "ch1",
        title: "B 第一章",
        wordCount: 92,
        charCount: 92,
        contentSha256: "abc",
        updatedAt: "2026-11-27T09:00:00+00:00",
        revisionCount: 2,
      },
      revisions: [revision(), revision({ id: "rev-1", revisionNo: 1, matchesCurrent: false })],
    };
  }

  function withRevisions() {
    api.novelManuscriptRevisionList.mockResolvedValue(listData());
  }

  it("快照列表标注版本，最新快照不提供删除入口", async () => {
    withRevisions();
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByRole("button", { name: "第 2 版快照" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "第 1 版快照" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "删除第 2 版快照" })).toBeNull();
    expect(screen.getByRole("button", { name: "删除第 1 版快照" })).toBeTruthy();
  });

  it("删除非最新快照必须二次确认，并调用删除命令", async () => {
    withRevisions();
    const { chapter, revisions: [, target] } = listData();
    api.novelManuscriptRevisionPreview.mockResolvedValue({ projectId: "p1", target, chapter, previewHash: "preview", impact: { canDelete: true, reviewReferencesCleared: 1 } });
    render(<RevisionPanel {...props()} />);

    const delBtn = (await screen.findByRole("button", { name: "删除第 1 版快照" })) as HTMLButtonElement;
    await waitFor(() => expect(delBtn.disabled).toBe(false));
    fireEvent.click(delBtn);
    expect(await screen.findByText(/解除 1 条审校引用/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "删除快照" }));

    await waitFor(() =>
      expect(api.novelManuscriptRevisionDelete).toHaveBeenCalledWith("p1", "rev-1", 1, 3, "preview"),
    );
  });

  it("查看全文按需读取快照正文，可收起", async () => {
    withRevisions();
    render(<RevisionPanel {...props()} />);

    // 后台差异请求 busy 期间该入口处于禁用态；先等到按钮可用再点击，
    // 避免点击禁用按钮成为 no-op（并发满载下 busy 回落被拉长，按钮虽已渲染但仍禁用）。
    const viewBtn = (await screen.findByRole("button", { name: "查看全文" })) as HTMLButtonElement;
    await waitFor(() => expect(viewBtn.disabled).toBe(false));
    fireEvent.click(viewBtn);

    expect(await screen.findByText("这是第二版正文。")).toBeTruthy();
    expect(api.novelManuscriptRevisionGet).toHaveBeenCalledWith("p1", "rev-2");
    expect(screen.getByText("第 2 版全文（只读）")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(screen.queryByText("这是第二版正文。")).toBeNull();
  });

  it("有章节无快照：空态提供创建首个快照入口", async () => {
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByText("还没有历史快照")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "创建首个快照" }));
    expect(await screen.findByRole("button", { name: "创建快照" })).toBeTruthy();
  });

  it("同章刷新失败保留已加载快照，并给出可重试提示", async () => {
    api.novelManuscriptRevisionList.mockReset();
    api.novelManuscriptRevisionList.mockResolvedValueOnce(listData());
    api.novelManuscriptRevisionList.mockRejectedValueOnce(new Error("版本表刷新失败"));
    render(<RevisionPanel {...props()} />);

    const openCreate = await screen.findByRole<HTMLButtonElement>("button", { name: "新建快照" });
    await waitFor(() => expect(openCreate.disabled).toBe(false));
    fireEvent.click(openCreate);
    fireEvent.click(await screen.findByRole("button", { name: "创建快照" }));

    expect(await screen.findByText("快照列表刷新失败，正在显示上次加载的版本")).toBeTruthy();
    // 列表不清空，也不伪装成本章没有快照。
    expect(screen.getByRole("button", { name: "第 2 版快照" })).toBeTruthy();
    expect(screen.queryByText("本章暂无快照")).toBeNull();
  });
});

describe("RevisionPanel 差异状态与版本信息", () => {
  function listWithNotes() {
    return {
      chapter: {
        revision: 7,
        historyRevision: 3,
        id: "ch1",
        title: "B 第一章",
        wordCount: 92,
        charCount: 92,
        contentSha256: "abc",
        updatedAt: "2026-11-27T09:00:00+00:00",
        revisionCount: 2,
      },
      revisions: [
        revision({ id: "rev-2", revisionNo: 2, note: "第三章冲突改完" }),
        revision({ id: "rev-1", revisionNo: 1, note: "初稿", matchesCurrent: false }),
      ],
    };
  }

  function changedDiff() {
    return {
      from: { revisionId: "rev-2", revisionNo: 2, label: "第 2 版 · 手动快照", wordCount: 92, charCount: 92, contentSha256: "abc" },
      to: { revisionId: null, revisionNo: null, label: "当前正文", wordCount: 100, charCount: 100, contentSha256: "def" },
      stats: { equal: 1, added: 1, removed: 1, changed: 1 },
      lines: [
        { kind: "equal", oldLine: 1, newLine: 1, oldText: "首行不变", newText: "首行不变" },
        { kind: "changed", oldLine: 2, newLine: 2, oldText: "旧句", newText: "新句" },
      ],
    };
  }

  it("列表展示真实备注，对比行带对齐行号", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue(listWithNotes());
    api.novelManuscriptRevisionDiff.mockResolvedValue(changedDiff());
    render(<RevisionPanel {...props()} />);

    const notes = await screen.findAllByText("第三章冲突改完");
    expect(notes.length).toBeGreaterThan(0);
    expect(screen.getByText("初稿")).toBeTruthy();

    await screen.findByText("旧句");
    expect(document.querySelectorAll(".novel-rev-ln").length).toBeGreaterThan(0);
  });

  it("两个版本一致时显示内容一致引导，不渲染空白对比卡片", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue(listWithNotes());
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByText("所选两个版本内容一致")).toBeTruthy();
    expect(screen.queryByRole("article", { name: "基准版本内容" })).toBeNull();
  });

  it("差异读取失败显示错误态与重试，不解释为没有变化", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue(listWithNotes());
    api.novelManuscriptRevisionDiff.mockRejectedValueOnce(new Error("差异服务不可用"));
    render(<RevisionPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/版本差异读取失败/)).toBeTruthy();
    expect(within(alert).getByText(/差异服务不可用/)).toBeTruthy();
    // 失败不得落到「内容一致」或空卡片。
    expect(screen.queryByText("所选两个版本内容一致")).toBeNull();

    fireEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(2));
  });

  it("Diff 失败后连续点击重试：调度收敛为一次重读，选中版本不被清空", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue(listWithNotes());
    api.novelManuscriptRevisionDiff.mockRejectedValue(new Error("差异服务不可用"));
    render(<RevisionPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    const retryBtn = within(alert).getByRole("button", { name: "重试" });

    // 快速连点三次重试：前两次的清空→恢复调度被最新一次覆盖，不堆积并发在途请求。
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);

    // 除首次失败请求外，只收敛出一次重读，没有第三次及以上重复 diff 请求。
    await waitFor(() => expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(2));
    expect(api.novelManuscriptRevisionDiff).toHaveBeenCalledTimes(2);
    // 选中版本保持为第 2 版，未被清空或切走。
    const selectedRow = screen.getByRole("button", { name: "第 2 版快照" });
    expect(selectedRow.getAttribute("aria-current")).toBe("true");
  });

  it("归档项目禁用新建、恢复与删除写入口", async () => {
    api.novelManuscriptRevisionList.mockResolvedValue(listWithNotes());
    render(<RevisionPanel {...props({ archived: true })} />);

    const createBtn = (await screen.findByRole("button", { name: "新建快照" })) as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);
    const delBtn = screen.getByRole("button", { name: "删除第 1 版快照" }) as HTMLButtonElement;
    expect(delBtn.disabled).toBe(true);
    const restoreBtn = screen.getByRole("button", { name: /恢复到 v2/ }) as HTMLButtonElement;
    expect(restoreBtn.disabled).toBe(true);
  });
});

describe("RevisionPanel 章节搜索", () => {
  function twoChapterList() {
    const chapter = (id: string, title: string) => ({
      id,
      projectId: "p1",
      volumeId: null,
      title,
      wordCount: 92,
      sortOrder: 0,
      createdAt: "2026-11-27T09:00:00+00:00",
      updatedAt: "2026-11-27T09:00:00+00:00",
    });
    api.novelChapterList.mockResolvedValue({ chapters: [chapter("ch1", "第一章 启程"), chapter("ch2", "第二章 归途")] });
  }

  it("按标题过滤章节，无结果时可清除搜索", async () => {
    twoChapterList();
    render(<RevisionPanel {...props()} />);

    const search = await screen.findByLabelText("搜索章节");
    fireEvent.change(search, { target: { value: "归途" } });
    expect(screen.queryByRole("button", { name: "第一章 启程" })).toBeNull();
    expect(screen.getByRole("button", { name: "第二章 归途" })).toBeTruthy();

    fireEvent.change(search, { target: { value: "不存在的标题" } });
    await screen.findByText("没有匹配的章节");

    fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
    expect(await screen.findByRole("button", { name: "第一章 启程" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "第二章 归途" })).toBeTruthy();
  });
});
