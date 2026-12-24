// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeModuleProps } from "../../types";
import GameLifecyclePanel from "./GameLifecyclePanel";
import * as api from "./api";
import type { Lifecycle } from "./api";
import EvidenceReference from "./EvidenceReference";
import { listRequirements } from "../requirements/api";
import { gameTestFactList } from "../testFactApi";

vi.mock("./api", async (load) => ({ ...(await load<typeof import("./api")>()), getLifecycle: vi.fn(), applyLifecycle: vi.fn(), getOlderActivity: vi.fn() }));
vi.mock("../requirements/api", async (load) => ({ ...(await load<typeof import("../requirements/api")>()), listRequirements: vi.fn() }));
vi.mock("../testFactApi", async (load) => ({ ...(await load<typeof import("../testFactApi")>()), gameTestFactList: vi.fn() }));
vi.mock("../GameContentDialog", () => ({ default: ({ initialObjectId, initialView, onClose }: {
  initialObjectId?: string; initialView?: string; onClose: () => void;
}) => <button onClick={onClose}>关闭 {initialObjectId} {initialView}</button> }));

const props: CreativeModuleProps = { projectId: "forest", kind: "game", projectName: "林间", archived: false,
  rootExists: true, rootPath: null, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
const state: Lifecycle = { projectId: "forest", stage: "concept", iteration: 1, revision: 0, readOnly: false,
  stages: [{ id: "concept", label: "创意与立项" }, { id: "pre_production", label: "预制作与 GDD" }],
  gate: { nextStage: "pre_production", ready: false, reviewLabel: "批准阶段",
    requirements: [{ kind: "brief", label: "立项材料", met: false, reason: "登记核心体验", evidenceIds: [] }] }, evidence: [], activity: [] };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getLifecycle).mockResolvedValue(state);
  vi.mocked(listRequirements).mockResolvedValue({ requirements: [], total: 0, readOnly: false });
});
afterEach(cleanup);

async function fillBrief() {
  fireEvent.click(await screen.findByRole("button", { name: "登记立项材料" }));
  const dialog = within(screen.getByRole("dialog", { name: "登记阶段证据" }));
  fireEvent.change(dialog.getByLabelText("标题"), { target: { value: "核心循环" } });
  fireEvent.change(dialog.getByLabelText("来源"), { target: { value: "设计会议" } });
  fireEvent.change(dialog.getByLabelText("证据说明"), { target: { value: "按键避开障碍，完成三圈" } });
  return dialog;
}

it("从具体缺项登记证据并使用服务端返回的评审状态", async () => {
  vi.mocked(api.applyLifecycle).mockResolvedValue({ ...state, revision: 1, gate: { ...state.gate, ready: true,
    requirements: [{ ...state.gate.requirements[0], met: true, reason: "已有证据" }] } });
  render(<GameLifecyclePanel {...props} />);
  const approve = await screen.findByRole("button", { name: "批准阶段" });
  expect((approve as HTMLButtonElement).disabled).toBe(true);
  const dialog = await fillBrief();
  fireEvent.click(dialog.getByRole("button", { name: "保存证据" }));
  await waitFor(() => expect(api.applyLifecycle).toHaveBeenCalledWith("forest", 0, expect.objectContaining({
    type: "record_evidence", kind: "brief", title: "核心循环", source: "设计会议", details: "按键避开障碍，完成三圈",
  })));
  expect(await screen.findByText("证据已登记")).toBeTruthy();
  expect((approve as HTMLButtonElement).disabled).toBe(false);
});

it.each([49, 0])("证据候选末页重试后总数变为 %i，回首页且保留证据草稿", async (total) => {
  const requirement = { id: "r2", projectId: "forest", title: "仍存在的玩家需求", problem: "", goal: "",
    acceptanceCriteria: [], revision: 1, createdAt: "", updatedAt: "" };
  const recovered = { requirements: total ? [requirement] : [], total, readOnly: false };
  let complete!: (value: typeof recovered) => void;
  const delayed = new Promise<typeof recovered>((resolve) => { complete = resolve; });
  vi.mocked(listRequirements)
    .mockResolvedValueOnce({ ...recovered, requirements: [requirement], total: 51 })
    .mockRejectedValueOnce(new Error("末页读取失败"))
    .mockResolvedValueOnce({ ...recovered, requirements: [] })
    .mockReturnValueOnce(delayed);

  render(<GameLifecyclePanel {...props} />);
  const dialog = await fillBrief();
  fireEvent.click(await dialog.findByRole("button", { name: "下一页需求" }));
  expect(await dialog.findByText("末页读取失败")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "重新读取" }));
  await waitFor(() => expect(vi.mocked(listRequirements).mock.calls.map((args) => args[1])).toEqual([0, 50, 50, 0]));
  const picker = dialog.getByRole<HTMLButtonElement>("combobox", { name: "关联玩家需求" });
  expect(picker.disabled).toBe(true);
  expect(picker.textContent).toContain("读取中…");
  expect(dialog.queryByText("暂无可选记录")).toBeNull();

  await act(async () => complete(recovered));
  expect(picker.disabled).toBe(false);
  expect(dialog.queryByRole("button", { name: "上一页需求" })).toBeNull();
  expect(dialog.getByLabelText<HTMLInputElement>("标题").value).toBe("核心循环");
  expect(dialog.getByLabelText<HTMLInputElement>("来源").value).toBe("设计会议");
  expect(dialog.getByLabelText<HTMLTextAreaElement>("证据说明").value).toBe("按键避开障碍，完成三圈");
  expect(api.applyLifecycle).not.toHaveBeenCalled();

  if (total) {
    fireEvent.click(picker);
    expect(await screen.findByRole("option", { name: "仍存在的玩家需求" })).toBeTruthy();
  } else {
    expect(picker.textContent).toContain("暂无可选记录");
  }
});

it("报告本页无合格测试，但仍按服务端事实总数允许翻页", async () => {
  const failed = {
    factId: "project_test:failed", recordKind: "project_test", recordId: "failed",
    projectId: "forest", title: "失败测试", scope: "", result: "failed",
    source: "manual", trust: "manual", environment: "", evidenceStatus: "reported", executedAt: "2026-12-06", buildId: "b1",
  } as const;
  vi.mocked(gameTestFactList)
    .mockResolvedValueOnce({ facts: [failed], total: 51 })
    .mockResolvedValueOnce({ facts: [{ ...failed, factId: "project_test:eligible", recordId: "eligible",
      title: "下一页通过测试", result: "passed" }], total: 51 });
  render(<EvidenceReference projectId="forest" kind="test" value="" onChange={vi.fn()} />);
  expect(await screen.findByText("本页暂无符合条件的测试")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "下一页测试" }));
  await waitFor(() => expect(vi.mocked(gameTestFactList).mock.calls.map(([request]) => request.offset)).toEqual([0, 50]));
  const picker = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联测试" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  fireEvent.click(picker);
  expect(await screen.findByRole("option", { name: /下一页通过测试/ })).toBeTruthy();
});

it("证据候选翻页不清除已选需求，提交仍关联原记录", async () => {
  const requirement = { id: "original", projectId: "forest", title: "原选需求", problem: "", goal: "",
    acceptanceCriteria: [], revision: 1, createdAt: "", updatedAt: "" };
  vi.mocked(listRequirements)
    .mockResolvedValueOnce({ requirements: [requirement], total: 51, readOnly: false })
    .mockResolvedValueOnce({ requirements: [{ ...requirement, id: "other", title: "下一页需求项" }], total: 51, readOnly: false });
  vi.mocked(api.applyLifecycle).mockResolvedValue({ ...state, revision: 1 });
  render(<GameLifecyclePanel {...props} />);
  const dialog = await fillBrief();
  const picker = dialog.getByRole<HTMLButtonElement>("combobox", { name: "关联玩家需求" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "原选需求" }));
  fireEvent.click(dialog.getByRole("button", { name: "下一页需求" }));
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(picker.textContent).toContain("原选需求");
  fireEvent.click(picker);
  expect(await screen.findByRole("option", { name: "下一页需求项" })).toBeTruthy();
  fireEvent.keyDown(picker, { key: "Escape" });
  fireEvent.click(dialog.getByRole("button", { name: "保存证据" }));
  await waitFor(() => expect(api.applyLifecycle).toHaveBeenCalledWith("forest", 0, expect.objectContaining({
    type: "record_evidence", referenceId: "original",
  })));
});

it("浏览测试证据下一页失败后，保留原选项、重试并允许明确清除", async () => {
  const selected = {
    factId: "project_test:selected", recordKind: "project_test", recordId: "selected",
    projectId: "forest", title: "已选测试", scope: "", result: "passed",
    source: "manual", trust: "manual", environment: "", evidenceStatus: "reported", executedAt: "2026-12-06", buildId: "b1",
  } as const;
  vi.mocked(gameTestFactList)
    .mockResolvedValueOnce({ facts: [selected], total: 51 })
    .mockRejectedValueOnce(new Error("读取下一页测试失败"))
    .mockResolvedValueOnce({ facts: [{ ...selected, factId: "project_test:other", recordId: "other", title: "另一项测试" }], total: 51 })
    .mockResolvedValueOnce({ facts: [{ ...selected, title: "更新后的测试标题" }], total: 51 })
    .mockResolvedValueOnce({ facts: [{ ...selected, result: "failed", title: "不合格的测试标题" }], total: 51 });
  const onChange = vi.fn();
  const pickerFor = (value: string) => <EvidenceReference projectId="forest" kind="test" value={value} onChange={onChange} />;
  const { rerender } = render(pickerFor(""));
  const picker = screen.getByRole<HTMLButtonElement>("combobox", { name: "关联测试" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: /已选测试/ }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith(selected.factId);
  rerender(pickerFor(selected.factId));
  onChange.mockClear();

  fireEvent.click(screen.getByRole("button", { name: "下一页测试" }));
  expect((await screen.findByRole("alert")).textContent).toContain("读取下一页测试失败");
  expect(picker.disabled).toBe(true);
  expect(picker.textContent).toContain("已选测试");
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(picker.textContent).toContain("已选测试");
  expect(vi.mocked(gameTestFactList).mock.calls.map(([request]) => request.offset)).toEqual([0, 50, 50]);
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "上一页测试" }));
  await waitFor(() => expect(picker.textContent).toContain("更新后的测试标题"));
  fireEvent.click(screen.getByRole("button", { name: "下一页测试" }));
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(picker.textContent).toContain("更新后的测试标题");
  expect(picker.textContent).not.toContain("不合格的测试标题");
  expect(onChange).not.toHaveBeenCalled();

  fireEvent.click(picker);
  fireEvent.click(await screen.findByRole("option", { name: "本页暂无符合条件的测试" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("");
  rerender(pickerFor(""));
  expect(picker.textContent).not.toContain("更新后的测试标题");
});

it("并发修改后保留草稿，操作者核对新版本后才能再次保存", async () => {
  vi.mocked(api.applyLifecycle).mockRejectedValueOnce(new Error("版本冲突")).mockResolvedValueOnce({ ...state, revision: 2 });
  render(<GameLifecyclePanel {...props} />);
  const dialog = await fillBrief();
  fireEvent.click(dialog.getByRole("button", { name: "保存证据" }));
  expect(await screen.findByText("版本冲突")).toBeTruthy();
  vi.mocked(api.getLifecycle).mockResolvedValueOnce({ ...state, revision: 1 });
  fireEvent.click(dialog.getByRole("button", { name: "刷新并核对" }));
  const accept = await dialog.findByRole("button", { name: "采用当前版本" });
  expect((dialog.getByLabelText("标题") as HTMLInputElement).value).toBe("核心循环");
  expect((dialog.getByRole("button", { name: "保存证据" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(accept);
  fireEvent.click(dialog.getByRole("button", { name: "保存证据" }));
  await waitFor(() => expect(api.applyLifecycle).toHaveBeenLastCalledWith("forest", 1, expect.objectContaining({ title: "核心循环" })));
});

it("归档项目可查决策历史，隐藏登记与评审操作", async () => {
  render(<GameLifecyclePanel {...props} archived />);
  fireEvent.click(await screen.findByRole("tab", { name: "决策历史" }));
  expect(screen.queryByRole("button", { name: "登记证据" })).toBeNull();
  expect(screen.queryByRole("button", { name: "批准阶段" })).toBeNull();
  expect(screen.getByText("项目的证据登记和评审决定会出现在这里。")).toBeTruthy();
});

it("档案页签支持键盘切换和面板关联，切换不重新读取生命周期", async () => {
  render(<GameLifecyclePanel {...props} />);
  const tabs = within(await screen.findByRole("tablist", { name: "档案视图" }));
  const evidence = tabs.getByRole("tab", { name: "阶段证据" });
  const history = tabs.getByRole("tab", { name: "决策历史" });
  evidence.focus();
  fireEvent.keyDown(evidence, { key: "ArrowRight" });
  expect(document.activeElement).toBe(history);
  expect(history.getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel", { name: "决策历史" }).id).toBe(history.getAttribute("aria-controls"));
  fireEvent.keyDown(history, { key: "Home" });
  expect(document.activeElement).toBe(evidence);
  expect(screen.getByRole("tabpanel", { name: "阶段证据" }).id).toBe(evidence.getAttribute("aria-controls"));
  expect(api.getLifecycle).toHaveBeenCalledTimes(1);
});

it("列出质量阻断及其对象，处理后返回重新检查当前门禁", async () => {
  vi.mocked(api.getLifecycle).mockResolvedValueOnce({ ...state, gate: { ...state.gate, requirements: [{
    kind: "quality_blockers", label: "P0 / P1 阻断", met: false, reason: "尚有质量阻断", evidenceIds: [],
    blockers: [{ id: "b1", objectId: "dock", title: "触碰码头后崩溃", objectTitle: "港口返航", severity: "P0" }],
  }] } });
  render(<GameLifecyclePanel {...props} />);
  fireEvent.click(await screen.findByText("查看 1 项阻断"));
  fireEvent.click(screen.getByRole("button", { name: "P0 · 触碰码头后崩溃，查看港口返航的测试与验收" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭 dock quality" }));
  await waitFor(() => expect(api.getLifecycle).toHaveBeenCalledTimes(2));
});

it("从评审条件打开更早的证据，可翻过不含该证据的一页", async () => {
  const event: api.Activity = { revision: 105, type: "evidence_recorded", fromStage: "concept", toStage: "concept",
    iteration: 1, reason: "", actor: "主策划", createdAt: "2026-12-05T08:00:00Z", evidenceId: null,
    feedbackId: null, itemId: null, gate: null };
  const brief: api.Evidence = { id: "brief-old", stage: "concept", iteration: 1, kind: "brief", title: "首轮立项纪要",
    details: "首轮只实现港口地图", source: "立项会", referenceId: null, occurredAt: event.createdAt,
    recordedAt: event.createdAt, recordedBy: event.actor, version: null, channel: null, rollbackPlan: null,
    artifactRef: null, artifactSha256: null };
  vi.mocked(api.getLifecycle).mockResolvedValue({ ...state, revision: 204, activity: [event],
    gate: { ...state.gate, ready: true, requirements: [{ ...state.gate.requirements[0], met: true, evidenceIds: [brief.id] }] } });
  vi.mocked(api.getOlderActivity).mockResolvedValueOnce({ activity: [], evidence: [], nextBeforeRevision: 5 })
    .mockResolvedValueOnce({ activity: [], evidence: [brief], nextBeforeRevision: null });
  render(<GameLifecyclePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "查看立项材料依据" }));
  const detail = within(await screen.findByRole("dialog", { name: brief.title }));
  expect(detail.getByText(brief.details)).toBeTruthy();
  expect(vi.mocked(api.getOlderActivity).mock.calls).toEqual([["forest", 105], ["forest", 5]]);
});

it("只有候选已批准才提供渠道回执类型，并要求渠道包的摘要", async () => {
  const release: Lifecycle = { ...state, stage: "release", stages: [...state.stages, { id: "release", label: "正式发行" }],
    gate: { nextStage: "release", ready: false, reviewLabel: "批准发布候选", requirements: [
      { kind: "release_plan", label: "发布计划", reason: "登记产物", met: false, evidenceIds: [] },
    ] } };
  vi.mocked(api.getLifecycle).mockResolvedValue(release);
  render(<GameLifecyclePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "登记发布计划" }));
  const plan = within(screen.getByRole("dialog"));
  expect((plan.getByLabelText("候选包 SHA-256") as HTMLInputElement).required).toBe(true);
  expect(plan.getByLabelText("产物引用")).toBeTruthy();
  fireEvent.click(plan.getByRole("combobox", { name: "证据类型" }));
  expect(screen.queryByRole("option", { name: "发布回执" })).toBeNull();
  fireEvent.keyDown(plan.getByRole("combobox", { name: "证据类型" }), { key: "Escape" });
  fireEvent.click(plan.getByRole("button", { name: "关闭" }));
  vi.mocked(api.getLifecycle).mockResolvedValue({ ...release, revision: 3,
    gate: { ...release.gate, nextStage: "live_ops", requirements: [
      { kind: "release_receipt", label: "外部发布回执", met: false, reason: "等待渠道", evidenceIds: [] },
    ] } });
  fireEvent.click(screen.getByRole("button", { name: "刷新进度" }));
  fireEvent.click(await screen.findByRole("button", { name: "登记外部发布回执" }));
  expect((screen.getByLabelText("渠道包 SHA-256") as HTMLInputElement).required).toBe(true);
});

it("展示研发路线、门禁就绪度与关联导航，路线可选择并回到当前", async () => {
  render(<GameLifecyclePanel {...props} />);
  await screen.findByRole("heading", { name: "创意与立项" });
  expect(screen.getByText("当前研发阶段")).toBeTruthy();
  expect(screen.getByText("第 1 轮研发")).toBeTruthy();
  const reviewLegend = document.querySelector(".lc-review-legend")!;
  expect(reviewLegend.textContent).toContain("已满足");
  expect(reviewLegend.textContent).toContain("待补齐");

  const track = screen.getByRole("list", { name: "研发阶段顺序" });
  const steps = within(track).getAllByRole("button");
  expect(steps).toHaveLength(2);
  fireEvent.click(within(track).getByRole("button", { name: "预制作与 GDD，下一阶段" }));
  const stageNote = document.querySelector(".lc-stage-note")!;
  expect(stageNote.textContent).toContain("尚未进入");
  expect(stageNote.textContent).toContain("阶段证据 0 项 · 活动记录 0 条");
  fireEvent.click(screen.getByRole("button", { name: "回到当前" }));

  expect(document.querySelector(".gate-fraction")!.textContent).toContain("0 / 1");

  fireEvent.click(screen.getByRole("button", { name: /制作事项/ }));
  expect(props.switchModule).toHaveBeenCalledWith("items");
  fireEvent.click(screen.getByRole("button", { name: /游戏资源/ }));
  expect(props.switchModule).toHaveBeenCalledWith("assets");
  fireEvent.click(screen.getByRole("button", { name: /构建与测试/ }));
  expect(props.switchModule).toHaveBeenCalledWith("builds");
});

it("证据弹窗复用通用外壳，头部展示阶段副标题", async () => {
  render(<GameLifecyclePanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "登记立项材料" }));
  const dialog = within(screen.getByRole("dialog", { name: "登记阶段证据" }));
  expect(dialog.getByText("为「创意与立项」补充可追溯的交付依据。")).toBeTruthy();
  expect(dialog.getByRole("button", { name: "取消" })).toBeTruthy();
});

it("点击证据行与决策行分别打开详情弹窗并可关闭", async () => {
  const evidence: api.Evidence = { id: "ev-1", stage: "concept", iteration: 1, kind: "brief", title: "首轮立项纪要",
    details: "明确核心体验边界", source: "立项会", referenceId: null, occurredAt: "2026-12-05T08:00:00Z",
    recordedAt: "2026-12-05T08:00:00Z", recordedBy: "主策划", version: null, channel: null, rollbackPlan: null,
    artifactRef: null, artifactSha256: null };
  const activity: api.Activity = { revision: 105, type: "stage_approved", fromStage: "concept", toStage: "pre_production",
    iteration: 1, reason: "方向验证通过", actor: "主策划", createdAt: "2026-12-06T08:00:00Z", evidenceId: null,
    feedbackId: null, itemId: null, gate: null };
  vi.mocked(api.getLifecycle).mockResolvedValue({ ...state, evidence: [evidence], activity: [activity] });
  render(<GameLifecyclePanel {...props} />);

  fireEvent.click(await screen.findByRole("button", { name: /首轮立项纪要/ }));
  const evDialogEl = screen.getByRole("dialog", { name: "首轮立项纪要" });
  expect(within(evDialogEl).getByText("明确核心体验边界")).toBeTruthy();
  fireEvent.click(evDialogEl.querySelector(".ui-dialog-foot button") as HTMLButtonElement);
  expect(screen.queryByRole("dialog")).toBeNull();

  fireEvent.click(await screen.findByRole("tab", { name: "决策历史" }));
  fireEvent.click(await screen.findByRole("button", { name: /阶段通过/ }));
  const actDialogEl = screen.getByRole("dialog", { name: "阶段通过" });
  expect(within(actDialogEl).getByText("方向验证通过")).toBeTruthy();
  fireEvent.click(actDialogEl.querySelector(".ui-dialog-foot button") as HTMLButtonElement);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("档案页可加载更早记录并合并到当前列表", async () => {
  const activity: api.Activity = { revision: 120, type: "iteration_started", fromStage: "concept", toStage: "concept",
    iteration: 1, reason: "启动首轮", actor: "主策划", createdAt: "2026-12-01T08:00:00Z", evidenceId: null,
    feedbackId: null, itemId: null, gate: null };
  vi.mocked(api.getLifecycle).mockResolvedValue({ ...state, activity: [activity] });
  vi.mocked(api.getOlderActivity).mockResolvedValueOnce({
    activity: [{ ...activity, revision: 80, reason: "更早一条" }], evidence: [], nextBeforeRevision: null,
  });
  render(<GameLifecyclePanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "决策历史" }));
  fireEvent.click(screen.getByRole("button", { name: "加载更早记录" }));
  await waitFor(() => expect(api.getOlderActivity).toHaveBeenCalledWith("forest", 120));
  expect(screen.getAllByRole("button", { name: /开始新迭代/ })).toHaveLength(2);
});

it("切换项目后忽略旧项目迟到的读取", async () => {
  let resolveOld!: (value: Lifecycle) => void;
  vi.mocked(api.getLifecycle).mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ ...state, projectId: "lake", stage: "pre_production" });
  const view = render(<GameLifecyclePanel {...props} />);
  view.rerender(<GameLifecyclePanel {...props} projectId="lake" />);
  await screen.findByRole("heading", { name: "预制作与 GDD" });
  resolveOld(state);
  await waitFor(() => expect(screen.queryByRole("heading", { name: "创意与立项" })).toBeNull());
});
