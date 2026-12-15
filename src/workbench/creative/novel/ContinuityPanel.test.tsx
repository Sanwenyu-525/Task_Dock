/**
 * @vitest-environment jsdom
 */
//! Phase 5 连续性面板：空态运行、证据展示、状态动作必填原因。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelContinuityFindingDelete: vi.fn(),
  novelContinuityFindingDeletePreview: vi.fn(),
  novelContinuityFindingUpdate: vi.fn(),
  novelContinuityRun: vi.fn(),
  novelContinuitySnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

import { ContinuityPanel } from "./ContinuityPanel";
import { props, finding, snapshot } from "./continuityCliFixtures";

beforeEach(() => {
  vi.clearAllMocks();
  act(() => useAgentOperationsStore.setState({ recent: [] }));
  api.novelChapterList.mockResolvedValue({
    chapters: [
      {
        id: "ch1",
        projectId: "p1",
        volumeId: null,
        title: "B 第一章",
        wordCount: 92,
        sortOrder: 0,
        createdAt: "2026-11-27T09:00:00+08:00",
        updatedAt: "2026-11-27T09:00:00+08:00",
      },
    ],
  });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot());
  api.novelContinuityRun.mockResolvedValue({
    run: {
      id: "run-1",
      projectId: "p1",
      scopeKind: "book",
      scopeId: null,
      scopeName: "全书",
      ruleIds: [],
      source: "mixed",
      status: "completed",
      findingsTotal: 1,
      newCount: 1,
      staleCount: 0,
      error: "",
      startedAt: "2026-11-27T12:00:00+08:00",
      endedAt: "2026-11-27T12:00:01+08:00",
      createdAt: "2026-11-27T12:00:00+08:00",
    },
    createdCount: 1,
    refreshedCount: 0,
    staleCount: 0,
  });
  api.novelContinuityFindingUpdate.mockResolvedValue({ ok: true });
  api.novelContinuityFindingDelete.mockResolvedValue({ ok: true });
  api.novelContinuityFindingDeletePreview.mockImplementation(async (projectId, id) => ({
    projectId, target: finding({ id, status: "dismissed" }), canDelete: true, previewHash: "continuity-preview", impact: { evidenceDeleted: 1, historyEntriesDeleted: 2 },
  }));
});

afterEach(cleanup);

describe("ContinuityPanel", () => {
  it("空态可运行检查，完成后展示带证据的 Finding 与来源标签", async () => {
    render(<ContinuityPanel {...props()} />);
    expect(await screen.findByText("还没有检查结果")).toBeTruthy();

    const runButton = screen.getByRole("button", { name: "运行检查" });
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    fireEvent.click(runButton);

    await waitFor(() => expect(api.novelContinuityRun).toHaveBeenCalledTimes(1));
    const [, scopeKind, scopeId, rules] = api.novelContinuityRun.mock.calls[0];
    expect(scopeKind).toBe("book");
    expect(scopeId).toBeNull();
    expect(rules).toHaveLength(2);
    expect(await screen.findByRole("button", {
      name: "连续性问题 线索「铜钥匙」已标记回收但没有实际位置",
    })).toBeTruthy();
    expect(screen.getAllByText("确定性").length).toBeGreaterThan(0);
    expect(screen.getByText("证据（1）")).toBeTruthy();
    expect(screen.getAllByText("铜钥匙").length).toBeGreaterThan(0);
  });

  it("接受 Finding 必须填写原因，写调用携带原因并刷新状态", async () => {
    const initial = finding();
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([initial]));
    render(<ContinuityPanel {...props()} />);
    expect(await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "接受" }));
    expect(await screen.findByText("请填写处理原因，便于以后复核。")).toBeTruthy();
    expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();

    const reason = screen.getByLabelText(/处理原因/);
    fireEvent.change(reason, { target: { value: "作者确认这条线索确实已回收，补上实际位置。" } });
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([finding({ status: "accepted" })]),
    );
    fireEvent.click(screen.getByRole("button", { name: "接受" }));

    await waitFor(() => expect(api.novelContinuityFindingUpdate).toHaveBeenCalledTimes(1));
    expect(api.novelContinuityFindingUpdate.mock.calls[0]).toEqual([
      "p1",
      "f1",
      "accepted",
      "作者确认这条线索确实已回收，补上实际位置。",
      1,
    ]);
    expect(screen.getAllByText("已接受").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "标记已修复" })).toBeTruthy();
  });

  it("归档项目只读：运行按钮禁用且显示原因", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    render(<ContinuityPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档；可以查看历史 Finding/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "运行检查" })).toHaveProperty("disabled", true);
    expect(screen.queryByRole("button", { name: "接受" })).toBeNull();
  });

  it("结果统计映射真实严重度计数，不为未接入项造数", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([
        finding({ id: "f-high", severity: "high" }),
        finding({ id: "f-mid", severity: "medium", title: "普通描述前后不一致" }),
      ]),
    );
    render(<ContinuityPanel {...props()} />);
    expect(await screen.findByText("严重问题")).toBeTruthy();
    expect(screen.getByText("一般问题")).toBeTruthy();
    expect(screen.getByText("建议优化")).toBeTruthy();
    expect(screen.getByText("总计 2")).toBeTruthy();
    // 通过项没有真实数据源：不渲染 0，也不放占位瓦片。
    expect(screen.queryByText(/通过项/)).toBeNull();
  });

  it("筛选已修复状态，列表只保留终态 Finding 与状态徽标", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([
        finding({ id: "f-new", status: "new" }),
        finding({ id: "f-fixed", status: "fixed", title: "已修复的旧问题" }),
      ]),
    );
    render(<ContinuityPanel {...props()} />);
    await screen.findByRole("button", {
      name: "连续性问题 线索「铜钥匙」已标记回收但没有实际位置",
    });

    fireEvent.click(screen.getByRole("button", { name: "已修复" }));
    expect(
      screen.queryByRole("button", {
        name: "连续性问题 线索「铜钥匙」已标记回收但没有实际位置",
      }),
    ).toBeNull();
    expect(
      await screen.findByRole("button", { name: "连续性问题 已修复的旧问题" }),
    ).toBeTruthy();
    expect(screen.getAllByText("已修复").length).toBeGreaterThan(0);
  });

  it("证据卡片展示真实摘录，无摘录时明确提示暂无可展示片段", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([
        finding({
          id: "f-ev",
          evidence: [
            {
              id: "e1",
              projectId: "p1",
              findingId: "f-ev",
              refType: "chapter",
              refId: "ch2",
              role: "chapter",
              label: "第 2 章《熟悉的球场》",
              excerpt: "至少需要两周的恢复时间。",
              createdAt: "2026-11-27T12:00:00+08:00",
            },
            {
              id: "e2",
              projectId: "p1",
              findingId: "f-ev",
              refType: "scene",
              refId: "sc1",
              role: "scene",
              label: "北门夜战",
              excerpt: "",
              createdAt: "2026-11-27T12:00:00+08:00",
            },
          ],
        }),
      ]),
    );
    render(<ContinuityPanel {...props()} />);
    expect(await screen.findByText("至少需要两周的恢复时间。")).toBeTruthy();
    expect(screen.getByText("暂无可展示片段。")).toBeTruthy();
  });

  it("未接入的影响范围、处理人与修复建议不出现假数据", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    render(<ContinuityPanel {...props()} />);
    await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    });
    expect(screen.getAllByText("暂未提供").length).toBeGreaterThan(0);
    expect(screen.getByText("独立原因分析与一键修复暂未接入")).toBeTruthy();
    expect(
      screen.getByText("请在「处理与记录」中确认接受、驳回或标记已修复。"),
    ).toBeTruthy();
    expect(screen.queryByText(/通过率/)).toBeNull();
    expect(screen.queryByRole("button", { name: /一键应用/ })).toBeNull();
  });

  it("真实完成记录 0 问题：明确显示本次所选规则与运行范围", async () => {
    const clean = snapshot();
    clean.summary.lastRunAt = "2026-11-27T12:00:00+08:00";
    clean.summary.lastRunScope = "全书";
    clean.runs = [{ id: "run-clean", projectId: "p1", scopeKind: "book", scopeId: null, scopeName: "全书",
      ruleIds: ["thread.resolved_without_actual"], source: "deterministic", status: "completed", findingsTotal: 0,
      newCount: 0, staleCount: 0, error: "", startedAt: clean.summary.lastRunAt, endedAt: clean.summary.lastRunAt, createdAt: clean.summary.lastRunAt }];
    api.novelContinuitySnapshot.mockResolvedValue(clean);
    render(<ContinuityPanel {...props()} />);

    expect(await screen.findByText("本次所选规则未检出问题")).toBeTruthy();
    expect(screen.getByText(/本次运行所选 1 条规则/)).toBeTruthy();
    // 通过态不是空数据态：不显示「还没有检查结果」，也不给运行按钮的假主操作。
    expect(screen.queryByText("还没有检查结果")).toBeNull();
  });

  it("按状态分组，低风险建议与严重问题分开列出", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([
        finding({ id: "f-high", severity: "high", title: "严重：线索缺回收位置" }),
        finding({ id: "f-low", severity: "low", title: "建议：线索缺少设置位置" }),
      ]),
    );
    render(<ContinuityPanel {...props()} />);

    const group = await screen.findByRole("region", { name: "待处理问题" });
    expect(within(group).getByText("严重：线索缺回收位置")).toBeTruthy();
    expect(within(group).getByText("建议优化（低风险，不阻断）")).toBeTruthy();
    expect(within(group).getByText("建议：线索缺少设置位置")).toBeTruthy();
  });

  it("只有已驳回 / 已修复 / 需复核显示删除，并二次确认后调用删除命令", async () => {
    const accepted = finding({ id: "f-accepted", status: "accepted", title: "已接受的问题" });
    const dismissed = finding({ id: "f-dismissed", status: "dismissed", title: "已驳回的问题" });
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([accepted, dismissed]));
    render(<ContinuityPanel {...props()} />);

    // 默认「待处理」筛选只含已接受；处理中的问题没有删除入口。
    await screen.findByRole("heading", { name: "已接受的问题" });
    expect(screen.queryByRole("button", { name: /删除这条已处理问题/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(await screen.findByRole("button", { name: "连续性问题 已驳回的问题" }));

    const deleteButton = await screen.findByRole("button", { name: /删除这条已处理问题/ });
    fireEvent.click(deleteButton);
    expect(await screen.findByText(/1 条证据、2 条状态历史/)).toBeTruthy();

    api.novelContinuitySnapshot.mockResolvedValue(snapshot([accepted]));
    fireEvent.click(screen.getByRole("button", { name: "删除问题" }));

    await waitFor(() =>
      expect(api.novelContinuityFindingDelete).toHaveBeenCalledWith("p1", "f-dismissed", 1, "continuity-preview"),
    );
  });

  it("辅助章节读取失败只降级范围选择器，Finding 与证据仍可用", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    render(<ContinuityPanel {...props()} />);

    expect(await screen.findByText("范围选择器已降级")).toBeTruthy();
    expect(await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    })).toBeTruthy();
    expect(screen.getByText("证据（1）")).toBeTruthy();
  });

  it("首屏加载失败后重试重新拉取快照与章节，不整窗 reload", async () => {
    api.novelContinuitySnapshot.mockRejectedValueOnce(new Error("快照读取失败"));
    render(<ContinuityPanel {...props()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/快照读取失败/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    // 局部重新加载：页面正常出现，数据源按当前项目重新请求。
    expect(await screen.findByText("还没有检查结果")).toBeTruthy();
    expect(api.novelContinuitySnapshot).toHaveBeenCalledTimes(2);
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelScenePlanningSnapshot).toHaveBeenCalledTimes(2);
  });

  it("主快照返回 null：页面级错误与重试，不出现原始 TypeError、不停在加载态", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(null);
    render(<ContinuityPanel {...props()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("连续性快照返回为空");
    expect(alert.textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("正在加载连续性检查…")).toBeNull();

    api.novelContinuitySnapshot.mockResolvedValue(snapshot());
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有检查结果")).toBeTruthy();
  });

  it("首次加载中只显示加载指示，不先渲染空列表或 0 统计", () => {
    api.novelContinuitySnapshot.mockReturnValue(new Promise(() => {}));
    render(<ContinuityPanel {...props()} />);

    expect(screen.getByText("正在加载连续性检查…")).toBeTruthy();
    expect(screen.queryByText("还没有检查结果")).toBeNull();
    expect(screen.queryByText("总计 0")).toBeNull();
  });

  it("后台刷新保留旧数据：刷新中显示指示，失败后保留旧 Finding 并可重试", async () => {
    let rejectSecond!: (reason?: unknown) => void;
    const second = new Promise((_resolve, reject) => { rejectSecond = reject; });
    api.novelContinuitySnapshot
      .mockResolvedValueOnce(snapshot([finding()]))
      .mockReturnValueOnce(second)
      .mockResolvedValue(snapshot([finding()]));

    render(<ContinuityPanel {...props()} />);
    await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    });

    act(() =>
      useAgentOperationsStore.setState({
        recent: [
          { id: "op-refresh", resourceKind: "novel.continuity_finding", projectId: "p1", status: "committed" } as AgentOperation,
        ],
      }),
    );

    // 刷新中：旧 Finding 仍在，同时出现刷新指示，不替换成空白。
    await screen.findByText("正在更新连续性数据…");
    expect(
      screen.getByRole("heading", { name: "线索「铜钥匙」已标记回收但没有实际位置" }),
    ).toBeTruthy();

    rejectSecond(new Error("快照刷新失败"));
    expect(
      await screen.findByText("连续性数据刷新失败，正在显示上次加载的结果"),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "线索「铜钥匙」已标记回收但没有实际位置" }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(api.novelContinuitySnapshot).toHaveBeenCalledTimes(3));
    expect(
      screen.getByRole("heading", { name: "线索「铜钥匙」已标记回收但没有实际位置" }),
    ).toBeTruthy();
  });

  it.each([false, true])("刷新移除当前检查章节时不替换目标，已有检查结果：%s", async (hasExistingResult) => {
    const chapterA = { id: "ch1", projectId: "p1", volumeId: null, title: "B 第一章", wordCount: 92, sortOrder: 0,
      createdAt: "2026-11-27T09:00:00+08:00", updatedAt: "2026-11-27T09:00:00+08:00" };
    const chapterB = { ...chapterA, id: "ch2", title: "B 第二章", sortOrder: 1 };
    api.novelChapterList.mockResolvedValue({ chapters: [chapterA, chapterB] });
    api.novelContinuitySnapshot.mockResolvedValue(snapshot(hasExistingResult ? [finding()] : [], 1));
    render(<ContinuityPanel {...props()} />);

    fireEvent.click(await screen.findByRole("combobox", { name: "检查范围" }));
    fireEvent.click(await screen.findByRole("option", { name: "章节" }));
    const target = screen.getByRole("combobox", { name: "检查章节" });
    expect(target.textContent).toContain("B 第一章");
    fireEvent.click(target);
    fireEvent.click(await screen.findByRole("option", { name: "B 第二章" }));
    expect(target.textContent).toContain("B 第二章");

    api.novelChapterList.mockResolvedValue({ chapters: [chapterA] });
    act(() => useAgentOperationsStore.setState({ recent: [
      { id: "op-remove-scope-ch2", resourceKind: "novel.chapter", projectId: "p1", status: "committed" } as AgentOperation,
    ] }));
    expect(await screen.findByText("当前没有有效检查对象，请选择章节后再运行。")).toBeTruthy();
    expect(target.textContent).not.toContain("B 第一章");
    const run = screen.getByRole("button", { name: "运行检查" });
    expect(run).toHaveProperty("disabled", true);
    fireEvent.click(run);
    expect(api.novelContinuityRun).not.toHaveBeenCalled();

    fireEvent.click(target);
    fireEvent.click(await screen.findByRole("option", { name: "B 第一章" }));
    expect(run).toHaveProperty("disabled", false);
    fireEvent.click(run);
    await waitFor(() => expect(api.novelContinuityRun).toHaveBeenCalledExactlyOnceWith(
      "p1", "chapter", "ch1", expect.any(Array), 1,
    ));
  });

  it("筛选无结果时给出无结果态与清空入口，不退回首次创建引导", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([
        finding({ id: "f-new", status: "new" }),
        finding({ id: "f-fixed", status: "fixed", title: "已修复的旧问题" }),
      ]),
    );
    render(<ContinuityPanel {...props()} />);
    await screen.findByRole("button", {
      name: "连续性问题 线索「铜钥匙」已标记回收但没有实际位置",
    });

    fireEvent.click(screen.getByRole("button", { name: "已驳回" }));
    expect(await screen.findByText("当前筛选没有问题")).toBeTruthy();
    expect(screen.queryByText("还没有检查结果")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(
      await screen.findByRole("button", { name: "连续性问题 已修复的旧问题" }),
    ).toBeTruthy();
  });

  it("切换项目后旧项目 Finding 不残留，请求按新项目发出", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    const view = render(<ContinuityPanel {...props({ projectId: "p1" })} />);
    await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    });

    api.novelContinuitySnapshot.mockResolvedValue(snapshot());
    view.rerender(<ContinuityPanel {...props({ projectId: "p2" })} />);
    await waitFor(() => expect(api.novelContinuitySnapshot).toHaveBeenLastCalledWith("p2"));
    await screen.findByText("还没有检查结果");
    expect(
      screen.queryByRole("heading", { name: "线索「铜钥匙」已标记回收但没有实际位置" }),
    ).toBeNull();
  });

  it("状态更新失败时页内可见错误，原因草稿与选中 Finding 保留", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()]));
    api.novelContinuityFindingUpdate.mockRejectedValue(new Error("版本冲突"));
    render(<ContinuityPanel {...props()} />);
    await screen.findByRole("heading", {
      name: "线索「铜钥匙」已标记回收但没有实际位置",
    });

    const reason = screen.getByLabelText(/处理原因/);
    fireEvent.change(reason, { target: { value: "正在核对的原因" } });
    fireEvent.click(screen.getByRole("button", { name: "接受" }));

    expect(await screen.findByText("版本冲突")).toBeTruthy();
    expect((screen.getByLabelText(/处理原因/) as HTMLTextAreaElement).value).toBe(
      "正在核对的原因",
    );
    expect(
      screen.getByRole("heading", { name: "线索「铜钥匙」已标记回收但没有实际位置" }),
    ).toBeTruthy();
    // 更新失败不串到删除通道：删除命令未被调用，也不出现删除侧提示。
    expect(api.novelContinuityFindingDelete).not.toHaveBeenCalled();
  });

  it("删除 Finding 失败：错误提示可见，Finding 与详情保留；不串到更新通道，可再次重试", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(
      snapshot([finding({ id: "f-del", status: "dismissed", title: "已驳回待删除的问题" })]),
    );
    api.novelContinuityFindingDelete.mockRejectedValueOnce(new Error("删除网络异常"));
    render(<ContinuityPanel {...props()} />);

    fireEvent.click(await screen.findByRole("button", { name: "全部" }));
    fireEvent.click(await screen.findByRole("button", { name: "连续性问题 已驳回待删除的问题" }));
    fireEvent.click(await screen.findByRole("button", { name: /删除这条已处理问题/ }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除问题" }));

    // 删除失败提示走页面级 alert；不伪装删除成功。
    expect(await screen.findByText("删除网络异常")).toBeTruthy();
    // Finding 列表与详情保留，未被清空。
    expect(screen.getByRole("button", { name: "连续性问题 已驳回待删除的问题" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "已驳回待删除的问题" })).toBeTruthy();
    // 不串到更新通道：更新命令未被调用。
    expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();

    // 重试可用：确认框仍在，再次确认重新发起删除命令。
    const retryDialog = await screen.findByRole("dialog");
    fireEvent.click(within(retryDialog).getByRole("button", { name: "删除问题" }));
    await waitFor(() => expect(api.novelContinuityFindingDelete).toHaveBeenCalledTimes(2));
  });

  it("归档项目空集合：运行入口禁用并展示只读原因", async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot());
    render(<ContinuityPanel {...props({ archived: true })} />);

    const runButton = await screen.findByRole("button", { name: "运行检查" });
    expect(runButton).toHaveProperty("disabled", true);
    expect(screen.getByText(/项目已归档/)).toBeTruthy();
  });
});
