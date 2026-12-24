/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 4「修订与审校」页面测试：
//! 1) 轮次/问题编辑入口与版本基线回归；
//! 2) 状态矩阵：首载中、首次失败、刷新失败保留旧数据、空态、筛选无结果、
//!    辅助数据局部降级、归档只读、保存失败保留草稿、删除确认、项目隔离、组合筛选。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueDelete: vi.fn(),
  novelReviewDeletePreview: vi.fn(),
  novelReviewIssueSave: vi.fn(),
  novelReviewRoundDelete: vi.fn(),
  novelReviewRoundSave: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge/novel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge/novel")>();
  return {
    ...actual,
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
    novelMobileReviewResolve: vi.fn(async () => ({
      issueId: "",
      status: "fixed" as const,
      pushedAt: 0,
      changes: [],
    })),
  };
});
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

import { ReviewPanel } from "./ReviewPanel";
import { round, issue, props, snapshotOf } from "./reviewCliFixtures";
import type { NovelReviewSnapshot } from "./revisionsReview";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 表单区块内按钮：避免与面板头部同名入口混淆。 */
function sectionButton(heading: string, name: string) {
  const section = screen.getByRole("heading", { name: heading }).closest(".novel-form-section");
  if (!section) throw new Error(`找不到表单区块：${heading}`);
  return within(section as HTMLElement).getByRole<HTMLButtonElement>("button", { name });
}

/** 归档态按钮被 disabled，默认角色查询不可见，需显式纳入并等待提交。 */
async function disabledButton(name: string) {
  return screen.findByRole<HTMLButtonElement>("button", { name, hidden: true });
}

const chapterCh1 = {
  id: "ch1",
  projectId: "p1",
  volumeId: null,
  title: "B 第一章",
  wordCount: 92,
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

beforeEach(() => {
  vi.clearAllMocks();
  useAgentOperationsStore.setState({ recent: [] });
  api.novelReviewSnapshot.mockResolvedValue({
    rounds: [round],
    issues: [],
    history: [],
    summary: {
      rounds: 1,
      activeRounds: 1,
      issues: 0,
      unresolved: 0,
      fixed: 0,
      high: 0,
      stale: 0,
    },
  });
  api.novelChapterList.mockResolvedValue({ chapters: [chapterCh1] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewRoundSave.mockImplementation(async (_projectId, draft, id) => ({
    ...round,
    ...draft,
    id: id ?? "round-new",
    roundNo: id ? round.roundNo : 2,
  }));
  api.novelReviewIssueSave.mockResolvedValue(issue());
  api.novelReviewDeletePreview.mockImplementation(async (projectId, _kind, id) => ({
    projectId, target: { id, revision: 1 }, previewHash: "review-preview", impact: { issuesDeleted: 1, historyEntriesDeleted: 1 },
  }));
  api.novelManuscriptRevisionList.mockImplementation(async (_, id) => ({ chapter: { id }, revisions: [] }));
});

afterEach(cleanup);

describe("ReviewPanel round editing", () => {
  it("从编辑入口进入并携带原轮次 ID 保存", async () => {
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑轮次" }));
    expect(await screen.findByRole("heading", { name: "编辑轮次" })).toBeTruthy();

    fireEvent.change(document.querySelector("#review-round-name")!, {
      target: { value: "第一章连续性（修订）" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));

    await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledTimes(1));
    const [, draft, id] = api.novelReviewRoundSave.mock.calls[0];
    expect(id).toBe("round-1");
    expect(draft.name).toBe("第一章连续性（修订）");
  });

  it("新建轮次不携带选中轮次 ID，避免覆盖旧轮次", async () => {
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
    fireEvent.click(screen.getByRole("button", { name: "新建轮次" }));
    expect(await screen.findByRole("heading", { name: "新建审校轮次" })).toBeTruthy();

    fireEvent.change(document.querySelector("#review-round-name")!, {
      target: { value: "第二章语言" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建轮次" }));

    await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledTimes(1));
    const [, draft, id] = api.novelReviewRoundSave.mock.calls[0];
    expect(id).toBeNull();
    expect(draft.name).toBe("第二章语言");
  });
});

describe("ReviewPanel states and layering", () => {
  it("无轮次时给面板级空态与唯一创建入口", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("还没有审校轮次")).toBeTruthy();
    // 标题栏不再重复渲染同名主操作，空态是唯一创建入口。
    expect(screen.getAllByRole("button", { name: "新建轮次" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "新建轮次" }));
    expect(await screen.findByRole("heading", { name: "新建审校轮次" })).toBeTruthy();
  });

  it("轮次存在但无问题：本轮暂无问题 + 登记问题入口", async () => {
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("本轮暂无问题")).toBeTruthy();
    expect(screen.getByRole("button", { name: "记录问题" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "登记问题" }));
    expect(await screen.findByRole("heading", { name: "记录审校问题" })).toBeTruthy();
  });

  it("筛选无结果与「本轮无问题」分开呈现，可清除筛选", async () => {
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1, fixedCount: 1 }], [
        issue({ id: "f-fixed", status: "fixed" }),
      ]),
    );
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("当前筛选没有问题")).toBeTruthy();
    expect(screen.queryByText("本轮暂无问题")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeTruthy();
  });

  it("辅助卷列表失败只降级选择器，轮次与问题照常显示", async () => {
    api.novelVolumeList.mockRejectedValueOnce(new Error("卷表读取失败"));
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("辅助选择器已降级")).toBeTruthy();
    expect(screen.getByText(/卷表读取失败/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "审校轮次 第一章连续性（验收）" })).toBeTruthy();
  });

  it("点击问题先看详情，编辑必须显式进入", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, issueCount: 1 }], [issue()]));
    render(<ReviewPanel {...props()} />);

    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    expect(await screen.findByText("前文暖黄，后文冷白")).toBeTruthy();
    expect(screen.getByText("第二段")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "编辑问题" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(await screen.findByRole("heading", { name: "编辑问题" })).toBeTruthy();
  });

  it("侧栏栏头标题与轮次操作按钮同时可达，互不遮挡", async () => {
    render(<ReviewPanel {...props()} />);
    const roundRow = await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });

    // 「编辑轮次」入口的渲染条件是已有选中轮次；首载自动选中由 commit 后的
    // effect 完成，并发调度下该 effect 可能尚未 flush。按真实路径点击轮次行，
    // 由 selectRound 在事件处理中同步落定选中状态，不依赖 effect 时序、延时或重试。
    fireEvent.click(roundRow);

    // jsdom 不做布局测量：此处断言操作入口在 DOM 中可达且未被禁用/隐藏；
    // 栏头纵向分层、标题不逐字竖排的视觉结论由窄容器截图复核。
    expect(screen.getByRole("heading", { name: "审校轮次" })).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "编辑轮次" }).disabled).toBe(false);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "新建轮次" }).disabled).toBe(false);
  });
});

describe("ReviewPanel 首次加载与失败", () => {
  it("首次加载中显示加载态，不出现空列表或 0 项", async () => {
    const pending = deferred<NovelReviewSnapshot>();
    api.novelReviewSnapshot.mockReturnValueOnce(pending.promise);
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("正在加载审校轮次…")).toBeTruthy();
    expect(screen.queryByText("还没有审校轮次")).toBeNull();

    act(() => pending.resolve(snapshotOf([round], [])));
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
  });

  it("首次加载失败可见错误与重试，不误判为空态", async () => {
    api.novelReviewSnapshot.mockRejectedValueOnce(new Error("快照读取失败"));
    render(<ReviewPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("快照读取失败");
    expect(screen.queryByText("还没有审校轮次")).toBeNull();

    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], []));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
  });

  it("主快照返回 null：从加载态切到页面错误与重试，不出现原始 TypeError", async () => {
    api.novelReviewSnapshot.mockResolvedValue(null);
    render(<ReviewPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("审校快照返回为空");
    expect(alert.textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("还没有审校轮次")).toBeNull();

    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], []));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
  });
});

describe("ReviewPanel 后台刷新与项目隔离", () => {
  it("刷新失败保留旧问题并显示 stale-error 提示", async () => {
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1 }], [issue()]),
    );
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" });

    api.novelReviewSnapshot.mockRejectedValue(new Error("暂时读不到"));
    act(() =>
      useAgentOperationsStore.setState({
        recent: [
          { id: "refresh-1", resourceKind: "novel.review_issue", projectId: "p1", status: "committed" } as AgentOperation,
        ],
      }),
    );

    await screen.findByText("审校数据刷新失败，正在显示上次加载的结果");
    expect(screen.getByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeTruthy();
  });

  it("切换项目后不闪现旧项目问题", async () => {
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1 }], [issue()]),
    );
    const view = render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" });

    view.rerender(<ReviewPanel {...props()} projectId="p2" />);
    await waitFor(() => expect(screen.queryByText("灯的颜色不一致")).toBeNull());
  });
});

describe("ReviewPanel 归档只读", () => {
  it("归档项目：写入口置灰并展示只读原因", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue()]));
    render(<ReviewPanel {...props({ archived: true })} />);
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });

    expect(screen.getByText(/项目已归档，仍可筛选问题/)).toBeTruthy();
    expect((await disabledButton("新建轮次")).disabled).toBe(true);
    expect((await disabledButton("编辑轮次")).disabled).toBe(true);
    expect((await disabledButton("记录问题")).disabled).toBe(true);
    for (const name of ["按严重度筛选", "按来源筛选", "按章节筛选"]) {
      expect(screen.getByRole<HTMLInputElement | HTMLButtonElement>("combobox", { name }).disabled).toBe(false);
    }
    fireEvent.click(screen.getByRole("combobox", { name: "按来源筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "规则检查" }));
    expect(await screen.findByText("当前筛选没有问题")).toBeTruthy();
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  });
});

describe("ReviewPanel 写操作反馈", () => {
  it("保存问题失败：可见错误并通知，草稿不被清空", async () => {
    const onNotice = vi.fn();
    api.novelReviewIssueSave.mockRejectedValue(new Error("保存网络异常"));
    render(<ReviewPanel {...props({ onNotice })} />);

    await screen.findByRole("button", { name: "记录问题" });
    fireEvent.click(screen.getByRole("button", { name: "记录问题" }));
    await screen.findByRole("heading", { name: "记录审校问题" });

    fireEvent.change(document.querySelector("#review-issue-title")!, {
      target: { value: "本地草稿标题" },
    });
    fireEvent.click(sectionButton("记录审校问题", "记录问题"));

    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("保存网络异常")),
    );
    expect((document.querySelector("#review-issue-title") as HTMLInputElement).value).toBe(
      "本地草稿标题",
    );
  });

  it("删除问题失败：错误走页内错误态与 onNotice error，轮次与问题列表、表单草稿保留，可再次重试", async () => {
    const onNotice = vi.fn();
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1 }], [issue()]),
    );
    api.novelReviewIssueDelete.mockRejectedValueOnce(new Error("删除网络异常"));
    render(<ReviewPanel {...props({ onNotice })} />);

    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑问题" }));
    fireEvent.click(sectionButton("编辑问题", "删除问题"));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除问题" }));

    // 错误走既有通道：页内错误态 + onNotice("error")，不伪装删除成功。
    await waitFor(() =>
      expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("删除网络异常")),
    );
    // 轮次列表、问题列表与编辑表单草稿保留，未被清空。
    expect(screen.getByRole("button", { name: "审校轮次 第一章连续性（验收）" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeTruthy();
    expect((document.querySelector("#review-issue-title") as HTMLInputElement).value).toBe(
      "灯的颜色不一致",
    );
    // 编辑态下页内错误渲染在问题表单区块内。
    expect(screen.getAllByText(/删除网络异常/).length).toBeGreaterThan(0);

    // 重试可用：确认框仍在，再次确认重新发起删除命令。
    const retryDialog = await screen.findByRole("dialog");
    fireEvent.click(within(retryDialog).getByRole("button", { name: "删除问题" }));
    await waitFor(() => expect(api.novelReviewIssueDelete).toHaveBeenCalledTimes(2));
  });

  it("删除问题：取消不调用接口，确认后调用删除接口", async () => {
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1 }], [issue()]),
    );
    render(<ReviewPanel {...props()} />);

    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    fireEvent.click(await screen.findByRole("button", { name: "编辑问题" }));
    fireEvent.click(sectionButton("编辑问题", "删除问题"));

    const dialog = await screen.findByRole("dialog");
    expect(api.novelReviewIssueDelete).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(api.novelReviewIssueDelete).not.toHaveBeenCalled();

    // 对话框取消只关闭确认层，表单仍在编辑态；再次从表单内发起删除。
    fireEvent.click(sectionButton("编辑问题", "删除问题"));
    const reopenDialog = await screen.findByRole("dialog");
    fireEvent.click(within(reopenDialog).getByRole("button", { name: "删除问题" }));
    await waitFor(() =>
      expect(api.novelReviewIssueDelete).toHaveBeenCalledWith("p1", "issue-1", 1, "review-preview"),
    );
  });
});

describe("ReviewPanel 组合筛选", () => {
  it("关键词、严重度、来源组合筛选，无结果可一键清除", async () => {
    const issueA = issue({
      id: "i-a",
      title: "灯光问题",
      severity: "high",
      source: "human",
      chapterId: "ch1",
      chapterTitle: "B 第一章",
    });
    const issueB = issue({
      id: "i-b",
      title: "时间线问题",
      severity: "low",
      source: "rule",
      chapterId: "ch2",
      chapterTitle: "第二章",
      description: "时间跳跃",
    });
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 2 }], [issueA, issueB]),
    );
    api.novelChapterList.mockResolvedValue({
      chapters: [
        chapterCh1,
        { ...chapterCh1, id: "ch2", title: "第二章", sortOrder: 1 },
      ],
    });
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校问题 灯光问题" });

    // 关键词匹配描述/标题/证据。
    fireEvent.change(screen.getByLabelText("搜索问题标题、描述或证据"), {
      target: { value: "时间线" },
    });
    await screen.findByRole("button", { name: "审校问题 时间线问题" });
    expect(screen.queryByRole("button", { name: "审校问题 灯光问题" })).toBeNull();

    fireEvent.change(screen.getByLabelText("搜索问题标题、描述或证据"), {
      target: { value: "" },
    });

    // 严重度 = 高。
    fireEvent.click(screen.getByRole("combobox", { name: "按严重度筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "高" }));
    await screen.findByRole("button", { name: "审校问题 灯光问题" });
    expect(screen.queryByRole("button", { name: "审校问题 时间线问题" })).toBeNull();

    // 来源 = 规则检查：与严重度叠加后无匹配。
    fireEvent.click(screen.getByRole("combobox", { name: "按来源筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "规则检查" }));
    await screen.findByText("当前筛选没有问题");

    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    await screen.findByRole("button", { name: "审校问题 灯光问题" });
    await screen.findByRole("button", { name: "审校问题 时间线问题" });
  });
});
