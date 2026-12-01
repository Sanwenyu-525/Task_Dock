// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { arc, node, relation, stage } from "./arcCliFixtures";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";

const api = vi.hoisted(() => ({ novelCharacterArcSnapshot: vi.fn(), novelChapterList: vi.fn(),
  novelCharacterArcSave: vi.fn(), novelCharacterArcNodeSave: vi.fn(), novelRelationStageSave: vi.fn(),
  novelCharacterArcDelete: vi.fn(), novelCharacterArcNodeDelete: vi.fn(), novelRelationStageDelete: vi.fn(),
  novelCharacterList: vi.fn(), novelCharacterRelationList: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { CharacterArcPanel } from "./CharacterArcPanel";
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
let operation = 0;
function publish(kind: string) {
  act(() => useAgentOperationsStore.setState({ recent: [{ id: `arc-op-${++operation}`, projectId: "p1",
    resourceKind: kind, status: "committed" } as AgentOperation] }));
}
beforeEach(() => {
  vi.resetAllMocks(); operation = 0; useAgentOperationsStore.setState({ recent: [] });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [stage] });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
});
afterEach(cleanup);

it("干净弧光外部刷新，进入编辑后绑定原版本，冲突保留草稿", async () => {
  render(<CharacterArcPanel {...props} />);
  await screen.findByRole("button", { name: "编辑设定" });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [{ ...arc, revision: 2, title: "CLI 新弧光" }], nodes: [node], relationStages: [stage] });
  publish("novel.character_arc");
  await waitFor(() => expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "编辑设定" }));
  const title = await screen.findByDisplayValue("CLI 新弧光");
  fireEvent.change(title, { target: { value: "我的弧光草稿" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [{ ...arc, revision: 3 }], nodes: [node], relationStages: [stage] });
  publish("novel.character_arc_node");
  api.novelCharacterArcSave.mockRejectedValue(new Error("弧光版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "保存弧光" }));
  await waitFor(() => expect(api.novelCharacterArcSave).toHaveBeenCalledWith("p1", expect.objectContaining({ title: "我的弧光草稿" }), arc.id, 2));
  await screen.findByText("弧光版本冲突");
  expect(screen.getByDisplayValue("我的弧光草稿")).toBeTruthy();
  expect(api.novelCharacterArcSave).toHaveBeenCalledTimes(1);
});

it("节点草稿绑定打开时的版本，外部更新与失败回读不能关闭或覆盖草稿", async () => {
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: `编辑弧光节点 ${node.title}` }));
  fireEvent.change(await screen.findByDisplayValue(node.title), { target: { value: "我的节点草稿" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [{ ...node, revision: 2 }], relationStages: [stage] });
  publish("novel.character_arc_node");
  api.novelCharacterArcNodeSave.mockRejectedValue(new Error("节点版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "保存节点" }));
  await waitFor(() => expect(api.novelCharacterArcNodeSave).toHaveBeenCalledWith("p1", arc.id, expect.objectContaining({ title: "我的节点草稿" }), node.id, 1));
  await screen.findByText("节点版本冲突");
  expect(screen.getByDisplayValue("我的节点草稿")).toBeTruthy();
  expect(api.novelCharacterArcNodeSave).toHaveBeenCalledTimes(1);
});

it("关系阶段外部刷新保留未提交表单，不把新版本绑定到旧稿", async () => {
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.change(await screen.findByDisplayValue(stage.label), { target: { value: "阶段草稿" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [{ ...stage, revision: 2, label: "CLI 阶段" }] });
  publish("novel.relation_stage");
  await waitFor(() => expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue("阶段草稿")).toBeTruthy();
  expect(dirtyModuleGuard()?.id).toBe("novel-relation-stages:p1");
  api.novelRelationStageSave.mockRejectedValue(new Error("阶段版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "保存阶段" }));
  await waitFor(() => expect(api.novelRelationStageSave).toHaveBeenCalledWith("p1", relation.id, expect.objectContaining({ label: "阶段草稿" }), stage.id, 1));
  await screen.findByText("阶段版本冲突");
  expect(screen.getByDisplayValue("阶段草稿")).toBeTruthy();
  expect(api.novelRelationStageSave).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  fireEvent.change(await screen.findByDisplayValue("CLI 阶段"), { target: { value: "重新编辑" } });
  const saved = { ...stage, revision: 3, label: "重新编辑" };
  api.novelRelationStageSave.mockResolvedValue(saved);
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [saved] });
  fireEvent.click(screen.getByRole("button", { name: "保存阶段" }));
  await waitFor(() => expect(api.novelRelationStageSave).toHaveBeenLastCalledWith("p1", relation.id, expect.objectContaining({ label: "重新编辑" }), stage.id, 2));
  await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("ok", "已保存关系阶段"));
});

it("未读取版本时阻止更新，保留输入并提示重新选择", async () => {
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [{ ...arc, revision: undefined }], nodes: [], relationStages: [] });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "编辑设定" }));
  fireEvent.change(await screen.findByDisplayValue(arc.title), { target: { value: "保留无版本草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "保存弧光" }));
  await screen.findByText(/尚未读取对象版本/);
  expect(api.novelCharacterArcSave).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue("保留无版本草稿")).toBeTruthy();
});

it("阶段后台刷新失败与重试不能卸载表单或丢失草稿", async () => {
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.change(await screen.findByDisplayValue(stage.label), { target: { value: "离线期间草稿" } });
  api.novelCharacterArcSnapshot.mockRejectedValueOnce(new Error("暂时离线"));
  publish("novel.relation_stage");
  await screen.findByText("暂时离线");
  expect(screen.getByDisplayValue("离线期间草稿")).toBeTruthy();
  expect(dirtyModuleGuard()?.id).toBe("novel-relation-stages:p1");
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByText("暂时离线")).toBeNull());
  expect(screen.getByDisplayValue("离线期间草稿")).toBeTruthy();
});

it.each(["arc", "node"] as const)("外部删除后 %s 保存冲突仍保留可复制的编辑草稿", async (kind) => {
  render(<CharacterArcPanel {...props} />);
  if (kind === "arc") {
    fireEvent.click(await screen.findByRole("button", { name: "编辑设定" }));
    fireEvent.change(await screen.findByDisplayValue(arc.title), { target: { value: "待恢复草稿" } });
    api.novelCharacterArcSave.mockRejectedValue(new Error("外部已删除"));
  } else {
    fireEvent.click(await screen.findByRole("button", { name: `编辑弧光节点 ${node.title}` }));
    fireEvent.change(await screen.findByDisplayValue(node.title), { target: { value: "待恢复草稿" } });
    api.novelCharacterArcNodeSave.mockRejectedValue(new Error("外部已删除"));
  }
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [], nodes: [], relationStages: [stage] });
  fireEvent.click(screen.getByRole("button", { name: kind === "arc" ? "保存弧光" : "保存节点" }));
  await screen.findByText("外部已删除");
  await waitFor(() => expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue("待恢复草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: kind === "arc" ? "保存弧光" : "保存节点" }));
  await screen.findByText(/草稿仍保留/);
  expect(kind === "arc" ? api.novelCharacterArcSave : api.novelCharacterArcNodeSave).toHaveBeenCalledTimes(1);
});

it("外部删除脏阶段后仍可复制草稿，放弃修改才清除", async () => {
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.change(await screen.findByDisplayValue(stage.label), { target: { value: "已删除阶段草稿" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [] });
  publish("novel.relation_stage");
  await waitFor(() => expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue("已删除阶段草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存阶段" }));
  await screen.findByText(/该阶段已删除/);
  expect(api.novelRelationStageSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(screen.queryByDisplayValue("已删除阶段草稿")).toBeNull();
});

it("所属关系被外部删除时仍保留阶段草稿且禁止提交", async () => {
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.change(await screen.findByDisplayValue(stage.label), { target: { value: "父关系删除后保留" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  publish("novel.character_relation");
  await waitFor(() => expect(api.novelCharacterRelationList).toHaveBeenCalledTimes(2));
  expect(screen.getByDisplayValue("父关系删除后保留")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存阶段" }));
  await screen.findByText(/所属关系已删除或不可用/);
  expect(api.novelRelationStageSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  expect(screen.queryByDisplayValue("父关系删除后保留")).toBeNull();
});

it.each([
  ["arc", "novelCharacterArcDelete", "删除弧光", arc.id],
  ["node", "novelCharacterArcNodeDelete", "删除节点", node.id],
  ["stage", "novelRelationStageDelete", "删除阶段", stage.id],
] as const)("%s 删除携带确认对象的版本，失败后不自动重试", async (kind, apiName, label, id) => {
  render(<CharacterArcPanel {...props} />);
  if (kind === "stage") {
    fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除阶段" }));
  } else {
    fireEvent.click(await screen.findByRole("button", { name: kind === "arc" ? `删除弧光 ${arc.title}` : `删除弧光节点 ${node.title}` }));
  }
  const dialog = await screen.findByRole("dialog");
  api[apiName].mockRejectedValue(new Error("删除版本冲突"));
  fireEvent.click(within(dialog).getByRole("button", { name: label }));
  await waitFor(() => expect(api[apiName]).toHaveBeenCalledWith("p1", id, 1));
  await screen.findByText("删除版本冲突");
  expect(api[apiName]).toHaveBeenCalledTimes(1);
});
