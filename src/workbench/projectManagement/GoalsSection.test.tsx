// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectHubGoal } from "../../lib/contracts/models";
import GoalsSection from "./GoalsSection";
import { goalManagementCapabilities } from "./goalCapabilities";

const { listRequirements, workspaceItemList, createGoal, updateGoal } = vi.hoisted(() => ({
  listRequirements: vi.fn(),
  workspaceItemList: vi.fn(),
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
}));

vi.mock("../creative/game/requirements/api", () => ({ listRequirements }));
vi.mock("../../lib/bridge", () => ({
  workspaceItemList, projectHubGoalCreate: createGoal, projectHubGoalUpdate: updateGoal,
  projectHubGoalDelete: vi.fn(),
}));

const linked: ProjectHubGoal = {
  id: "goal", parentId: null, title: "首章", note: "", kind: "goal", metric: "",
  targetValue: null, unit: "", status: "active", source: "manual", sortOrder: 0,
  revision: 2, priority: "P1", targetDate: null, currentValue: null,
  lifecycleStageKey: "concept", createdAt: "", updatedAt: "",
  links: [{ targetKind: "requirement", targetId: "req-old", title: "已有需求", createdAt: "" }],
};
const props = { projectId: "game-a", goals: [linked], readOnly: false, onNotice: vi.fn(), onChanged: vi.fn() };
const section = (kind: string, projectId = props.projectId, requirementsEnabled = true) => (
  <GoalsSection {...props} projectId={projectId} capabilities={goalManagementCapabilities(kind, requirementsEnabled)} />
);
const edit = () => fireEvent.click(screen.getByRole("button", { name: "编辑目标：首章" }));
const openCreate = () => fireEvent.click(screen.getByRole("button", { name: "新增目标" }));
const requirements = () => within(screen.getByRole("group", { name: "关联玩家需求" }));
const items = () => within(screen.getByRole("group", { name: "关联制作事项" }));
const fakeItem = { id: "item-1", title: "制作地块" };

afterEach(cleanup);
beforeEach(() => {
  vi.resetAllMocks();
  listRequirements.mockResolvedValue({ requirements: [], total: 0 });
  workspaceItemList.mockResolvedValue({ items: [] });
  createGoal.mockResolvedValue({});
  updateGoal.mockResolvedValue({});
});

describe("结构化目标的领域边界", () => {
  it.each(["novel", "development", "general", "ai_comic"])("%s 保留通用创建和编辑，不读写游戏字段", async (kind) => {
    render(section(kind));
    edit();
    expect(screen.queryByLabelText("关联研发阶段")).toBeNull();
    expect(screen.queryByRole("group", { name: "关联玩家需求" })).toBeNull();
    expect(screen.queryByRole("group", { name: "关联制作事项" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(updateGoal).toHaveBeenCalledTimes(1));
    expect(updateGoal.mock.calls[0][2]).not.toHaveProperty("lifecycleStageKey");
    expect(updateGoal.mock.calls[0][2]).not.toHaveProperty("requirementIds");
    expect(updateGoal.mock.calls[0][2]).not.toHaveProperty("itemIds");
    await waitFor(() => expect(screen.queryByRole("group", { name: "编辑目标" })).toBeNull());
    openCreate();
    fireEvent.change(screen.getByLabelText("目标标题"), { target: { value: "整体目标" } });
    fireEvent.click(screen.getByRole("button", { name: "创建目标" }));
    await waitFor(() => expect(createGoal).toHaveBeenCalledTimes(1));
    expect(createGoal.mock.calls[0][1]).not.toHaveProperty("requirementIds");
    expect(listRequirements).not.toHaveBeenCalled();
    expect(workspaceItemList).not.toHaveBeenCalled();
  });

  it("游戏仍提供阶段和制作事项；玩家需求不可用时不发查询", async () => {
    render(section("game", props.projectId, false));
    openCreate();
    expect(screen.getByLabelText("关联研发阶段")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "关联玩家需求" })).toBeNull();
    expect(await items().findByText("本项目还没有制作事项。")).toBeTruthy();
    expect(listRequirements).not.toHaveBeenCalled();
    expect(workspaceItemList).toHaveBeenCalledWith(props.projectId);
  });

  it("玩家需求错误不污染制作事项、重试独立且不丢关联或标题", async () => {
    listRequirements.mockRejectedValueOnce(new Error("测试读取失败"))
      .mockResolvedValueOnce({ requirements: [{id: "req-old", title: "已有需求"}], total: 1 });
    workspaceItemList.mockResolvedValue({ items: [fakeItem] });
    render(section("game"));
    edit();
    expect(await requirements().findByRole("alert")).toBeTruthy();
    expect(requirements().queryByText(/来源已删除|本项目还没有玩家需求/)).toBeNull();
    expect((requirements().getByRole("checkbox", { name: /已有需求/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(await items().findByRole("checkbox", { name: "制作地块" }));
    fireEvent.change(screen.getByLabelText("目标标题"), { target: { value: "保留的新标题" } });
    fireEvent.click(requirements().getByRole("button", { name: "重试读取玩家需求" }));
    expect((await requirements().findByRole("checkbox", { name: "已有需求" }) as HTMLInputElement).checked).toBe(true);
    expect((items().getByRole("checkbox", { name: "制作地块" }) as HTMLInputElement).checked).toBe(true);
    expect(workspaceItemList).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(updateGoal).toHaveBeenCalledWith(props.projectId, "goal",
      expect.objectContaining({ title: "保留的新标题", requirementIds: ["req-old"], itemIds: ["item-1"] })));
  });

  it("候选来源都失败时各自重试；完整成功的空结果才能确认缺失", async () => {
    listRequirements.mockRejectedValueOnce(new Error("玩家需求失败"))
      .mockResolvedValueOnce({ requirements: [], total: 0 });
    workspaceItemList.mockRejectedValueOnce(new Error("制作事项失败")).mockResolvedValueOnce({ items: [] });
    render(section("game"));
    edit();
    expect(await requirements().findByRole("alert")).toBeTruthy();
    expect(await items().findByRole("alert")).toBeTruthy();
    expect(requirements().queryByText(/来源已删除/)).toBeNull();
    fireEvent.click(requirements().getByRole("button", { name: "重试读取玩家需求" }));
    expect(await requirements().findByText(/来源已删除/)).toBeTruthy();
    expect(items().getByRole("alert")).toBeTruthy();
    fireEvent.click(items().getByRole("button", { name: "重试读取制作事项" }));
    expect(await items().findByText("本项目还没有制作事项。")).toBeTruthy();
    expect(listRequirements).toHaveBeenCalledTimes(2);
  });

  it("分页只返回一部分时不把选中项误报为删除", async () => {
    listRequirements.mockResolvedValue({ requirements: [{id: "req-recent", title: "近期需求"}], total: 51 });
    render(section("game"));
    edit();
    expect(await requirements().findByText(/只显示部分候选/)).toBeTruthy();
    expect(requirements().queryByText(/来源已删除/)).toBeNull();
    expect((requirements().getByRole("checkbox", { name: /已有需求/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("制作事项在需求仍加载时可先出现；切项目后丢弃旧响应", async () => {
    let finish: (value: unknown) => void = () => {};
    listRequirements.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce({ requirements: [{ id: "req-b", title: "乙项目需求" }], total: 1 });
    workspaceItemList.mockResolvedValueOnce({ items: [fakeItem] });
    const { rerender } = render(section("game"));
    openCreate();
    expect(await items().findByRole("checkbox", { name: "制作地块" })).toBeTruthy();
    expect(requirements().getByRole("status").textContent).toContain("正在读取");
    rerender(section("game", "game-b"));
    expect(screen.queryByRole("group", { name: "新增目标" })).toBeNull();
    openCreate();
    expect(await requirements().findByRole("checkbox", { name: "乙项目需求" })).toBeTruthy();
    await act(async () => { finish({ requirements: [{ id: "req-a", title: "甲项目需求" }], total: 1 }); });
    expect(requirements().queryByRole("checkbox", { name: "甲项目需求" })).toBeNull();
    expect(requirements().getByRole("checkbox", { name: "乙项目需求" })).toBeTruthy();
  });
});
