// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleGraph: vi.fn(), queryLifecycleRoadmap: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(), queryLifecycleGraph: api.queryLifecycleGraph,
}));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleRoadmap: api.queryLifecycleRoadmap,
}));
import LifecycleGraphView from "./LifecycleGraphView";
import LifecycleRoadmapView from "./LifecycleRoadmapView";

beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("关系图筛选与路线图信息层次", () => {
  it("图类型筛选只影响已加载对象，保留中心并提供无结果恢复", async () => {
    const user = userEvent.setup();
    const center = lifecycleItem("issue", "center", "来源需求");
    const feature = lifecycleItem("feature", "feature", "预览功能");
    const task = lifecycleItem("task", "task", "实现任务");
    api.queryLifecycleGraph.mockResolvedValue({ workspaceProjectId: "root-a", center: center.ref,
      nodes: [center, feature, task], edges: [feature, task].map((node) => ({ id: node.ref.id, from: center.ref,
        to: node.ref, relation: "related", origin: "persisted", sourceRef: null, via: [], writable: false })),
      coverage: { state: "complete", loaded: 3, total: 3, truncated: false, observedAt: FIXTURE_TIME } });
    const onOpen = vi.fn();
    render(<LifecycleGraphView request={{ workspaceProjectId: "root-a" }} center={center.ref} items={[center, feature, task]}
      active revision={0} readOnly onSelect={vi.fn()} onOpen={onOpen} onList={vi.fn()} onChanged={vi.fn()} />);
    await screen.findByRole("button", { name: "预览功能" });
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

  it("路线图按已有日期排序，待排程也保留前置依赖与来源导航", async () => {
    api.queryLifecycleRoadmap.mockResolvedValue({ total: 3, truncated: false, rows: [
      { id: "feature", kind: "feature", title: "目标日期功能", planningProjectId: "plan-a", startAt: "invalid", dueAt: "2026-12-20", dependsOn: [] },
      { id: "phase", kind: "phase", title: "先行阶段", planningProjectId: "old-plan", startAt: "2026-12-01", dueAt: "2026-12-05", dependsOn: [] },
      { id: "task", kind: "task", title: "待排程任务", planningProjectId: "plan-a", startAt: null, dueAt: null,
        dependsOn: [{ id: "dependency", title: "前置功能" }] },
    ] });
    const onPlans = vi.fn(); const onOpen = vi.fn();
    const { container } = render(<LifecycleRoadmapView request={{ workspaceProjectId: "root-a" }} active revision={0}
      onSelect={vi.fn()} onOpen={onOpen} onPlans={onPlans} />);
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
    fireEvent.click(within(pending).getByRole("button", { name: "待排程任务" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "task", id: "task", planningProjectId: "plan-a" }));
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
