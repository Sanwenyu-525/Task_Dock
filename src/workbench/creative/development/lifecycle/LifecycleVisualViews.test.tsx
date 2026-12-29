// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleGraph: vi.fn(), queryLifecycleRoadmap: vi.fn(), saveLifecycleSchedule: vi.fn(), queryScheduleImpact: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(), queryLifecycleGraph: api.queryLifecycleGraph,
}));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleRoadmap: api.queryLifecycleRoadmap,
  saveLifecycleSchedule: api.saveLifecycleSchedule,
  queryScheduleImpact: api.queryScheduleImpact,
}));
import LifecycleGraphView from "./LifecycleGraphView";
import LifecycleRoadmapView from "./LifecycleRoadmapView";

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("关系图筛选与路线图信息层次", () => {
  it("影响分析读取筛选之外的后继，调整延迟不写入并可打开对应详情", async () => {
    const row = {id:"a", title:"设计", kind:"feature", planningProjectId:"p", startAt:"2099-01-01", dueAt:"2099-01-03", dependsOn:[]};
    api.queryLifecycleRoadmap.mockResolvedValue({rows:[row], total:1});
    api.queryScheduleImpact.mockResolvedValue([
      {...row, planId:"p", predecessors:[], missing:0, status:"planned"},
      {...row, id:"b", title:"实现", planId:"p", predecessors:["a"], missing:0, status:"planned", startAt:"2099-01-04", dueAt:"2099-01-05"},
    ]);
    const onOpen = vi.fn();
    render(<LifecycleRoadmapView request={{workspaceProjectId:"root-a",query:"设计"}} active revision={0}
      onSelect={vi.fn()} onOpen={onOpen} onPlans={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button",{name:"影响分析：设计"}));
    const slider = await screen.findByRole("slider",{name:"额外延后天数"});
    fireEvent.change(slider,{target:{value:"4"}});
    expect(screen.getByText("新增延期 3 天")).toBeTruthy();
    expect(api.queryScheduleImpact).toHaveBeenCalledWith("root-a","feature","a");
    fireEvent.click(screen.getByRole("button",{name:"实现 · b"}));
    expect(onOpen).toHaveBeenCalledWith({workspaceProjectId:"root-a",planningProjectId:"p",kind:"feature",id:"b"},expect.any(HTMLElement));
    expect(api.saveLifecycleSchedule).not.toHaveBeenCalled();
  });
  it("从待排程设置功能开始日期和前置项，保存后回读冲突", async () => {
    const row = { id: "f1", title: "交付", kind: "feature", planningProjectId: "p", scheduleRevision: 0,
      startAt: null, dueAt: null, dependsOn: [] };
    const pred = { ...row, id: "f2", title: "验证" };
    api.queryLifecycleRoadmap.mockResolvedValueOnce({ rows: [row], total: 1 })
      .mockResolvedValueOnce({ rows: [row, pred, { ...pred, id: "f3", planningProjectId: "other", title: "其他计划" }], total: 3 })
      .mockResolvedValue({ rows: [{ ...row, startAt: "2026-12-10", scheduleRevision: 1,
        dependsOn: [{ id: "f2", title: "验证", warning: "前置截止晚于本项开始" }] }], total: 1 });
    api.saveLifecycleSchedule.mockResolvedValue(undefined);
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "a" }} active revision={0}
      onSelect={vi.fn()} onOpen={vi.fn()} onPlans={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "排期：交付" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-12-10" } });
    fireEvent.click(await screen.findByRole("button", { name: "添加前置项：验证" }));
    expect(screen.queryByText(/其他计划/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存排期" }));
    expect(await screen.findByText("前置截止晚于本项开始")).toBeTruthy();
    expect(api.saveLifecycleSchedule).toHaveBeenCalledWith({ workspaceProjectId: "a", id: "f1", kind: "feature",
      expectedRevision: 0, expectedDueAt: null, startAt: "2026-12-10", predecessorIds: ["f2"] });
  });

  it("截止前校验、循环冲突保留输入，归档行不可写", async () => {
    const row = { id: "t1", title: "发布", kind: "task", scheduleRevision: 3, startAt: null,
      dueAt: "2026-12-14T12:00:00Z", dependsOn: [{ id: "t2", title: "准备" }] };
    api.queryLifecycleRoadmap.mockResolvedValue({ rows: [row, { ...row, id: "t3", title: "历史", scheduleRevision: null }], total: 2 });
    api.saveLifecycleSchedule.mockRejectedValue(new Error("循环依赖"));
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "a" }} active revision={0}
      onSelect={vi.fn()} onOpen={vi.fn()} onPlans={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "排期：发布" }));
    expect(screen.queryByRole("button", { name: "排期：历史" })).toBeNull();
    const input = screen.getByLabelText("开始时间（本地）") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "2026-12-17T12:00" } });
    expect((screen.getByRole("button", { name: "保存排期" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "2026-12-10T12:00" } });
    fireEvent.click(screen.getByRole("button", { name: "移除前置项：准备" }));
    fireEvent.click(screen.getByRole("button", { name: "保存排期" }));
    expect(await screen.findByText(/循环依赖/)).toBeTruthy();
    expect(input.value).toBe("2026-12-10T12:00");
    expect(api.saveLifecycleSchedule).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3,
      startAt: new Date(input.value).toISOString(), predecessorIds: [] }));
  });
  it("图类型筛选只影响已加载对象，保留中心并提供无结果恢复", async () => {
    const user = userEvent.setup();
    const center = lifecycleItem("issue", "center", "来源需求");
    const feature = lifecycleItem("feature", "feature", "预览功能");
    const task = lifecycleItem("task", "task", "实现任务");
    task.priority = { namespace: "task", raw: 2, label: "2" };
    api.queryLifecycleGraph.mockResolvedValue({ workspaceProjectId: "root-a", center: center.ref,
      nodes: [center, feature, task], edges: [feature, task].map((node) => ({ id: node.ref.id, from: center.ref,
        to: node.ref, relation: "related", origin: "persisted", sourceRef: null, via: [], writable: false })),
      coverage: { state: "complete", loaded: 3, total: 3, truncated: false, observedAt: FIXTURE_TIME } });
    const onOpen = vi.fn();
    render(<LifecycleGraphView request={{ workspaceProjectId: "root-a" }} center={center.ref} items={[center, feature, task]}
      active revision={0} readOnly onSelect={vi.fn()} onOpen={onOpen} onList={vi.fn()} onChanged={vi.fn()} />);
    await screen.findByRole("button", { name: "预览功能" });
    expect(screen.getByText(/中心 · 功能需求/)).toBeTruthy();
    expect(screen.getByText(/任务 · .* · 中$/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /查看关系与来源/ }));
    const origin = screen.getByRole("button", { name: /来源需求 → .* → 预览功能/ });
    origin.focus();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "关系详情" }));
    await user.click(screen.getByRole("button", { name: "关闭关系详情" }));
    expect(document.activeElement).toBe(origin);
    await user.click(screen.getByRole("button", { name: "打开预览功能详情" }));
    expect(onOpen).toHaveBeenCalledWith(feature.ref, expect.any(HTMLElement));
    await user.click(screen.getByRole("combobox", { name: "关系图对象类型" }));
    await user.click(screen.getByRole("option", { name: "任务" }));
    expect(screen.getByRole("button", { name: "来源需求" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "实现任务" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "预览功能" })).toBeNull();
    expect(screen.getByText(/当前显示 2 个对象、1 条关系/)).toBeTruthy();
    await user.click(screen.getByRole("combobox", { name: "关系图对象类型" }));
    await user.click(screen.getByRole("option", { name: "设计文档" }));
    expect(screen.getByText("当前分支没有该类型的关联对象")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "显示全部类型" }));
    expect(screen.getByRole("button", { name: "预览功能" })).toBeTruthy();
    expect(api.queryLifecycleGraph).toHaveBeenCalledTimes(1);
  });

  it("按需读取并显示不可解除的真实版本来源", async () => {
    const center = lifecycleItem("feature", "feature", "真实功能");
    const source = vi.fn();
    api.queryLifecycleGraph.mockImplementation(async (request) => ({ workspaceProjectId:"root-a", center:center.ref,
      nodes:[center], edges:[], coverage:{state:"complete",loaded:1,total:null,truncated:false,observedAt:FIXTURE_TIME},
      artifacts:request.includeArtifacts ? [{kind:"release",id:"release-id",title:"v1.2",observedAt:FIXTURE_TIME,
        sourceDomain:"development_releases",sourceContext:"published"}] : [] }));
    render(<LifecycleGraphView request={{workspaceProjectId:"root-a"}} center={center.ref} items={[center]} active
      revision={0} readOnly={false} onSelect={vi.fn()} onOpen={vi.fn()} onList={vi.fn()} onChanged={vi.fn()} onVersion={source} />);
    await screen.findByRole("button",{name:"真实功能"});
    expect(screen.queryByRole("button",{name:/^v1\.2$/})).toBeNull();
    fireEvent.click(screen.getByRole("button",{name:"交付证据"}));
    fireEvent.click(await screen.findByRole("button",{name:/^v1\.2$/}));
    fireEvent.click(screen.getByRole("button",{name:"打开来源版本"}));
    expect(source).toHaveBeenCalledWith("release-id");
    expect(api.queryLifecycleGraph).lastCalledWith(expect.objectContaining({includeArtifacts:true,maxNodes:80,depth:1}));
    expect(screen.queryByRole("button",{name:"解除这条关系"})).toBeNull();
  });

  it("同名任务跨已排期和待排程也能区分", async () => {
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 2, truncated: false, rows: ["a", "b"].map(id => ({
      id, kind: "task", title: "验收说明", startAt: null, dueAt: id === "a" ? "2026-12-12" : null, dependsOn: [],
    })) });
    const onOpen = vi.fn();
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={vi.fn()} onOpen={onOpen} onPlans={vi.fn()} />);
    await screen.findByRole("button", { name: "验收说明 · #a" });
    fireEvent.click(screen.getByRole("button", { name: "打开详情：验收说明 · #a" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: "a" }), expect.any(HTMLElement));
    fireEvent.click(screen.getByRole("button", { name: "验收说明 · #b" }));
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: "b" }), expect.any(HTMLElement));
  });

  it("路线图按已有日期排序，待排程也保留前置依赖与来源导航", async () => {
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 5, truncated: false, rows: [
      { id: "feature", kind: "feature", title: "目标日期功能", planningProjectId: "plan-a", startAt: "invalid", dueAt: "2026-12-20", dependsOn: [] },
      { id: "phase", kind: "phase", title: "先行阶段", planningProjectId: "old-plan", startAt: "2026-12-01", dueAt: "2026-12-05", dependsOn: [] },
      { id: "task", kind: "task", title: "待排程任务", planningProjectId: "plan-a", startAt: null, dueAt: null,
        dependsOn: [{ id: "dependency", title: "前置功能" }] },
      { id: "pending-phase", kind: "phase", title: "待排程阶段", planningProjectId: "plan-a", startAt: null, dueAt: null, dependsOn: [] },
      { id: "pending-mile", kind: "milestone", title: "待排程里程碑", planningProjectId: "plan-a", startAt: null, dueAt: null, dependsOn: [] },
    ] });
    const onPlans = vi.fn(); const onOpen = vi.fn(); const onSelect = vi.fn();
    const { container } = render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={onSelect} onOpen={onOpen} onPlans={onPlans} />);
    await screen.findByRole("button", { name: "先行阶段" });
    const tableRows = within(screen.getByRole("table")).getAllByRole("row");
    expect(within(tableRows[1]).getByRole("button", { name: "先行阶段" })).toBeTruthy();
    expect(within(tableRows[2]).getByRole("button", { name: "目标日期功能" })).toBeTruthy();
    expect(container.querySelectorAll(".lifecycle-date-range")).toHaveLength(1);
    expect(container.querySelectorAll(".lifecycle-date-point")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "查看计划：先行阶段" }));
    expect(onPlans).toHaveBeenCalledWith("old-plan", "phase");
    const pending = screen.getByRole("region", { name: "待排程" });
    expect(within(pending).getByText("前置功能")).toBeTruthy();
    const pendingPhase = within(pending).getByRole("button", { name: "查看计划：待排程阶段" });
    expect(pendingPhase.getAttribute("data-tip")).toBe("查看计划");
    fireEvent.click(pendingPhase);
    expect(onPlans).toHaveBeenCalledWith("plan-a", "pending-phase");
    fireEvent.click(within(pending).getByRole("button", { name: "查看计划：待排程里程碑" }));
    expect(onPlans).toHaveBeenCalledWith("plan-a", "pending-mile");
    expect(onOpen).not.toHaveBeenCalled();
    expect(onSelect).not.toHaveBeenCalled();

    const scheduledTitle = screen.getByRole("button", { name: "目标日期功能" });
    const scheduledOpen = screen.getByRole("button", { name: "打开详情：目标日期功能" });
    const scheduledRef = expect.objectContaining({ kind: "feature", id: "feature", planningProjectId: "plan-a" });
    fireEvent.click(scheduledTitle);
    expect(onSelect).toHaveBeenCalledWith(scheduledRef, scheduledTitle);
    fireEvent.keyDown(scheduledTitle, { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(scheduledRef, scheduledTitle);
    fireEvent.click(scheduledOpen);
    expect(onOpen).toHaveBeenLastCalledWith(scheduledRef, scheduledOpen);

    const pendingOpen = within(pending).getByRole("button", { name: "打开详情：待排程任务" });
    const pendingTitle = within(pending).getByRole("button", { name: "待排程任务" });
    const pendingRef = expect.objectContaining({ kind: "task", id: "task", planningProjectId: "plan-a" });
    fireEvent.click(pendingOpen);
    expect(onOpen).toHaveBeenLastCalledWith(pendingRef, pendingOpen);
    fireEvent.click(pendingTitle);
    expect(onOpen).toHaveBeenLastCalledWith(pendingRef, pendingTitle);
  });

  it("路线图保留日历日期、对齐本地任务日期并拒绝不存在的日期", async () => {
    const localInstant = new Date(2026, 11, 1, 0, 30).toISOString();
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 4, truncated: false, rows: [
      { id: "feature", kind: "feature", title: "日历目标", planningProjectId: "plan-a", startAt: null, dueAt: "2026-12-01", dependsOn: [] },
      { id: "task", kind: "task", title: "本地时刻", planningProjectId: "plan-a", startAt: null, dueAt: localInstant, dependsOn: [] },
      { id: "phase", kind: "phase", title: "同日起止", planningProjectId: "plan-a", startAt: "2026-12-01", dueAt: "2026-12-01", dependsOn: [] },
      { id: "bad", kind: "milestone", title: "无效日历日", planningProjectId: "plan-a", startAt: null, dueAt: "2026-02-30", dependsOn: [] },
    ] });
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={vi.fn()} onOpen={vi.fn()} onPlans={vi.fn()} />);
    await screen.findByRole("button", { name: "日历目标" });
    const feature = screen.getByRole("button", { name: "日历目标" }).closest("tr")!;
    const task = screen.getByRole("button", { name: "本地时刻" }).closest("tr")!;
    const phase = screen.getByRole("button", { name: "同日起止" }).closest("tr")!;
    const featureMark = feature.querySelector<HTMLElement>(".lifecycle-date-point")!;
    expect(featureMark.style.left).toBe("0%");
    expect(task.querySelector<HTMLElement>(".lifecycle-date-point")?.style.left).toBe(featureMark.style.left);
    expect(task.querySelector(".dwl-roadmap-dates")?.textContent).toBe(feature.querySelector(".dwl-roadmap-dates")?.textContent);
    expect(feature.querySelector(".dwl-roadmap-dates")?.textContent).toMatch(/12月01日|Dec 01, 2026/);
    expect(phase.querySelector(".lifecycle-date-point")).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "待排程" })).getByRole("button", { name: "无效日历日" })).toBeTruthy();
  });

  it("异常起止日期保留原值和提示，按绘制的目标单点排序且不拉长时间轴", async () => {
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 2, truncated: false, rows: [
      { id: "normal", kind: "milestone", title: "正常目标", planningProjectId: "plan-a",
        startAt: null, dueAt: "2026-12-15", dependsOn: [] },
      { id: "reverse", kind: "phase", title: "逆序阶段", planningProjectId: "plan-a",
        startAt: "2026-12-31", dueAt: "2026-12-01", dependsOn: [] },
    ] });
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={vi.fn()} onOpen={vi.fn()} onPlans={vi.fn()} />);
    await screen.findByRole("button", { name: "逆序阶段" });
    const [, reverse, normal] = within(screen.getByRole("table")).getAllByRole("row");
    expect(within(reverse).getByRole("button", { name: "逆序阶段" })).toBeTruthy();
    expect(within(normal).getByRole("button", { name: "正常目标" })).toBeTruthy();
    const shownDates = reverse.querySelector(".dwl-roadmap-dates")?.textContent;
    expect(shownDates).toMatch(/12月31日|Dec 31, 2026/);
    expect(shownDates).toMatch(/12月01日|Dec 01, 2026/);
    expect(within(reverse).getByText("开始晚于目标，请在来源编辑器核对。")).toBeTruthy();
    expect(reverse.querySelector<HTMLElement>(".lifecycle-date-point")?.style.left).toBe("0%");
    expect(normal.querySelector<HTMLElement>(".lifecycle-date-point")?.style.left).toBe("100%");
  });

  it("路线图失败能重试，空范围提供目标与计划入口", async () => {
    const user = userEvent.setup();
    api.queryLifecycleRoadmap.mockRejectedValueOnce(new Error("读取中断"))
      .mockResolvedValueOnce({ rows: [], total: 0, truncated: false });
    const onPlans = vi.fn();
    render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={vi.fn()} onOpen={vi.fn()} onPlans={onPlans} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("读取中断"));
    await user.click(screen.getByRole("button", { name: "重试路线图" }));
    await screen.findByText("当前范围没有可展示的排期对象");
    await user.click(screen.getByRole("button", { name: "前往目标与计划" }));
    expect(onPlans).toHaveBeenCalledWith();
  });
});
