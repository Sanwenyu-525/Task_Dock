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

/** 质量待办夹具：原生状态与人工验收状态互相独立，避免把完成状态当成验收通过。 */
function qualityQueueRow(id: string, qualityState: "unrecorded" | "current" | "stale", native = "review") {
  return { ref: { workspaceProjectId: "root-a", kind: "feature" as const, id, planningProjectId: "plan-a" },
    title: `功能 ${id}`, nativeStatus: { namespace: "feature", value: native, label: native === "review" ? "评审中" : "已完成" },
    qualityState, lastAt: "2026-12-04T09:00:00Z" };
}
const qualityViewProps = { selected: null, active: true, revision: 0, readOnly: false, onSelect: vi.fn(), onFeature: vi.fn(),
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
    expect(screen.getByText(/未登记 1 · 待复验 0 · 已有记录 1/)).toBeTruthy();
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
