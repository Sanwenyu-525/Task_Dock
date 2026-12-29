// @vitest-environment jsdom
import { useState } from "react";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleItem, lifecyclePage, lifecycleQuality, lifecycleRelease } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleRoadmap: vi.fn(), queryLifecycleQuality: vi.fn(), queryLifecycleQualityQueue: vi.fn(),
  acceptLifecycleFeature: vi.fn(), queryLifecycleItemQuality: vi.fn(), acceptLifecycleItem: vi.fn(), writeLifecycleItem: vi.fn(),
  queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn(), queryLifecycleItems: vi.fn(), dwsGitRiskProbe: vi.fn() }));
vi.mock("../ipc", async (original) => ({ ...await original<typeof import("../ipc")>(), dwsGitRiskProbe: api.dwsGitRiskProbe }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleItems: api.queryLifecycleItems, writeLifecycleItem: api.writeLifecycleItem,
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
  it.each(["ok","blocked","stale"])("质量页只允许最新有效验收标记完成并回读真实状态 %s",async scenario=>{
    const base=lifecycleQuality();
    const q={...base,completed:false,planId:"plan-a",pendingBugs:scenario==="blocked"?1:0,
      history:[{id:"review",current:true,featureRevision:4,at:"2026-12-10T12:00:00Z",actor:"ui",
        results:[{criterion:base.criteria,verdict:"pass",evidenceId:"record-a",evidenceKind:"acceptance",note:""}]}]};
    api.queryLifecycleQuality.mockResolvedValueOnce(q)
      .mockResolvedValueOnce(scenario==="stale"?{...q,scopeVersion:"new"}:q)
      .mockResolvedValue({...q,revision:5,completed:true});
    const changed=vi.fn();
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onChanged={changed} onFeature={vi.fn()} onEvidence={vi.fn()}/>);
    if(scenario==="blocked"){
      await screen.findByText(/1 个影响此功能的 Bug 未验证/);
      expect(screen.queryByText("标记功能完成")).toBeNull();
      return;
    }
    fireEvent.click(await screen.findByText("标记功能完成"));
    if(scenario==="stale"){
      await screen.findByText(/验收依据已变化/);
      expect(api.writeLifecycleItem).not.toHaveBeenCalled();
      return;
    }
    await screen.findByText(/功能状态已完成，当前验收全部通过/);
    expect(changed).toHaveBeenCalledOnce();
    expect(api.writeLifecycleItem).toHaveBeenCalledWith({workspaceProjectId:"root-a",planningProjectId:"plan-a",kind:"feature",id:"feature-a"},4,
      {kind:"feature",patch:{status:"completed"}});
  });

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
    await waitFor(() => { expect(screen.queryByRole("button", { name: "读取最新范围后重新核对" })).toBeNull(); expect(screen.queryByRole("button", { name: "正在读取最新范围…" })).toBeNull(); });
    // 同名说明不能丢失，但新 scope 不能自动继承旧人工结论。
    expect(submit).toHaveProperty("disabled", true);
    expect(notes[0]).toHaveProperty("value", "第一项核对说明"); expect(notes[1]).toHaveProperty("value", "第二项核对说明");
    fireEvent.click(submit); expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
    for (const index of [1, 2]) {
      const verdict = screen.getByRole("combobox", { name: `第 ${index} 项人工结论` });
      expect(verdict.textContent).toContain("明确选择结论");
      await user.click(verdict); await user.click(screen.getByRole("option", { name: "阻塞" }));
    }
    expect(submit).toHaveProperty("disabled", false);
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
    const firstOperationId = api.acceptLifecycleFeature.mock.calls[0][2].operationId;
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(save); expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => { expect(screen.queryByRole("button", { name: "读取最新范围后重新核对" })).toBeNull(); expect(screen.queryByRole("button", { name: "正在读取最新范围…" })).toBeNull(); });
    expect(save).toHaveProperty("disabled", true);
    expect(note).toHaveProperty("value", "原人工核对说明");
    const verdict = screen.getByRole("combobox", { name: "第 1 项人工结论" });
    expect(verdict.textContent).toContain("明确选择结论");
    await user.click(verdict); await user.click(screen.getByRole("option", { name: "阻塞" }));
    expect(save).toHaveProperty("disabled", false);
    await user.click(screen.getByRole("button", { name: "更新代码快照" }));
    await screen.findByText("读取范围已变化。草稿仍保留，请读取最新范围后再次核对。");
    expect(save).toHaveProperty("disabled", true);
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => { expect(screen.queryByRole("button", { name: "读取最新范围后重新核对" })).toBeNull(); expect(screen.queryByRole("button", { name: "正在读取最新范围…" })).toBeNull(); });
    expect(save).toHaveProperty("disabled", true);
    expect(verdict.textContent).toContain("明确选择结论");
    expect(note).toHaveProperty("value", "原人工核对说明");
    fireEvent.click(save); expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    await user.click(verdict); await user.click(screen.getByRole("option", { name: "阻塞" }));
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    await waitFor(() => expect(api.acceptLifecycleFeature).toHaveBeenNthCalledWith(2, "root-a", "feature-a", expect.objectContaining({
      scopeVersion: "scope-3", results: [expect.objectContaining({ verdict: "blocked", note: "原人工核对说明" })],
    })));
    expect(api.acceptLifecycleFeature.mock.calls[1][2].operationId).not.toBe(firstOperationId);
  });

  it("版本快照可追溯，登记发布先确认实际目标/方式/证据再发专门命令", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease(); let published = false;
    api.queryLifecycleReleases.mockImplementation(async () => ({ releases: [{ ...release, status: published ? "published" : "draft" }],
      deliverables: [], builds: [], truncated: false, readOnly: false }));
    api.writeLifecycleRelease.mockImplementation(async () => { published = true; return release.id; });
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture([lifecycleItem("feature", "feature-a", "预览功能")])} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    const releaseList = await screen.findByRole("region", { name: "版本列表" });
    const releaseButton = within(releaseList).getByRole("button", { name: "0.6.0" });
    expect(screen.getByText("选择版本")).toBeTruthy();
    expect(releaseButton.getAttribute("aria-pressed")).toBe("false");
    await user.click(releaseButton);
    const releaseDetail = screen.getByRole("region", { name: "版本详情" });
    expect(releaseDetail.parentElement).toBe(releaseList.parentElement);
    expect(releaseButton.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("选择版本")).toBeNull();
    await user.click(within(releaseDetail).getByRole("button", { name: "维护版本草稿" }));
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

  it("同版本刷新期间仍可只读查看缓存详情，但不能从旧修订新建、维护或登记发布", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease();
    const snapshot = { releases: [release], deliverables: [], builds: [], truncated: false, readOnly: false };
    let finish!: (value: typeof snapshot) => void;
    const pending = new Promise<typeof snapshot>((resolve) => { finish = resolve; });
    api.queryLifecycleReleases.mockResolvedValueOnce(snapshot).mockReturnValueOnce(pending);
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture()} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: release.version }));
    await user.click(screen.getByRole("button", { name: "刷新版本" }));
    expect(await screen.findByText("正在刷新版本记录…")).toBeTruthy();
    expect(screen.getByRole("region", { name: "版本详情" })).toBeTruthy();
    for (const label of ["建立版本清单", "维护版本草稿", "登记发布"]) {
      expect(screen.getByRole("button", { name: label })).toHaveProperty("disabled", true);
      await user.click(screen.getByRole("button", { name: label }));
    }
    expect(screen.queryByRole("dialog", { name: "登记发布" })).toBeNull();
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    await act(async () => { finish(snapshot); });
    for (const label of ["建立版本清单", "维护版本草稿", "登记发布"]) {
      expect(screen.getByRole("button", { name: label })).toHaveProperty("disabled", false);
    }
  });

  it("已打开版本草稿时发生版本刷新，保留用户输入并暂停保存直至新结果", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease();
    const snapshot = { releases: [release], deliverables: [], builds: [], truncated: false, readOnly: false };
    let finish!: (value: typeof snapshot) => void;
    const pending = new Promise<typeof snapshot>((resolve) => { finish = resolve; });
    api.queryLifecycleReleases.mockResolvedValueOnce(snapshot).mockReturnValueOnce(pending);
    const props = { root: "root-a", candidateBaseline: releaseCandidateFixture(), plans: lifecyclePage().plans,
      active: true, readOnly: false, onSelect: vi.fn(), onChanged: vi.fn() };
    const view = render(<LifecycleReleasesView {...props} revision={0} />);
    await user.click(await screen.findByRole("button", { name: release.version }));
    await user.click(screen.getByRole("button", { name: "维护版本草稿" }));
    const field = screen.getByRole("textbox", { name: "版本号" });
    await user.clear(field); await user.type(field, "0.6.1-本次草稿");
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
    view.rerender(<LifecycleReleasesView {...props} revision={1} />);
    expect(await screen.findByText("正在刷新版本记录，草稿已保留，暂不能保存。")).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", "0.6.1-本次草稿");
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    await act(async () => { finish(snapshot); });
    expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", "0.6.1-本次草稿");
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
  });

  it("版本列表之前为空时，刷新与失败只说明上次读取结果，不宣称当前项目仍为空", async () => {
    const user = userEvent.setup();
    const snapshot = { releases: [], deliverables: [], builds: [], truncated: false, readOnly: false };
    let fail!: (error: Error) => void;
    const pending = new Promise<never>((_resolve, reject) => { fail = reject; });
    api.queryLifecycleReleases.mockResolvedValueOnce(snapshot).mockReturnValueOnce(pending).mockResolvedValueOnce(snapshot);
    render(<LifecycleReleasesView root="root-a" candidateBaseline={releaseCandidateFixture()} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText("还没有版本清单")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "刷新版本" }));
    expect(await screen.findByText("上次读取未发现版本清单")).toBeTruthy();
    expect(screen.queryByText("还没有版本清单")).toBeNull();
    await act(async () => { fail(new Error("版本库暂时不可用")); });
    expect(screen.getByText("上次读取未发现版本清单")).toBeTruthy();
    expect(screen.queryByText("还没有版本清单")).toBeNull();
    expect(screen.queryByText(/当前项目只读，仍可查看已有版本/)).toBeNull();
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

  it.each(["same-scope", "changed-scope", "failed-reread", "direct-retry"] as const)("功能验收提交成功但响应超时：真实队列入口保留幂等键及核对范围 %s", async (scenario) => {
    const user = userEvent.setup();
    const original = lifecycleQuality();
    const currentScope = scenario === "changed-scope" ? "scope-2" : original.scopeVersion;
    type AcceptInput = Parameters<typeof import("../../../../lib/developmentLifecycleDelivery").acceptLifecycleFeature>[2];
    type Review = typeof original.history[number];
    const ledger = new Map<string, { input: AcceptInput; record: Review }>();
    let failReread = scenario === "failed-reread";
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 1, truncated: false,
      features: [qualityQueueRow("feature-a", "unrecorded")] });
    api.queryLifecycleQuality.mockImplementation(async (root: string, featureId: string) => {
      expect([root, featureId]).toEqual(["root-a", "feature-a"]);
      if (ledger.size === 0) return original;
      if (failReread) { failReread = false; throw { code: "TIMEOUT", message: "重核服务暂不可用" }; }
      // 保存历史不决定 scope。只有明确 B 场景的真实范围变化才换 opaque token；旧记录继续保留。
      return { ...original, scopeVersion: currentScope, history: [...ledger.values()].map(({ input, record }) => ({
        ...record, current: currentScope === input.scopeVersion,
      })) };
    });
    api.acceptLifecycleFeature.mockImplementation(async (root: string, featureId: string, input: AcceptInput) => {
      expect([root, featureId]).toEqual(["root-a", "feature-a"]);
      const previous = ledger.get(input.operationId);
      if (previous) { expect(input).toEqual(previous.input); return previous.record.id; }
      const record: Review = { id: `committed-review-${ledger.size + 1}`, featureRevision: input.expectedRevision,
        criteriaVersion: input.criteriaVersion, codeSnapshot: input.codeSnapshot, results: input.results,
        actor: "人工", at: "2026-12-04T09:00:00Z", current: true };
      ledger.set(input.operationId, { input, record });
      // 模拟后端事务已经提交、响应丢失；不同 operationId 会真正新增第二条记录。
      if (ledger.size === 1) throw { code: "TIMEOUT", message: "验收写入响应超时" };
      return record.id;
    });
    render(<LifecycleQualityPage root="root-a" active readOnly={false} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "进入功能验收：功能 feature-a" }));
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    const form = within(screen.getByRole("region", { name: "人工验收登记" }));
    const verdict = form.getByRole("combobox", { name: "第 1 项人工结论" });
    const evidence = form.getByRole("combobox", { name: "第 1 项证据" });
    const snapshot = form.getByRole("textbox", { name: "适用代码或构建快照" });
    const note = form.getByRole("textbox", { name: "说明或豁免理由" });
    async function choosePass() {
      await user.click(verdict); await user.click(screen.getByRole("option", { name: "通过" }));
      await user.click(evidence); await user.click(screen.getByRole("option", { name: "人工回归记录" }));
    }
    await choosePass();
    await user.type(snapshot, "exact-build-1");
    await user.type(note, "同一份人工核对说明");
    const submit = form.getByRole("button", { name: "确认登记人工验收" });
    await user.click(submit);
    expect(await form.findByRole("alert")).toHaveProperty("textContent", "验收写入响应超时，当前输入已保留。");
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(ledger.size).toBe(1);
    const first = api.acceptLifecycleFeature.mock.calls[0][2] as AcceptInput;
    expect(first).toEqual({ operationId: expect.any(String), expectedRevision: original.revision, criteriaVersion: original.criteriaVersion,
      scopeVersion: original.scopeVersion, codeSnapshot: "exact-build-1", results: [{ criterion: original.criteria, verdict: "pass",
        evidenceKind: "acceptance", evidenceId: "record-a", note: "同一份人工核对说明" }] });

    if (scenario !== "direct-retry") {
      await user.click(form.getByRole("button", { name: "读取最新范围后重新核对" }));
      if (scenario === "failed-reread") {
        expect(await form.findByText(/重核服务暂不可用/)).toBeTruthy();
        // 显式核对失败后必须先读成功，不能把上次读取冒充现在的许可。
        expect(submit).toHaveProperty("disabled", true); expect(note).toHaveProperty("value", "同一份人工核对说明"); expect(snapshot).toHaveProperty("value", "exact-build-1");
        fireEvent.click(submit);
        expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
        await user.click(form.getByRole("button", { name: "读取最新范围后重新核对" }));
      }
      await waitFor(() => { expect(form.queryByRole("button", { name: "读取最新范围后重新核对" })).toBeNull(); expect(form.queryByRole("button", { name: "正在读取最新范围…" })).toBeNull(); });
      expect(api.queryLifecycleQuality).toHaveBeenCalledWith("root-a", "feature-a"); expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(scenario === "failed-reread" ? 3 : 2);
    }
    expect(snapshot).toHaveProperty("value", "exact-build-1");
    expect(note).toHaveProperty("value", "同一份人工核对说明");
    expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
    if (scenario === "changed-scope") {
      expect(verdict.textContent).toContain("明确选择结论");
      expect(evidence.textContent).toContain("未选择证据");
      expect(submit).toHaveProperty("disabled", true);
      fireEvent.click(submit);
      expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
      await choosePass();
    } else {
      expect(verdict.textContent).toContain("通过");
      expect(evidence.textContent).toContain("人工回归记录");
    }
    expect(submit).toHaveProperty("disabled", false);
    await user.click(submit);
    await waitFor(() => expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(2));
    const second = api.acceptLifecycleFeature.mock.calls[1][2] as AcceptInput;
    if (scenario === "changed-scope") {
      expect(second).toEqual({ ...first, scopeVersion: currentScope, operationId: expect.any(String) });
      expect(second.operationId).not.toBe(first.operationId);
      expect(ledger.size).toBe(2);
    } else {
      expect(second).toEqual(first);
      expect(ledger.size).toBe(1);
    }
    await waitFor(() => expect(screen.queryByRole("region", { name: "人工验收登记" })).toBeNull());
  });

  it.each(["root-restore", "root-cancel", "probe-restore", "probe-new-scope", "probe-failed-restore", "unknown-write"] as const)("功能验收真实队列外部归档保留草稿且禁写 %s", async (scenario) => {
    const user = userEvent.setup();
    const quality = lifecycleQuality();
    let latest = quality;
    type AcceptInput = Parameters<typeof import("../../../../lib/developmentLifecycleDelivery").acceptLifecycleFeature>[2];
    type Review = typeof quality.history[number];
    const ledger = new Map<string, { input: AcceptInput; record: Review }>();
    const deferred: { reject?: () => void } = {};
    let failQualityRead = false;
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 2, truncated: false,
      features: [qualityQueueRow("feature-a", "unrecorded"), qualityQueueRow("feature-b", "unrecorded")] });
    api.queryLifecycleQuality.mockImplementation(async (root: string, featureId: string) => {
      expect(root).toBe("root-a");
      if (featureId === "feature-b") return { ...quality, featureId, title: "另一功能", evidence: [], history: [] };
      expect(featureId).toBe("feature-a");
      if (failQualityRead) { failQualityRead = false; throw { code: "TIMEOUT", message: "恢复核对暂不可用" }; }
      return { ...latest, history: [...ledger.values()].map(({ record }) => record) };
    });
    api.dwsGitRiskProbe.mockResolvedValue({ risk: { persisted: true, history: [] } });
    api.acceptLifecycleFeature.mockImplementation(async (root: string, featureId: string, input: AcceptInput) => {
      expect([root, featureId]).toEqual(["root-a", "feature-a"]);
      expect(scenario).toBe("unknown-write");
      const existing = ledger.get(input.operationId);
      if (existing) { expect(input).toEqual(existing.input); return existing.record.id; }
      const record: Review = { id: `committed-review-${ledger.size + 1}`, featureRevision: input.expectedRevision,
        criteriaVersion: input.criteriaVersion, codeSnapshot: input.codeSnapshot, results: input.results,
        actor: "人工", at: "2026-12-04T09:00:00Z", current: true };
      ledger.set(input.operationId, { input, record });
      if (ledger.size === 1) return new Promise<string>((_resolve, reject) => {
        deferred.reject = () => { deferred.reject = undefined; reject({ code: "TIMEOUT", message: "验收已提交但响应未知" }); };
      });
      return record.id;
    });
    const page = (readOnly: boolean) => <LifecycleQualityPage root="root-a" active readOnly={readOnly} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={vi.fn()} />;
    const view = render(page(false));
    const activeForm = () => within(screen.getByRole("region", { name: "人工验收登记" }));
    const submit = () => activeForm().getByRole("button", { name: "确认登记人工验收" });
    const sibling = () => within(screen.getByRole("list", { name: "功能与事项验收" })).getByRole("button", { name: /功能 feature-b/ });
    function assertDraft() {
      const form = activeForm();
      expect(form.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "archive-build");
      expect(form.getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "归档前原始核对草稿");
      expect(form.getByRole("combobox", { name: "第 1 项人工结论" }).textContent).toContain("通过");
      expect(form.getByRole("combobox", { name: "第 1 项证据" }).textContent).toContain("人工回归记录");
    }
    try {
      await user.click(await screen.findByRole("button", { name: "进入功能验收：功能 feature-a" }));
      await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
      const form = activeForm();
      await user.click(form.getByRole("combobox", { name: "第 1 项人工结论" }));
      await user.click(screen.getByRole("option", { name: "通过" }));
      await user.click(form.getByRole("combobox", { name: "第 1 项证据" }));
      await user.click(screen.getByRole("option", { name: "人工回归记录" }));
      await user.type(form.getByRole("textbox", { name: "适用代码或构建快照" }), "archive-build");
      await user.type(form.getByRole("textbox", { name: "说明或豁免理由" }), "归档前原始核对草稿");
      assertDraft();
      expect(submit()).toHaveProperty("disabled", false);
      expect(sibling()).toHaveProperty("disabled", true);
      if (scenario === "unknown-write") {
        await user.click(submit());
        expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(1);
        expect(ledger.size).toBe(1);
      }
      if (scenario === "probe-restore" || scenario === "probe-new-scope" || scenario === "probe-failed-restore") {
        // 不是伪造本地锁：实际代码探测成功后，后端质量详情读取返回 readonly facts。
        latest = { ...quality, readOnly: true };
        await user.click(screen.getByRole("button", { name: "更新代码快照" }));
        expect(await screen.findByText("当前功能只读")).toBeTruthy();
        expect(api.dwsGitRiskProbe).toHaveBeenCalledWith("root-a");
        expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(2);
      } else {
        // ProjectManagementPanel 的真实 archived prop 更新，同 projectId/featureId 不改变。
        view.rerender(page(true));
        expect(await screen.findByText("当前功能只读")).toBeTruthy();
      }
      assertDraft(); // 不能用卸载表单冒充只读；旧输入与旧提交身份仍可恢复。
      if (scenario === "unknown-write") {
        expect(activeForm().getByRole("button", { name: "正在登记…" })).toHaveProperty("disabled", true);
        await act(async () => { deferred.reject?.(); });
        expect(await activeForm().findByText(/验收已提交但响应未知/)).toBeTruthy();
      }
      expect(submit()).toHaveProperty("disabled", true);
      fireEvent.click(submit()); fireEvent.keyDown(submit(), { key: "Enter" });
      expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(scenario === "unknown-write" ? 1 : 0);
      expect(sibling()).toHaveProperty("disabled", true);
      if (scenario === "root-cancel") {
        await user.click(activeForm().getByRole("button", { name: "取消登记" }));
        expect(screen.queryByRole("region", { name: "人工验收登记" })).toBeNull();
        expect(sibling()).toHaveProperty("disabled", false);
        await user.click(sibling());
        expect(await screen.findByRole("heading", { name: "另一功能", level: 3 })).toBeTruthy();
        expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
        return;
      }
      if (scenario === "probe-restore" || scenario === "probe-new-scope" || scenario === "probe-failed-restore") {
        // 根一直活动；数据曾为只读，恢复后仍需实际读取一次新许可，不能仅凭旧缓存解锁。
        latest = { ...quality, readOnly: false, scopeVersion: scenario === "probe-new-scope" ? "scope-after-restore" : quality.scopeVersion };
        expect(submit()).toHaveProperty("disabled", true);
        const refresh = screen.getByRole("button", { name: "刷新证据" });
        expect(refresh).toHaveProperty("disabled", false);
        if (scenario === "probe-failed-restore") {
          failQualityRead = true;
          await user.click(refresh);
          expect(await screen.findByText("恢复核对暂不可用")).toBeTruthy();
          assertDraft();
          expect(submit()).toHaveProperty("disabled", true);
          fireEvent.click(submit());
          expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
          expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(3);
        }
        await user.click(refresh);
        await waitFor(() => expect(screen.queryByText("当前功能只读")).toBeNull());
        expect(api.queryLifecycleQuality).toHaveBeenCalledTimes(scenario === "probe-failed-restore" ? 4 : 3);
      } else {
        view.rerender(page(false));
      }
      if (scenario === "probe-new-scope") {
        const verifyReset = () => {
          const f = activeForm();
          expect(f.getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "归档前原始核对草稿");
          expect(f.getByRole("combobox", { name: "第 1 项人工结论" }).textContent).toContain("明确选择结论");
          expect(f.getByRole("combobox", { name: "第 1 项证据" }).textContent).toContain("未选择证据");
          expect(submit()).toHaveProperty("disabled", true);
        };
        verifyReset();
        await user.click(activeForm().getByRole("button", { name: "读取最新范围后重新核对" }));
        await waitFor(() => expect(activeForm().queryByRole("button", { name: /读取最新范围/ })).toBeNull());
        verifyReset();
        expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
        return;
      }
      assertDraft();
      if (scenario === "unknown-write") {
        await user.click(activeForm().getByRole("button", { name: "读取最新范围后重新核对" }));
        await waitFor(() => { expect(activeForm().queryByRole("button", { name: "读取最新范围后重新核对" })).toBeNull(); expect(activeForm().queryByRole("button", { name: "正在读取最新范围…" })).toBeNull(); });
        assertDraft();
        const first = api.acceptLifecycleFeature.mock.calls[0][2] as AcceptInput;
        expect(submit()).toHaveProperty("disabled", false);
        await user.click(submit());
        await waitFor(() => expect(api.acceptLifecycleFeature).toHaveBeenCalledTimes(2));
        expect(api.acceptLifecycleFeature.mock.calls[1][2]).toEqual(first);
        expect(ledger.size).toBe(1);
        await waitFor(() => expect(screen.queryByRole("region", { name: "人工验收登记" })).toBeNull());
      } else {
        expect(submit()).toHaveProperty("disabled", false);
        expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
      }
    } finally {
      // 即使旧实现中途红于草稿已被卸载，也收束真实延迟夹具，避免跨测试滞留。
      if (deferred.reject) { await act(async () => { deferred.reject?.(); }); }
    }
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

  it.each(["changed", "changed-note", "failed-read", "archived", "unchanged"] as const)("事项验收真实队列冲突重核：%s", async (scenario) => {
    const user = userEvent.setup();
    const itemRef = { workspaceProjectId: "root-a", kind: "item" as const, id: "item-a", planningProjectId: null };
    const original = { itemId: "item-a", title: "事项 item-a", stage: "联调", status: "doing",
      statusLabel: "进行中", revision: "2026-12-04T09:00:00Z", scopeVersion: "scope-item-1", codeSnapshot: null,
      truncated: false, readOnly: false, history: [] };
    const latest = scenario === "unchanged" ? original : { ...original, title: "事项 item-a 已核对的新标题",
      revision: "2026-12-04T09:01:00Z", scopeVersion: "scope-item-2", readOnly: scenario === "archived" };
    api.queryLifecycleQualityQueue.mockResolvedValue({ total: 0, truncated: false, features: [], itemsTotal: 1, itemsTruncated: false,
      items: [{ ref: itemRef, title: original.title, nativeStatus: { namespace: "item", value: "doing", label: "进行中" },
        qualityState: "unrecorded", lastAt: null, revision: original.revision, reviewedRevision: null }] });
    api.queryLifecycleItemQuality.mockResolvedValueOnce(original);
    if (scenario === "failed-read") api.queryLifecycleItemQuality.mockRejectedValueOnce(new Error("重核服务暂不可用"));
    api.queryLifecycleItemQuality.mockResolvedValue(latest);
    api.acceptLifecycleItem.mockRejectedValueOnce(scenario === "unchanged"
      ? { code: "TIMEOUT", message: "验收提交超时" }
      : { code: "CONFLICT", message: "事项内容或修订已更新，请刷新并重新核对" }).mockResolvedValueOnce("item_review-a");
    render(<LifecycleQualityPage root="root-a" active readOnly={false} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: `进入事项验收：${original.title}` }));
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    const criterion = screen.getByRole("textbox", { name: "第 1 项验收条目" });
    const snapshot = screen.getByRole("textbox", { name: "适用代码或构建快照" });
    const note = screen.getByRole("textbox", { name: "说明或豁免理由" });
    await user.type(criterion, "接口联调完成"); await user.type(snapshot, "build-7");
    const expectedNote = scenario === "changed" ? "" : "保留此前人工说明";
    if (expectedNote) await user.type(note, expectedNote);
    await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
    await user.click(screen.getByRole("option", { name: expectedNote ? "失败" : "通过" }));
    const save = screen.getByRole("button", { name: "确认登记人工验收" });
    expect(save).toHaveProperty("disabled", false);
    await user.click(save);
    const reread = await screen.findByRole("button", { name: "读取最新范围后重新核对" });
    expect(api.acceptLifecycleItem).toHaveBeenCalledTimes(1);
    expect(api.acceptLifecycleItem).toHaveBeenNthCalledWith(1, "root-a", "item-a", expect.objectContaining({ expectedRevision: original.revision,
      expectedScopeVersion: original.scopeVersion, codeSnapshot: "build-7", results: [{ criterion: "接口联调完成", verdict: expectedNote ? "fail" : "pass", note: expectedNote }] }));
    const firstOperationId = api.acceptLifecycleItem.mock.calls[0][2].operationId;
    if (scenario === "failed-read") {
      expect(save).toHaveProperty("disabled", true);
      await user.click(reread);
      expect(await screen.findByText(/重核服务暂不可用/)).toBeTruthy();
      expect(save).toHaveProperty("disabled", true);
      expect(criterion).toHaveProperty("value", "接口联调完成"); expect(note).toHaveProperty("value", expectedNote);
      expect(api.acceptLifecycleItem).toHaveBeenCalledTimes(1);
    }
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    if (scenario === "archived") {
      expect(await screen.findByText("当前事项只读，不能登记人工验收。")).toBeTruthy();
      expect(save).toHaveProperty("disabled", true);
      expect(criterion).toHaveProperty("value", "接口联调完成");
      expect(note).toHaveProperty("value", expectedNote);
      await user.click(save);
      expect(api.acceptLifecycleItem).toHaveBeenCalledTimes(1);
      return;
    }
    if (scenario === "unchanged") {
      expect(await screen.findByText("事项范围没有变化，可以继续登记。")).toBeTruthy();
      expect(note).toHaveProperty("value", expectedNote);
      expect(save).toHaveProperty("disabled", false);
    } else {
      expect(await screen.findByText(/事项范围已变化。已保留验收条目与说明/)).toBeTruthy();
      expect(criterion).toHaveProperty("value", "接口联调完成"); expect(snapshot).toHaveProperty("value", "build-7");
      expect(note).toHaveProperty("value", expectedNote);
      // 新读快照到手也不能把旧人工结论当作新范围事实，必须重新人工选择。
      expect(save).toHaveProperty("disabled", true);
      await user.click(screen.getByRole("combobox", { name: "第 1 项人工结论" }));
      await user.click(screen.getByRole("option", { name: expectedNote ? "失败" : "通过" }));
      expect(save).toHaveProperty("disabled", false);
      // 详情标识应与新读快照一致而非还显示 A；不是仅绕过 stale 判断。
      expect(screen.getByRole("heading", { level: 3, name: latest.title })).toBeTruthy();
    }
    await user.click(save);
    await waitFor(() => expect(api.acceptLifecycleItem).toHaveBeenCalledTimes(2));
    expect(api.acceptLifecycleItem).toHaveBeenNthCalledWith(2, "root-a", "item-a", expect.objectContaining({ expectedRevision: latest.revision,
      expectedScopeVersion: latest.scopeVersion, codeSnapshot: "build-7", results: [{ criterion: "接口联调完成", verdict: expectedNote ? "fail" : "pass", note: expectedNote }] }));
    if (scenario === "unchanged") expect(api.acceptLifecycleItem.mock.calls[1][2].operationId).toBe(firstOperationId);
    else expect(api.acceptLifecycleItem.mock.calls[1][2].operationId).not.toBe(firstOperationId);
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
    const detailQueue = within(screen.getByRole("complementary", { name: "当前验收队列" }));
    const switchToB = detailQueue.getByRole("button", { name: /功能 feature-b/ });
    expect(switchToB).toHaveProperty("disabled", false);
    const oldForm = await fillDraft("old-build-a", "首次 A 的验收说明");
    expect(switchToB).toHaveProperty("disabled", true);
    await user.click(switchToB);
    expect(screen.getByRole("heading", { name: firstA.title, level: 3 })).toBeTruthy();
    expect(oldForm.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "old-build-a");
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
