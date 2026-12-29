/** @vitest-environment jsdom */
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanningFeature, PlanningMilestone, PlanningPlan } from "../../lib/bridge";
import { usePlanningStore } from "../../store/usePlanningStore";
import FeatureListView from "./FeatureListView";

const feature: PlanningFeature = {
  id: "f1", project_id: "plan", title: "任务详情", description: "", acceptance_criteria: "",
  status: "planned", priority: "P1", milestone_id: null, milestone_name: null,
  target_date: null, sort_order: 0, created_at: "", updated_at: "", completed_at: null,
  steps: [], step_done: 0, step_total: 0,
};
const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
const scrolled = vi.fn();

beforeEach(() => {
  usePlanningStore.setState({
    activePlanId: "plan", loadedForPlan: "plan", features: [feature, { ...feature, id: "f2", priority: "P0" }],
    featuresLoading: false, featuresError: null, loadActivity: vi.fn(),
  });
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value(this: HTMLElement, options: ScrollIntoViewOptions) {
      const card = this.closest<HTMLElement>("[data-feature-id]");
      if (card) scrolled(card.dataset.featureId, this.getAttribute("aria-expanded"), !!card.querySelector(".planning-detail"), options);
      if (this.matches(".planning-feature-toolbar")) scrolled("toolbar", options);
    },
  });
});

afterEach(() => {
  cleanup();
  scrolled.mockClear();
  if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
  else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  usePlanningStore.setState(usePlanningStore.getInitialState(), true);
});

function List({ initial }: { initial?: string }) {
  const [focus, setFocus] = useState(initial);
  const [milestone, setMilestone] = useState<string>();
  return <>
    <button onClick={() => setFocus("f1")}>查看第一个功能</button>
    <button onClick={() => setMilestone("m1")}>查看里程碑</button>
    <FeatureListView focusFeatureId={focus} onFocusConsumed={() => setFocus(undefined)} onOpenMilestones={() => {}}
      milestoneFilterId={milestone} onClearMilestoneFilter={() => setMilestone(undefined)} />
  </>;
}

describe("规划功能可见定位", () => {
  it("编辑中的计划归档后保留草稿，点击与键盘均不能继续写入", () => {
    const plan: PlanningPlan = { id: "plan", name: "当前计划", description: "", status: "in_progress", archived: false,
      target_date: null, sort_order: 0, created_at: "", updated_at: "", stats: { feature_total: 2, feature_completed: 0,
        feature_in_progress: 0, feature_blocked: 0, feature_planned: 2, feature_review: 0, feature_paused: 0, has_features: true, progress_percent: 0 } };
    const updateFeature = vi.fn(async () => feature);
    usePlanningStore.setState({ plans: [plan], updateFeature });
    render(<List initial="f1" />);
    fireEvent.click(screen.getByRole("button", { name: "编辑功能 任务详情" }));
    const editor = within(screen.getByRole("region", { name: "编辑功能" }));
    const title = editor.getByRole("textbox", { name: "功能名称" });
    fireEvent.change(title, { target: { value: "未保存的草稿" } });
    expect(editor.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false);
    act(() => usePlanningStore.setState({ plans: [{ ...plan, archived: true }] }));
    const save = editor.getByRole("button", { name: "保存" });
    expect(title).toHaveProperty("value", "未保存的草稿");
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(save); fireEvent.keyDown(save, { key: "Enter" });
    expect(updateFeature).not.toHaveBeenCalled();
    expect(editor.getByText(/草稿仍保留，暂不能保存/)).toBeTruthy();
  });

  it("父页立即消费意图，仍在展开详情提交后将同名目标标题滚到可见区顶部", () => {
    render(<List initial="f2" />);
    expect(scrolled).toHaveBeenCalledExactlyOnceWith("f2", "true", true, {
      block: "start", inline: "nearest", behavior: "instant",
    });
    fireEvent.click(screen.getByText("查看第一个功能"));
    expect(scrolled).toHaveBeenLastCalledWith("f1", "true", true, expect.anything());
    expect(scrolled).toHaveBeenCalledTimes(2);
  });

  it("保活列表清掉旧优先级，恢复被隐藏的功能并展开", () => {
    const { container } = render(<List />);
    fireEvent.click(screen.getByRole("combobox", { name: "按优先级筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "P0（紧急）" }));
    expect(container.querySelector('[data-feature-id="f1"]')).toBeNull();
    fireEvent.click(screen.getByText("查看第一个功能"));
    expect(container.querySelector('[data-feature-id="f1"] .planning-detail')).not.toBeNull();
    expect(scrolled).toHaveBeenCalledExactlyOnceWith("f1", "true", true, expect.anything());
  });

  it("从已展开的卡片跳到里程碑时显示筛选位置，保留目标筛选且同一里程碑可重访", () => {
    usePlanningStore.setState({
      milestones: [{ id: "m1", name: "验收" } as PlanningMilestone],
      features: [{ ...feature, milestone_id: "m1" }, { ...feature, id: "f2" }],
    });
    const { container } = render(<List initial="f1" />);
    for (const id of [1, 2]) {
      fireEvent.click(screen.getByText("查看里程碑"));
      expect(screen.getByRole("combobox", { name: "按里程碑筛选" }).textContent).toContain("验收");
      expect(container.querySelector(".planning-detail")).toBeNull();
      expect(container.querySelector('[data-feature-id="f2"]')).toBeNull();
      expect(scrolled).toHaveBeenLastCalledWith("toolbar", expect.objectContaining({ block: "start" }));
      expect(scrolled).toHaveBeenCalledTimes(id + 1);
    }
  });
});
