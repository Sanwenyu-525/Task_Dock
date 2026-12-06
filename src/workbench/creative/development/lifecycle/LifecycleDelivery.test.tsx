// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lifecycleItem, lifecyclePage, lifecycleQuality, lifecycleRelease } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleRoadmap: vi.fn(), queryLifecycleQuality: vi.fn(), queryLifecycleQualityQueue: vi.fn(),
  acceptLifecycleFeature: vi.fn(), queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn(), queryLifecycleItems: vi.fn(), dwsGitRiskProbe: vi.fn() }));
vi.mock("../ipc", async (original) => ({ ...await original<typeof import("../ipc")>(), dwsGitRiskProbe: api.dwsGitRiskProbe }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleItems: api.queryLifecycleItems,
}));
import LifecycleRoadmapView from "./LifecycleRoadmapView";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import LifecycleQualityView from "./LifecycleQualityView";
import LifecycleReleasesView from "./LifecycleReleasesView";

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
    fireEvent.click(within(screen.getByRole("region", { name: "待排程" })).getByRole("button", { name: "待排程任务" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "task", id: "task-a", planningProjectId: "plan-a" }));
  });

  it("质量页缺证据时仍可如实登记阻塞，必填快照和说明，不会伪造通过", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality(); quality.evidence = []; quality.unavailableSources = ["交接台账"];
    api.queryLifecycleQuality.mockResolvedValue(quality); api.acceptLifecycleFeature.mockResolvedValue("review-a");
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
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
    expect(screen.getByText(/旧版回归快照标题/)).toBeTruthy();
  });

  it("质量待办为空时给真实规划入口，不凭空生成验收或计划", async () => {
    api.queryLifecycleQualityQueue.mockResolvedValue({ features: [], total: 0, truncated: false }); const onPlans = vi.fn();
    render(<LifecycleQualityView request={{ workspaceProjectId: "root-a" }} selected={null} active revision={0} readOnly={false}
      onSelect={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onPlans={onPlans} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "前往规划创建功能与标准" }));
    expect(onPlans).toHaveBeenCalled(); expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
  });

  it("同名标准保留各自输入，代码探测仅显式执行，范围变更后保留草稿并重新核对", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality(); quality.criteria = "重复标准\n\n重复标准";
    let probed = false;
    api.queryLifecycleQuality.mockImplementation(async () => ({ ...quality, scopeVersion: probed ? "scope-new" : "scope-1" }));
    api.dwsGitRiskProbe.mockImplementation(async () => { probed = true; return { risk: { persisted: true, history: [{ dirtyCount: 2 }] } }; });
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
    await screen.findByText("读取范围已变化。草稿仍保留，请读取最新范围后再次核对。");
    expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", true);
    expect(notes[0]).toHaveProperty("value", "第一项核对说明"); expect(notes[1]).toHaveProperty("value", "第二项核对说明");
    await user.click(screen.getByRole("button", { name: "读取最新范围后重新核对" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "确认登记人工验收" })).toHaveProperty("disabled", false));
  });

  it("版本快照可追溯，登记发布先确认实际目标/方式/证据再发专门命令", async () => {
    const user = userEvent.setup(); const release = lifecycleRelease(); let published = false;
    api.queryLifecycleReleases.mockImplementation(async () => ({ releases: [{ ...release, status: published ? "published" : "draft" }],
      deliverables: [], builds: [], truncated: false, readOnly: false }));
    api.writeLifecycleRelease.mockImplementation(async () => { published = true; return release.id; });
    render(<LifecycleReleasesView root="root-a" items={[lifecycleItem("feature", "feature-a", "预览功能")]} plans={lifecyclePage().plans}
      active revision={0} readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "0.6.0" }));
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

  it("更早版本支持前后翻页，来源版本用 ID 精确读取而非只在首页查找", async () => {
    const user = userEvent.setup(); const first = lifecycleRelease(); const old = { ...first, id: "old-release", version: "0.1.0" };
    api.queryLifecycleReleases.mockImplementation(async (_root: string, options: { beforeId?: string; releaseId?: string } = {}) => ({
      releases: options.beforeId || options.releaseId ? [old] : [first], deliverables: [], builds: [], readOnly: false,
      truncated: false, nextBeforeId: options.beforeId || options.releaseId ? null : "release-a",
    }));
    const props = { root: "root-a", items: [], plans: lifecyclePage().plans, active: true, revision: 0, readOnly: false,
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
});
