// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeModuleProps } from "../../types";
import GameLifecyclePanel from "./GameLifecyclePanel";
import * as api from "./api";
import type { Lifecycle } from "./api";

vi.mock("./api", async (load) => ({ ...(await load<typeof import("./api")>()), getLifecycle: vi.fn(), applyLifecycle: vi.fn(), getOlderActivity: vi.fn() }));
vi.mock("../GameContentDialog", () => ({ default: ({ initialObjectId, initialView, onClose }: {
  initialObjectId?: string; initialView?: string; onClose: () => void;
}) => <button onClick={onClose}>关闭 {initialObjectId} {initialView}</button> }));

const props: CreativeModuleProps = { projectId: "forest", kind: "game", projectName: "林间", archived: false,
  rootExists: true, rootPath: null, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
const state: Lifecycle = { projectId: "forest", stage: "concept", iteration: 1, revision: 0, readOnly: false,
  stages: [{ id: "concept", label: "创意与立项" }, { id: "pre_production", label: "预制作与 GDD" }],
  gate: { nextStage: "pre_production", ready: false, reviewLabel: "批准阶段",
    requirements: [{ kind: "brief", label: "立项材料", met: false, reason: "登记核心体验", evidenceIds: [] }] }, evidence: [], activity: [] };
beforeEach(() => { vi.resetAllMocks(); vi.mocked(api.getLifecycle).mockResolvedValue(state); });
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
