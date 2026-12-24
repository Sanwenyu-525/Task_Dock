// @vitest-environment jsdom
import { useState } from "react";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleItem, lifecyclePage, lifecycleQuality, lifecycleRelease } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleRoadmap: vi.fn(), queryLifecycleQuality: vi.fn(), queryLifecycleQualityQueue: vi.fn(),
  acceptLifecycleFeature: vi.fn(), queryLifecycleItemQuality: vi.fn(), acceptLifecycleItem: vi.fn(),
  queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn(), queryLifecycleItems: vi.fn(), dwsGitRiskProbe: vi.fn() }));
vi.mock("../ipc", async (original) => ({ ...await original<typeof import("../ipc")>(), dwsGitRiskProbe: api.dwsGitRiskProbe }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleItems: api.queryLifecycleItems,
}));
import LifecycleRoadmapView from "./LifecycleRoadmapView";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import LifecycleItemQualityPanel from "./LifecycleItemQualityPanel";
import { LifecycleQualityPage } from "./LifecycleBusinessPages";
import LifecycleQualityView from "./LifecycleQualityView";
import LifecycleReleasesView from "./LifecycleReleasesView";
import { releaseCandidateFixture } from "./lifecycleFixtures.testHelpers";
import { LifecycleToolbar, type LifecycleFilters } from "./LifecycleViews";

beforeEach(() => { vi.resetAllMocks(); api.queryLifecycleItems.mockResolvedValue(lifecyclePage()); });
afterEach(cleanup);

describe("真实排期、人工验收与版本事实", () => {
  it("路线图只为真实起止日期画区间，缺开始日期为标记，无日期为待排程并保留原计划导航", async () => {
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 3, truncated: false, rows: [
      { id: "phase-a", kind: "phase", title: "联调阶段", planningProjectId: "old-plan", startAt: "2026-12-01", dueAt: "2026-12-08", dependsOn: [] },
      { id: "feature-a", kind: "feature", title: "预览功能", planningProjectId: "plan-a", startAt: null, dueAt: "2026-12-09", dependsOn: [] },
      { id: "task-a", kind: "task", title: "待排程任务", planningProjectId: "plan-a", startAt: null, dueAt: null, dependsOn: [] },
    ] });
    const onPlans = vi.fn(); const onOpen = vi.fn();
    const { container } = render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a", planScope: "history" }} active revision={0}
      onSelect={vi.fn()} onOpen={onOpen} onPlans={onPlans} />);
    await screen.findByRole("button", { name: "联调阶段" });
    expect(container.querySelectorAll(".lifecycle-date-range")).toHaveLength(1);
    expect(container.querySelectorAll(".lifecycle-date-point")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "联调阶段" }));
    expect(onPlans).toHaveBeenCalledWith("old-plan", "phase-a");
    const pendingTitle = within(screen.getByRole("region", { name: "待排程" })).getByRole("button", { name: "待排程任务" });
    fireEvent.click(pendingTitle);
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "task", id: "task-a", planningProjectId: "plan-a" }), pendingTitle,
    );
  });

  it("质量页缺证据时仍可如实登记阻塞，必填快照和说明，不会伪造通过", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality(); quality.evidence = []; quality.unavailableSources = ["交接台账"];
    api.queryLifecycleQuality.mockResolvedValue(quality); api.acceptLifecycleFeature.mockResolvedValue("review-a");
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "适用代码或构建快照" }));
    await user.click(screen.getByRole("button", { name: "取消登记" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "登记人工验收" }));
    await user.keyboard("{Enter}");
    expect(screen.getByText(/部分来源读取失败：交接台账/)).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    expect(screen.getByRole("option", { name: "通过" }).getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("option", { name: "阻塞" }));
    const save = screen.getByRole("button", { name: "确认登记人工验收" });
    expect(save).toHaveProperty("disabled", true);
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "commit-abc");
    await user.type(screen.getByRole("textbox", { name: "说明或豁免理由" }), "需要补充人工设备验证");
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
    await user.click(save);
    await waitFor(() => expect(api.acceptLifecycleFeature).toHaveBeenCalledWith("root-a", "feature-a", expect.objectContaining({
      expectedRevision: 4, criteriaVersion: "criteria-1", scopeVersion: "scope-1", codeSnapshot: "commit-abc",
      results: [{ criterion: "切换后保留选择", verdict: "blocked", evidenceKind: "", evidenceId: "", note: "需要补充人工设备验证" }],
    })));
  });

  it("人工通过必须明确绑定可读证据，历史证据优先展示保存时标题", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality();
    quality.history = [{ id: "history-a", featureRevision: 3, criteriaVersion: "old", codeSnapshot: "old-code", actor: "人工", at: "2026-12-03",
      current: false, results: [{ criterion: "旧标准", verdict: "pass", evidenceKind: "acceptance", evidenceId: "gone",
        evidenceTitle: "旧版回归快照标题", note: "当时人工确认" }] }];
    api.queryLifecycleQuality.mockResolvedValue(quality); api.acceptLifecycleFeature.mockResolvedValue("review-a");
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: "通过" }));
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "build-a");
    expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("combobox", { name: "第 1 项证据" }));
    await user.click(screen.getByRole("option", { name: "人工回归记录" }));
    await user.click(screen.getByRole("button", { name: "确认登记人工验收" }));
    await waitFor(() => expect(api.acceptLifecycleFeature.mock.calls[0][2].results[0]).toEqual(expect.objectContaining({
      verdict: "pass", evidenceKind: "acceptance", evidenceId: "record-a",
    })));
    await user.click(screen.getByRole("button", { name: /历史快照，当前范围需重新核对/ }));
    expect(screen.getByText(/旧版回归快照标题/)).toBeTruthy();
  });

  it("质量待办为空时给真实规划入口，不凭空生成验收或计划", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ features: [], total: 0, truncated: false }); const onPlans = vi.fn();
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} selected={null} active revision={0} readOnly={false}
      onSelect={vi.fn()} onClear={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={onPlans} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "前往规划创建功能与标准" }));
    expect(onPlans).toHaveBeenCalled(); expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
  });

  it("同名标准保留各自输入，代码探测仅显式执行，范围变更后保留草稿并重新核对", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality(); quality.criteria = "重复标准\n\n重复标准";
    const latest = { ...quality, scopeVersion: "scope-new" };
    let finishProbe!: (result: { risk: { persisted: boolean; history: { dirtyCount: number }[] } }) => void;
    const probeReply = new Promise<Parameters<typeof finishProbe>[0]>((resolve) => { finishProbe = resolve; });
    let finishRefresh!: (result: typeof quality) => void;
    const refreshReply = new Promise<typeof quality>((resolve) => { finishRefresh = resolve; });
    api.queryLifecycleQuality.mockResolvedValueOnce(quality).mockReturnValueOnce(refreshReply)
      .mockResolvedValue(latest);
    api.dwsGitRiskProbe.mockReturnValueOnce(probeReply);
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    expect(screen.getAllByRole("group", { name: "重复标准" })).toHaveLength(2);
    for (const index of [1, 2]) {
      await user.click(screen.getByRole("combobox", { name: `第 ${index} 项人工结论` }));
      await user.click(screen.getByRole("option", { name: "阻塞" }));
    }
    const notes = screen.getAllByRole("textbox", { name: "说明或豁免理由" });
    await user.type(notes[0], "第一项核对说明"); await user.type(notes[1], "第二项核对说明");
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "explicit-snapshot");
    expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", false);
    expect(api.dwsGitRiskProbe).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "更新代码快照" }));
    await waitFor(() => expect(api.dwsGitRiskProbe).toHaveBeenCalledWith("root-a"));
    const submit = screen.getByRole("button", { name: "确认登记人工验收" });
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(submit);
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
    await act(async () => { finishProbe({ risk: { persisted: true, history: [{ dirtyCount: 2 }] } }); });
    await screen.findByText("正在刷新验收范围");
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(submit);
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
    await act(async () => { finishRefresh(latest); });
    await screen.findByText("读取范围已变化。草稿仍保留，请读取最新范围后再次核对。");
    expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", true);
    expect(notes[0]).toHaveProperty("value", "第一项核对说明"); expect(notes[1]).toHaveProperty("value", "第二项核对说明");
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", false));
  });

  it.each(["探测失败", "范围刷新失败"])("%s后保留人工验收草稿并按已确认范围恢复提交", async (failure) => {
    const user = userEvent.setup();
    const quality = lifecycleQuality();
    const refreshFails = failure === "范围刷新失败";
    let failRequest!: (reason: Error) => void;
    const failedReply = new Promise<never>((_resolve, reject) => { failRequest = reject; });
    let finishRetry!: (value: typeof quality) => void;
    const retryReply = new Promise<typeof quality>((resolve) => { finishRetry = resolve; });
    api.queryLifecycleQuality.mockResolvedValueOnce(quality).mockResolvedValue(quality);
    if (refreshFails) {
      api.dwsGitRiskProbe.mockResolvedValueOnce({ risk: { persisted: true, history: [] } });
      api.queryLifecycleQuality.mockReturnValueOnce(failedReply).mockReturnValueOnce(retryReply);
    } else {
      api.dwsGitRiskProbe.mockReturnValueOnce(failedReply);
    }
    api.acceptLifecycleFeature.mockResolvedValue("review-recovered");
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: "阻塞" }));
    const snapshot = screen.getByRole("textbox", { name: "适用代码或构建快照" });
    const note = screen.getByRole("textbox", { name: "说明或豁免理由" });
    await user.type(snapshot, "review-build");
    await user.type(note, "原人工核对说明");
    const submit = screen.getByRole("button", { name: "确认登记人工验收" });
    expect(submit).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "更新代码快照" }));
    await screen.findByText(refreshFails ? "正在刷新验收范围" : "正在探测代码…");
    expect(submit).toHaveProperty("disabled", true);

    await act(async () => { failRequest(new Error(refreshFails ? "范围读取超时" : "探测超时")); });
    if (refreshFails) {
      await screen.findByText("刷新失败，正在显示上次读取的验收范围");
      expect(screen.getByText("范围读取超时")).toBeTruthy();
      expect(submit).toHaveProperty("disabled", true);
      await user.click(submit);
      expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();

      await user.click(screen.getByRole("button", { name: "重试" }));
      await screen.findByText("正在刷新验收范围");
      expect(submit).toHaveProperty("disabled", true);
      await user.click(submit);
      expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
      await act(async () => { finishRetry({ ...quality }); });
      expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(3);
    } else {
      await screen.findByText("代码探测失败：探测超时");
      expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(1);
    }

    await waitFor(() => expect(submit).toHaveProperty("disabled", false));
    expect(snapshot).toHaveProperty("value", "review-build");
    expect(note).toHaveProperty("value", "原人工核对说明");
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
    await user.click(submit);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledWith("root-a", "feature-a", expect.objectContaining({
      expectedRevision: quality.revision, criteriaVersion: quality.criteriaVersion, scopeVersion: quality.scopeVersion,
      codeSnapshot: "review-build", results: [expect.objectContaining({ verdict: "blocked", note: "原人工核对说明" })],
    }));
  });

  it("冲突后重读发现验收范围已只读，解释禁用原因并保留草稿", async () => {
    const user = userEvent.setup();
    const quality = lifecycleQuality();
    let finishReload!: (value: typeof quality) => void;
    const reloaded = new Promise<typeof quality>((resolve) => { finishReload = resolve; });
    api.queryLifecycleQuality.mockResolvedValueOnce(quality).mockReturnValueOnce(reloaded);
    api.acceptLifecycleFeature.mockRejectedValueOnce({ code: "CONFLICT", message: "验收范围已变" });
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);

    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: "阻塞" }));
    const snapshot = screen.getByRole("textbox", { name: "适用代码或构建快照" });
    const note = screen.getByRole("textbox", { name: "说明或豁免理由" });
    await user.type(snapshot, "review-build");
    await user.type(note, "请保留这份核对草稿");
    const submit = screen.getByRole("button", { name: "确认登记人工验收" });
    await user.click(submit);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "验收范围已变，当前输入已保留。");
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(2);
    expect(submit).toHaveProperty("disabled", true);

    await act(async () => {
      finishReload({ ...quality, revision: quality.revision + 1, scopeVersion: "scope-archived", readOnly: true });
      await reloaded;
    });
    expect(submit).toHaveProperty("disabled", true);
    expect(snapshot).toHaveProperty("value", "review-build");
    expect(note).toHaveProperty("value", "请保留这份核对草稿");
    await user.click(submit);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(screen.getByText("最新验收范围已只读，当前输入已保留，不能登记人工验收。")).toBeTruthy();
  });

  it("只读范围采用新验收标准后仍保留草稿，补齐新项也不能登记", async () => {
    const user = userEvent.setup();
    const quality = { ...lifecycleQuality(), criteria: "保留标准\n已替换标准" };
    api.queryLifecycleQuality.mockResolvedValueOnce(quality).mockResolvedValueOnce({
      ...quality, criteria: "保留标准\n新增标准", revision: quality.revision + 1,
      criteriaVersion: "criteria-new", scopeVersion: "scope-archived", readOnly: true,
    });
    api.acceptLifecycleFeature.mockRejectedValueOnce({ code: "CONFLICT", message: "验收范围已变" });
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);

    function criterion(label: string) {
      return within(screen.getByRole("group", { name: label }));
    }
    async function fillCriterion(label: string, note: string) {
      await user.click(criterion(label).getByRole("combobox", { name: /人工结论/ }));
      await user.click(screen.getByRole("option", { name: "阻塞" }));
      await user.type(criterion(label).getByRole("textbox", { name: "说明或豁免理由" }), note);
    }
    const notice = "最新验收范围已只读，当前输入已保留，不能登记人工验收。";
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    await fillCriterion("保留标准", "同名项原说明");
    await fillCriterion("已替换标准", "被替换项原说明");
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "review-build");
    const submit = screen.getByRole("button", { name: "确认登记人工验收" });
    await user.click(submit);
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    expect(await screen.findByText(notice)).toBeTruthy();
    expect(submit).toHaveProperty("disabled", true);
    expect(criterion("已替换标准").getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "被替换项原说明");

    await user.click(screen.getByRole("button", { name: "采用最新标准并保留同名项输入" }));
    expect(screen.getByText(notice)).toBeTruthy();
    expect(screen.queryByRole("group", { name: "已替换标准" })).toBeNull();
    expect(criterion("保留标准").getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "同名项原说明");
    expect(criterion("新增标准").getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "");
    await user.click(screen.getByText("保留的旧标准草稿"));
    expect(screen.getByText(/被替换项原说明/)).toBeTruthy();

    await fillCriterion("新增标准", "新项已完整核对");
    expect(criterion("新增标准").getByRole("combobox", { name: /人工结论/ }).textContent).toContain("阻塞");
    expect(criterion("新增标准").getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "新项已完整核对");
    expect(screen.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "review-build");
    expect(screen.getByText(notice)).toBeTruthy();
    expect(submit).toHaveProperty("disabled", true);
    await user.click(submit);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
  });

  it("验收写入冲突后可采用更新范围续交，后来探测到的版本仍阻止旧草稿提交", async () => {
    const user = userEvent.setup();
    const quality = lifecycleQuality();
    let latest = quality;
    api.queryLifecycleQuality.mockImplementation(async () => latest);
    api.acceptLifecycleFeature.mockRejectedValueOnce({ code: "CONFLICT", message: "范围版本已变" }).mockResolvedValueOnce("review-new");
    api.dwsGitRiskProbe.mockImplementation(async () => {
      latest = { ...quality, scopeVersion: "scope-3" };
      return { risk: { persisted: true, history: [] } };
    });
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: "阻塞" }));
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "review-build");
    const note = screen.getByRole("textbox", { name: "说明或豁免理由" });
    await user.type(note, "原人工核对说明");
    const save = screen.getByRole("button", { name: "确认登记人工验收" });
    latest = { ...quality, scopeVersion: "scope-2" };
    await user.click(save);
    await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    expect(note).toHaveProperty("value", "原人工核对说明");
    await user.click(screen.getByRole("button", { name: "更新代码快照" }));
    await screen.findByText("读取范围已变化。草稿仍保留，请读取最新范围后再次核对。");
    expect(save).toHaveProperty("disabled", true);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => expect(save).toHaveProperty("disabled", false));
    await user.click(save);
    await waitFor(() => expect(api.acceptLifecycleFeature).toHaveBeenNthCalledWith(2, "root-a", "feature-a", expect.objectContaining({
      scopeVersion: "scope-3", results: [expect.objectContaining({ verdict: "blocked", note: "原人工核对说明" })],
    })));
  });

  it("版本快照可追溯，登记发布先确认实际目标/方式/证据再发专门命令", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease(); let published = false;
    api.queryLifecycleReleases.mockImplementation(async () => ({ releases: [{ ...release, status: published ? "published" : "draft" }],
      deliverables: [], builds: [], truncated: false, readOnly: false }));
    api.writeLifecycleRelease.mockImplementation(async () => { published = true; return release.id; });
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture([lifecycleItem("feature", "feature-a", "预览功能")])} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "0.6.0" }));
    await user.click(screen.getByRole("button", { name: "维护版本草稿" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "版本号" }));
    await user.click(screen.getByRole("button", { name: "返回版本" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "维护版本草稿" }));
    await user.click(screen.getByRole("button", { name: "功能快照 · 预览功能" }));
    expect(screen.getByText("来源需求：来源需求快照")).toBeTruthy();
    expect(screen.getByText("由功能实现 · 保存时的功能信息")).toBeTruthy();
    expect(screen.getByText(/原需求和人工验收依据/).textContent).not.toContain("accepted");
    await user.click(screen.getByRole("button", { name: "登记发布" }));
    const dialog = screen.getByRole("dialog", { name: "登记发布" });
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    await user.type(within(dialog).getByRole("textbox", { name: "实际目标" }), "内部测试渠道");
    await user.type(within(dialog).getByRole("textbox", { name: "实际方式" }), "人工上传已完成");
    await user.type(within(dialog).getByRole("textbox", { name: "发布或撤回证据" }), "渠道发布记录已核对");
    await user.click(within(dialog).getByRole("button", { name: "确认登记发布" }));
    await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenCalledWith("root-a", expect.objectContaining({
      kind: "publish", releaseId: "release-a", expectedRevision: 7, target: "内部测试渠道", method: "人工上传已完成", evidence: "渠道发布记录已核对",
    })));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "登记发布" })).toBeNull());
    expect(await screen.findByRole("button", { name: "复盘并回流需求" })).toBeTruthy();
  });

  it("候选读取失败不阻止发布、撤回或向可写计划提交复盘", async () => {
    const user = userEvent.setup();
    let release = lifecycleRelease();
    api.queryLifecycleReleases.mockImplementation(async () => ({
      releases: [release], deliverables: [], builds: [], truncated: false, readOnly: false,
    }));
    api.writeLifecycleRelease.mockImplementation(async (_root: string, input: { kind: string }) => {
      if (input.kind === "publish") release = { ...release, status: "published", revision: release.revision + 1 };
      if (input.kind === "withdraw") release = { ...release, status: "withdrawn", revision: release.revision + 1 };
      return release.id;
    });
    render(<LifecycleReleasesView root="root-a" candidateBaseline={{ state: "error", error: "候选来源不可用" }}
      plans={lifecyclePage().plans} active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "0.6.0" }));
    expect(screen.getByText("候选来源不可用")).toBeTruthy();
    expect(screen.getByRole("button", { name: "维护版本草稿" })).toHaveProperty("disabled", true);

    const facts = { target: "内部渠道", method: "人工核对", evidence: "已核对渠道记录" };
    for (const [i, kind, label] of [[1, "publish", "登记发布"], [2, "withdraw", "登记撤回"]] as const) {
      await user.click(await screen.findByRole("button", { name: label }));
      const dialog = within(screen.getByRole("dialog", { name: label }));
      await user.type(dialog.getByRole("textbox", { name: "实际目标" }), facts.target);
      await user.type(dialog.getByRole("textbox", { name: "实际方式" }), facts.method);
      await user.type(dialog.getByRole("textbox", { name: "发布或撤回证据" }), facts.evidence);
      await user.click(dialog.getByRole("button", { name: `确认${label}` }));
      await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenNthCalledWith(i, "root-a", {
        kind, releaseId: "release-a", expectedRevision: 6 + i, ...facts, operationId: expect.any(String),
      }));
    }

    await screen.findByRole("heading", { name: "0.6.0 · 已登记撤回" });
    await user.click(screen.getByRole("button", { name: "复盘并回流需求" }));
    const retro = within(screen.getByRole("dialog", { name: "复盘并回流需求" }));
    await user.type(retro.getByRole("textbox", { name: "问题" }), "交付说明遗漏");
    await user.type(retro.getByRole("textbox", { name: "原因" }), "核对流程不完整");
    await user.type(retro.getByRole("textbox", { name: "改进行动" }), "补充交付核对清单");
    await user.click(retro.getByRole("button", { name: "确认登记并建立反馈" }));
    await waitFor(() => expect(api.writeLifecycleRelease).toHaveBeenNthCalledWith(3, "root-a", {
      kind: "feedback", releaseId: "release-a", expectedRevision: 9, planningProjectId: "plan-a",
      problem: "交付说明遗漏", cause: "核对流程不完整", action: "补充交付核对清单",
      issueKind: "improvement", operationId: expect.any(String),
    }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "复盘并回流需求" })).toBeNull());
    expect(api.writeLifecycleRelease).toHaveBeenCalledTimes(3);
  });

  it("更早版本支持前后翻页，来源版本用 ID 精确读取而非只在首页查找", async () => {
    const user = userEvent.setup(); const first = lifecycleRelease(); const old = { ...first, id: "old-release", version: "0.1.0" };
    api.queryLifecycleReleases.mockImplementation(async (_root: string, options: { beforeId?: string; releaseId?: string } = {}) => ({
      releases: options.beforeId || options.releaseId ? [old] : [first], deliverables: [], builds: [], readOnly: false,
      truncated: false, nextBeforeId: options.beforeId || options.releaseId ? null : "release-a",
    }));
    const props = { root: "root-a", candidateBaseline: releaseCandidateFixture(), plans: lifecyclePage().plans, active: true, revision: 0, readOnly: false,
      onSelect: vi.fn(), onChanged: vi.fn() };
    const { rerender } = render(<LifecycleReleasesView {...props} />);
    await user.click(await screen.findByRole("button", { name: "更早版本" }));
    await screen.findByRole("button", { name: "0.1.0" });
    expect(api.queryLifecycleReleases).toHaveBeenLastCalledWith("root-a", { beforeId: "release-a" });
    await user.click(screen.getByRole("button", { name: "上一页版本" }));
    await screen.findByRole("button", { name: "0.6.0" });
    rerender(<LifecycleReleasesView {...props} targetReleaseId="old-release" />);
    await screen.findByRole("heading", { name: "0.1.0 · 草稿" });
    expect(api.queryLifecycleReleases).toHaveBeenLastCalledWith("root-a", { releaseId: "old-release" });
  });

  it("没有版本时给专业空态，说明版本与构建的职责边界且只留一个创建入口", async () => {
    const user = userEvent.setup();
    api.queryLifecycleReleases.mockResolvedValue({ releases: [], deliverables: [], builds: [], truncated: false, readOnly: false });
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture()} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText("还没有版本清单")).toBeTruthy();
    expect(screen.getByText(/构建详情在「构建与验收」维护/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "建立版本清单" })).toBeNull();
    expect(screen.getByRole("button", { name: "建立第一份版本清单" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "建立第一份版本清单" }));
    expect(await screen.findByRole("heading", { name: "建立版本清单" })).toBeTruthy();
  });

  it("版本详情可读，即使候选首次加载或失败也只禁建立与维护草稿", async () => {
    const user = userEvent.setup();
    const release = lifecycleRelease();
    api.queryLifecycleReleases.mockResolvedValue({ releases: [release], deliverables: [], builds: [],
      truncated: false, readOnly: false, nextBeforeId: null });
    const retry = vi.fn();
    const props = { root: "root-a", plans: lifecyclePage().plans, active: true, revision: 0, readOnly: false,
      onSelect: vi.fn(), onChanged: vi.fn(), onRetryCandidates: retry };
    const view = render(<LifecycleReleasesView {...props} candidateBaseline={{ state: "loading" }} />);
    await user.click(await screen.findByRole("button", { name: "0.6.0" }));
    expect(screen.getByRole("button", { name: "建立版本清单" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "维护版本草稿" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "登记发布" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("region", { name: "版本范围快照" })).toBeTruthy();

    view.rerender(<LifecycleReleasesView {...props} candidateBaseline={{ state: "error", error: "候选来源不可用" }} />);
    expect(screen.getByText("候选来源不可用")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "重试读取候选" }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "维护版本草稿" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "登记发布" })).toHaveProperty("disabled", false);

    view.rerender(<LifecycleReleasesView {...props} candidateBaseline={releaseCandidateFixture()} />);
    expect(screen.getByRole("button", { name: "建立版本清单" })).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "维护版本草稿" }));
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
    view.rerender(<LifecycleReleasesView {...props} candidateBaseline={{ state: "error", error: "候选刷新失败" }} />);
    expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", release.version);
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
  });

  it("版本读取失败保留真实错误并可重试，不伪装成空版本", async () => {
    const user = userEvent.setup();
    api.queryLifecycleReleases.mockRejectedValueOnce(new Error("版本库不可用"))
      .mockResolvedValue({ releases: [], deliverables: [], builds: [], truncated: false, readOnly: false });
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture()} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText("版本与发布记录读取失败")).toBeTruthy();
    expect(screen.getByText("版本库不可用")).toBeTruthy();
    expect(screen.queryByText("还没有版本清单")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("还没有版本清单")).toBeTruthy();
  });
});

/** 质量待办夹具：原生状态与人工验收状态互相独立，避免把完成状态当成验收通过。 */
function qualityQueueRow(id: string, qualityState: "unrecorded" | "current" | "stale", native = "review") {
  return { ref: { workspaceProjectId: "root-a", kind: "feature" as const, id, planningProjectId: "plan-a" },
    title: `功能 ${id}`, nativeStatus: { namespace: "feature", value: native, label: native === "review" ? "评审中" : "已完成" },
    qualityState, lastAt: "2026-12-04T09:00:00Z" };
}
const qualityViewProps = { selected: null, onClear: vi.fn(), active: true, revision: 0, readOnly: false, onSelect: vi.fn(), onFeature: vi.fn(),
  onEvidence: vi.fn(), onPlans: vi.fn(), onChanged: vi.fn() };

describe("质量与验收页面的产品化契约", () => {
  it("质量概览只展示可计算指标，并标明样本、范围与截断", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 12, truncated: true,
      features: [qualityQueueRow("feature-a", "current"), qualityQueueRow("feature-b", "unrecorded", "completed")],
      statistics: { averageDeliveryHours: 26.4, deliverySample: 2, reworkCount: 1, reworkSample: 2 } });
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    expect(await screen.findByText("26.4 小时")).toBeTruthy();
    expect(screen.getByText(/样本 2 \/ 2 项/)).toBeTruthy();
    expect(screen.getByText("1 次")).toBeTruthy();
    expect(screen.getByText("当前快照记录覆盖")).toBeTruthy();
    expect(screen.getByText("1 / 2 项")).toBeTruthy();
    expect(screen.getByText(/未登记 1 · 待复验 0 · 已有当前快照记录 1.*不是通过率/)).toBeTruthy();
    expect(screen.queryByText("待人工处理")).toBeNull();
    expect(screen.getByText(/只读取到 2 \/ 12 项功能/)).toBeTruthy();
    expect(screen.getByText(/不代表全项目/)).toBeTruthy();
    // 数据不足的指标只列出未统计原因，不以 0 值或图表冒充。
    expect(screen.getByText(/尚未核实完整数据范围，本页不展示这些指标/)).toBeTruthy();
  });

  it("样本不足时给出 — 与原因，不伪造平均值", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 1, truncated: false,
      features: [qualityQueueRow("feature-a", "unrecorded", "completed")],
      statistics: { averageDeliveryHours: null, deliverySample: 0, reworkCount: null, reworkSample: 0 } });
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    await screen.findByText(/功能 feature-a/);
    expect(screen.getAllByText("—")).toHaveLength(2);
    expect(screen.getByText(/样本不足，暂不给出均值/)).toBeTruthy();
  });

  it("空项目与筛选无结果分别给出不同空态，完成状态不会被显示成验收通过", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [] });
    const { rerender } = render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    expect(await screen.findByText("当前范围内没有可验收的功能")).toBeTruthy();
    expect(screen.queryByText("当前筛选没有匹配的功能")).toBeNull();
    expect(screen.getByRole("button", { name: "前往规划创建功能与标准" })).toBeTruthy();
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 1, truncated: false,
      features: [qualityQueueRow("feature-a", "current", "completed")] });
    rerender(<LifecycleQualityView request={{ workspaceProjectId: "root-a", planScope: "history" }} {...qualityViewProps} />);
    const title = await screen.findByText("功能 feature-a");
    const rowText = title.closest("li")?.textContent ?? "";
    expect(rowText).toContain("已完成");
    expect(rowText).toContain("对应当前读取快照");
    expect(rowText).not.toContain("通过");
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox", { name: "人工验收状态筛选" }));
    await user.click(screen.getByRole("option", { name: "未登记人工验收" }));
    expect(await screen.findByText("当前筛选没有匹配的功能")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "前往规划创建功能与标准" })).toBeNull();
    await user.click(screen.getAllByRole("button", { name: "清除质量筛选" })[0]);
    expect(await screen.findByText("功能 feature-a")).toBeTruthy();
  });

  it.each([false, true])("空项目只在可写时提供创建入口（readOnly=%s）", async (readOnly) => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [] });
    const onPlans = vi.fn();
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} readOnly={readOnly} onPlans={onPlans} />);
    expect(await screen.findByText("当前范围内没有可验收的功能")).toBeTruthy();
    if (readOnly) {
      expect(screen.getByText("项目已归档：本页只读")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "前往规划创建功能与标准" })).toBeNull();
      expect(screen.queryByText(/先在目标与计划中创建功能/)).toBeNull();
      expect(onPlans).not.toHaveBeenCalled();
    } else {
      await userEvent.setup().click(screen.getByRole("button", { name: "前往规划创建功能与标准" }));
      expect(onPlans).toHaveBeenCalledTimes(1);
    }
  });

  it("首屏加载、读取失败与刷新失败各有独立状态，失败保留真实错误与重试", async () => {
    const queue = { total: 1, truncated: false, features: [qualityQueueRow("feature-a", "unrecorded")] };
    let attempt = 0;
    api.queryLifecycleQualityQueue.mockImplementation(async () => {
      attempt += 1;
      if (attempt === 1) throw new Error("数据库读取超时");
      return queue;
    });
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    expect(await screen.findByText("质量与验收读取失败")).toBeTruthy();
    expect(screen.getByText(/数据库读取超时/)).toBeTruthy();
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("功能 feature-a")).toBeTruthy();
    api.queryLifecycleQualityQueue.mockRejectedValue(new Error("范围刷新失败"));
    screen.getByRole("button", { name: "刷新" }).click();
    expect(await screen.findByText("刷新失败，正在显示上次读取结果")).toBeTruthy();
    expect(screen.getByText(/范围刷新失败/)).toBeTruthy();
    expect(screen.getByText("功能 feature-a")).toBeTruthy();
  });

  it.each(["空项目", "筛选空"])("质量页%s刷新失败及等待重试时标记上次结果", async (emptyKind) => {
    const filteredEmpty = emptyKind === "筛选空";
    const latest = { total: 1, truncated: false, features: [qualityQueueRow("feature-new", "unrecorded")] };
    const cached = filteredEmpty
      ? { total: 1, truncated: false, features: [qualityQueueRow("feature-a", "current")] }
      : { total: 0, truncated: false, features: [] };
    let finishRetry!: (value: typeof latest) => void;
    api.queryLifecycleQualityQueue.mockResolvedValueOnce(cached)
      .mockRejectedValueOnce(new Error("刷新超时"))
      .mockReturnValueOnce(new Promise<typeof latest>((resolve) => { finishRetry = resolve; }));
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);

    const user = userEvent.setup();
    if (filteredEmpty) {
      await screen.findByText("功能 feature-a");
      await user.click(screen.getByRole("combobox", { name: "人工验收状态筛选" }));
      await user.click(screen.getByRole("option", { name: "未登记人工验收" }));
    }
    const confirmedTitle = filteredEmpty ? "当前筛选没有匹配的功能" : "当前范围内没有可验收的功能";
    const previousTitle = filteredEmpty ? "上次读取结果中没有符合当前筛选的功能" : "上次读取未发现可验收的功能";
    await screen.findByText(confirmedTitle);
    await user.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("刷新失败，正在显示上次读取结果");

    const expectPreviousEmpty = () => {
      expect(screen.getByText(previousTitle)).toBeTruthy();
      expect(screen.queryByText(confirmedTitle)).toBeNull();
      expect(screen.queryByText(/先在目标与计划中创建功能|功能与验收记录都已读取/)).toBeNull();
      expect(screen.queryByRole("button", { name: "前往规划创建功能与标准" })).toBeNull();
      if (filteredEmpty) expect(screen.getAllByRole("button", { name: "清除质量筛选" }).length).toBeGreaterThan(0);
    };
    expectPreviousEmpty();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("正在刷新，仍显示上次读取结果。")).toBeTruthy();
    expectPreviousEmpty();

    finishRetry(latest);
    expect(await screen.findByText("功能 feature-new")).toBeTruthy();
    expect(screen.queryByText(previousTitle)).toBeNull();
    expect(screen.queryByText("正在刷新，仍显示上次读取结果。")).toBeNull();
    expect(api.queryLifecycleQualityQueue).toHaveBeenCalledTimes(3);
  });

  it("质量视图只留原生状态与人工验收两个筛选，工具栏不再重复对象、状态与优先级", async () => {
    const filters: LifecycleFilters = { type: "feature", status: "all", priority: "all", query: "", planScope: "project" };
    const { unmount } = render(<LifecycleToolbar filters={filters} onFiltersChange={vi.fn()} plans={[]}
      statusOptions={[{ value: "review", label: "评审中" }]} priorityOptions={[{ value: "P1", label: "P1" }]} typeLocked />);
    expect(screen.queryByRole("combobox", { name: "工作项类型" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项状态" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "工作项优先级" })).toBeNull();
    unmount();
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 1, truncated: false, features: [qualityQueueRow("feature-a", "current")] });
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    await screen.findByText("功能 feature-a");
    expect(screen.getByRole("combobox", { name: "原生状态筛选" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "人工验收状态筛选" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "验收待办筛选" })).toBeNull();
    expect(screen.getAllByRole("combobox")).toHaveLength(2);
  });

  it("质量页列出项目级开发事项验收，点击进入事项验收面板", async () => {
    const itemRef = { workspaceProjectId: "root-a", kind: "item" as const, id: "item-a", planningProjectId: null };
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [], itemsTotal: 1, itemsTruncated: false,
      items: [{ ref: itemRef, title: "事项 item-a", nativeStatus: { namespace: "item", value: "doing", label: "进行中" },
        qualityState: "unrecorded", lastAt: null, revision: "2026-12-04T09:00:00Z", reviewedRevision: null }] });
    const onSelect = vi.fn();
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} onSelect={onSelect} />);
    const section = await screen.findByRole("region", { name: "开发事项验收" });
    expect(within(section).getByText("事项 item-a")).toBeTruthy();
    expect(within(section).getByText("进行中")).toBeTruthy();
    expect(within(section).getByText("未登记人工验收")).toBeTruthy();
    await userEvent.setup().click(within(section).getByRole("button", { name: "进入事项验收：事项 item-a" }));
    expect(onSelect).toHaveBeenCalledWith(itemRef);
  });

  it("指定事项时质量页直接打开事项验收面板", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [], items: [], itemsTotal: 0, itemsTruncated: false });
    api.queryLifecycleItemQuality.mockResolvedValue({ itemId: "item-a", title: "事项 item-a", stage: "联调", status: "doing",
      statusLabel: "进行中", revision: "2026-12-04T09:00:00Z", scopeVersion: "scope-item-1", codeSnapshot: null,
      truncated: false, readOnly: false, history: [] });
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps}
      selected={{ workspaceProjectId: "root-a", kind: "item", id: "item-a", planningProjectId: null }} />);
    expect(await screen.findByRole("region", { name: "事项质量与验收" })).toBeTruthy();
    expect(screen.getByText("事项 item-a")).toBeTruthy();
  });

  it("质量页包装层保留选中的开发事项并打开事项验收面板", async () => {
    const itemRef = { workspaceProjectId: "root-a", kind: "item" as const, id: "item-a", planningProjectId: null };
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [], itemsTotal: 1, itemsTruncated: false,
      items: [{ ref: itemRef, title: "事项 item-a", nativeStatus: { namespace: "item", value: "doing", label: "进行中" },
        qualityState: "unrecorded", lastAt: null, revision: "2026-12-04T09:00:00Z", reviewedRevision: null }] });
    api.queryLifecycleItemQuality.mockResolvedValue({ itemId: "item-a", title: "事项 item-a", stage: "联调", status: "doing",
      statusLabel: "进行中", revision: "2026-12-04T09:00:00Z", scopeVersion: "scope-item-1", codeSnapshot: null,
      truncated: false, readOnly: false, history: [] });
    render(<LifecycleQualityPage root="root-a" active readOnly={false} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={vi.fn()} />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "进入事项验收：事项 item-a" }));
    expect(await screen.findByRole("region", { name: "事项质量与验收" })).toBeTruthy();
  });

  it("事项验收面板可登记逐条验收，提交快照与每条结论", async () => {
    const user = userEvent.setup();
    api.queryLifecycleItemQuality.mockResolvedValue({ itemId: "item-a", title: "事项 item-a", stage: "联调", status: "doing",
      statusLabel: "进行中", revision: "2026-12-04T09:00:00Z", scopeVersion: "scope-item-1", codeSnapshot: null,
      truncated: false, readOnly: false, history: [] });
    api.acceptLifecycleItem.mockResolvedValue("item_review-a");
    render(<LifecycleItemQualityPanel workspaceProjectId="root-a" itemId="item-a" readOnly={false} onClose={vi.fn()} onChanged={vi.fn()} />);
    await screen.findByText("事项 item-a");
    await user.click(screen.getByRole("button", { name: "登记人工验收" }));
    await user.type(screen.getByRole("textbox", { name: "第 1 项验收条目" }), "接口联调完成");
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: "通过" }));
    await user.type(screen.getByRole("textbox", { name: "适用代码或构建快照" }), "build-7");
    const save = screen.getByRole("button", { name: "确认登记人工验收" });
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    await waitFor(() => expect(api.acceptLifecycleItem).toHaveBeenCalledWith("root-a", "item-a", expect.objectContaining({
      expectedRevision: "2026-12-04T09:00:00Z", expectedScopeVersion: "scope-item-1", codeSnapshot: "build-7",
      results: [{ criterion: "接口联调完成", verdict: "pass", note: "" }],
    })));
  });

  it("功能详情先给结论与标准，再给证据、登记与历史，且只保留一个登记入口", async () => {
    const quality = lifecycleQuality();
    quality.truncated = true;
    api.queryLifecycleQuality.mockResolvedValue(quality);
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    const criteria = await screen.findByRole("region", { name: "验收标准" });
    expect(within(criteria).getByText("切换后保留选择")).toBeTruthy();
    expect(screen.getByRole("region", { name: "可追溯证据" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "人工验收操作" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "人工验收历史" })).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "登记人工验收" })).toHaveLength(1);
    expect(screen.getByText("证据已截断，仅展示当前读取范围，不能据此认定全功能已通过。")).toBeTruthy();
    expect(screen.getAllByText("未登记人工验收").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "返回验收待办" })).toBeTruthy();
    // 当前结论在正文之前：标题、状态徽标与下一步说明先于标准与证据。
    const heading = screen.getByRole("heading", { level: 3, name: "预览功能" });
    expect(heading.compareDocumentPosition(criteria) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("同项目 A→B→A 后，首个 A 的验收成功回包不关闭新表单或刷新列表", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    const firstA = lifecycleQuality();
    const featureB = { ...firstA, featureId: "feature-b", title: "功能 B 验收详情" };
    const nextA = { ...firstA, title: "新一轮 A 验收详情", revision: 5, scopeVersion: "scope-new-a" };
    let finishOldAcceptance!: (id: string) => void;
    const oldAcceptance = new Promise<string>((resolve) => { finishOldAcceptance = resolve; });
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 2, truncated: false, features: [
      qualityQueueRow("feature-a", "unrecorded"), qualityQueueRow("feature-b", "unrecorded"),
    ] });
    api.queryLifecycleQuality.mockResolvedValueOnce(firstA).mockResolvedValueOnce(featureB).mockResolvedValue(nextA);
    api.acceptLifecycleFeature.mockReturnValueOnce(oldAcceptance);
    function QualityWorkspace() {
      const [selected, setSelected] = useState<EntityRef | null>(null);
      return <LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} selected={selected}
        onSelect={setSelected} onClear={() => setSelected(null)} onChanged={onChanged} />;
    }
    render(<QualityWorkspace />);

    const openFeature = async (id: string, title: string) => {
      await user.click(await screen.findByRole("button", { name: `进入功能验收：功能 ${id}` }));
      await screen.findByRole("heading", { name: title, level: 3 });
    };
    const leaveFeature = async () => {
      await user.click(screen.getByRole("button", { name: "返回验收待办" }));
      expect(screen.queryByRole("region", { name: "人工验收登记" })).toBeNull();
    };
    const fillDraft = async (snapshot: string, note: string) => {
      await user.click(screen.getByRole("button", { name: "登记人工验收" }));
      const form = within(screen.getByRole("region", { name: "人工验收登记" }));
      await user.click(form.getByRole("combobox", { name: "第 1 项人工结论" }));
      await user.click(screen.getByRole("option", { name: "阻塞" }));
      await user.type(form.getByRole("textbox", { name: "适用代码或构建快照" }), snapshot);
      await user.type(form.getByRole("textbox", { name: "说明或豁免理由" }), note);
      return form;
    };

    await openFeature("feature-a", firstA.title);
    const oldForm = await fillDraft("old-build-a", "首次 A 的验收说明");
    await user.click(oldForm.getByRole("button", { name: "确认登记人工验收" }));
    expect(oldForm.getByRole("button", { name: "正在登记…" })).toHaveProperty("disabled", true);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledExactlyOnceWith("root-a", "feature-a", expect.objectContaining({
      expectedRevision: firstA.revision, scopeVersion: firstA.scopeVersion, criteriaVersion: firstA.criteriaVersion,
      codeSnapshot: "old-build-a", results: [expect.objectContaining({ verdict: "blocked", note: "首次 A 的验收说明" })],
    }));

    await leaveFeature();
    await openFeature("feature-b", featureB.title);
    await leaveFeature();
    await openFeature("feature-a", nextA.title);
    const newForm = await fillDraft("new-build-a", "新一轮 A 的验收说明");
    expect(api.queryLifecycleQuality.mock.calls).toEqual([
      ["root-a", "feature-a"], ["root-a", "feature-b"], ["root-a", "feature-a"],
    ]);

    await act(async () => { finishOldAcceptance("review-old-a"); await oldAcceptance; });
    expect(screen.getByRole("region", { name: "人工验收登记" })).toBeTruthy();
    expect(newForm.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "new-build-a");
    expect(newForm.getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "新一轮 A 的验收说明");
    expect(newForm.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", false);
    expect(onChanged).not.toHaveBeenCalled();
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(3);
    expect(api.queryLifecycleQualityQueue).toHaveBeenCalledTimes(1);
  });

  it("切换项目后不显示上一个项目的质量数据", async () => {
    api.queryLifecycleQualityQueue.mockImplementation(async (request: { workspaceProjectId: string }) =>
      request.workspaceProjectId === "root-a"
        ? { total: 1, truncated: false, features: [qualityQueueRow("feature-a", "current")] }
        : new Promise(() => {}));
    const { rerender } = render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} {...qualityViewProps} />);
    expect(await screen.findByText("功能 feature-a")).toBeTruthy();
    rerender(<LifecycleQualityView request={{ workspaceProjectId: "root-b" }} {...qualityViewProps} />);
    expect(screen.queryByText("功能 feature-a")).toBeNull();
    expect(screen.getByText("正在读取功能与人工验收记录")).toBeTruthy();
  });
});
