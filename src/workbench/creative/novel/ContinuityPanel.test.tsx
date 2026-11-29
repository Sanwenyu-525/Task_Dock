/**
 * @vitest-environment jsdom
 */
//! Phase 5 连续性面板：空态运行、证据展示、状态动作必填原因。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelContinuityFindingDelete: vi.fn(),
  novelContinuityFindingUpdate: vi.fn(),
  novelContinuityRun: vi.fn(),
  novelContinuitySnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import { ContinuityPanel } from "./ContinuityPanel";
import type { NovelContinuityFinding, NovelContinuitySnapshot } from "./continuity";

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

function finding(overrides: Partial<NovelContinuityFinding> = {}): NovelContinuityFinding {
  return {
    id: "f1",
    projectId: "p1",
    ruleId: "thread.resolved_without_actual",
    ruleVersion: 1,
    ruleTitle: "已回收线索缺少实际位置",
    source: "deterministic",
    severity: "high",
    confidence: 0.95,
    title: "线索「铜钥匙」已标记回收但没有实际位置",
    explanation: "Story Thread 状态为 resolved，但没有指向现存章节或场景的实际回收关联。",
    targetType: "thread",
    targetId: "t1",
    targetLabel: "铜钥匙",
    scopeChapterId: null,
    scopeSceneId: null,
    scopeChapterTitle: "",
    scopeSceneTitle: "",
    status: "new",
    fingerprint: "fp",
    firstSeenAt: "2026-11-27T12:00:00+08:00",
    lastSeenAt: "2026-11-27T12:00:00+08:00",
    statusReason: "规则检出",
    createdAt: "2026-11-27T12:00:00+08:00",
    updatedAt: "2026-11-27T12:00:00+08:00",
    evidence: [
      {
        id: "e1",
        projectId: "p1",
        findingId: "f1",
        refType: "thread",
        refId: "t1",
        role: "thread",
        label: "铜钥匙",
        excerpt: "",
        createdAt: "2026-11-27T12:00:00+08:00",
      },
    ],
    history: [
      {
        id: "h1",
        projectId: "p1",
        findingId: "f1",
        fromStatus: "",
        toStatus: "new",
        reason: "规则检出",
        changedAt: "2026-11-27T12:00:00+08:00",
      },
    ],
    ...overrides,
  };
}

function snapshot(findings: NovelContinuityFinding[] = []): NovelContinuitySnapshot {
  return {
    findings,
    runs: [],
    summary: {
      total: findings.length,
      newCount: findings.filter((item) => item.status === "new").length,
      accepted: findings.filter((item) => item.status === "accepted").length,
      dismissed: findings.filter((item) => item.status === "dismissed").length,
      fixed: findings.filter((item) => item.status === "fixed").length,
      stale: findings.filter((item) => item.status === "stale").length,
      high: findings.filter((item) => item.severity === "high").length,
      medium: findings.filter((item) => item.severity === "medium").length,
      low: findings.filter((item) => item.severity === "low").length,
      lastRunAt: findings.length ? "2026-11-27T12:00:00+08:00" : "",
      lastRunScope: findings.length ? "全书" : "",
    },
    rules: [
      {
        id: "thread.resolved_without_actual",
        version: 1,
        title: "已回收线索缺少实际位置",
        source: "deterministic",
        severity: "high",
        confidence: 0.95,
        description: "Story Thread 状态为 resolved，但没有有效的实际回收位置。",
      },
      {
        id: "thread.no_setup_position",
        version: 1,
        title: "线索没有设置位置",
        source: "heuristic",
        severity: "low",
        confidence: 0.4,
        description: "未回收线索没有任何有效 setup 关联。",
      },
    ],
  } as unknown as NovelContinuitySnapshot;
}

beforeEach(() => {
  vi.clearAllMocks();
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
    expect(
      screen.getByText(
        "暂未提供独立的原因分析与一键修复建议；请在「处理与记录」中确认接受、驳回或标记已修复。",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/通过率/)).toBeNull();
    expect(screen.queryByRole("button", { name: /一键应用/ })).toBeNull();
  });

  it("运行过且 0 问题：明确显示本次检查通过与运行范围", async () => {
    const clean = snapshot();
    clean.summary.lastRunAt = "2026-11-27T12:00:00+08:00";
    clean.summary.lastRunScope = "全书";
    api.novelContinuitySnapshot.mockResolvedValue(clean);
    render(<ContinuityPanel {...props()} />);

    expect(await screen.findByText("本次检查通过")).toBeTruthy();
    expect(screen.getByText(/2 条规则均未发现新问题/)).toBeTruthy();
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
    expect(await screen.findByText("删除这条连续性问题？")).toBeTruthy();

    api.novelContinuitySnapshot.mockResolvedValue(snapshot([accepted]));
    fireEvent.click(screen.getByRole("button", { name: "删除问题" }));

    await waitFor(() =>
      expect(api.novelContinuityFindingDelete).toHaveBeenCalledWith("p1", "f-dismissed"),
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
});
