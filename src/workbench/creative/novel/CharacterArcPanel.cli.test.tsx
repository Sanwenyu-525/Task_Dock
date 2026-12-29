// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { arc, node, relation, stage } from "./arcCliFixtures";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";

const api = vi.hoisted(() => ({ novelArcDeletePreview: vi.fn(), novelCharacterArcSnapshot: vi.fn(), novelChapterList: vi.fn(),
  novelCharacterArcSave: vi.fn(), novelCharacterArcNodeSave: vi.fn(), novelRelationStageSave: vi.fn(),
  novelCharacterArcDelete: vi.fn(), novelCharacterArcNodeDelete: vi.fn(), novelRelationStageDelete: vi.fn(),
  novelCharacterList: vi.fn(), novelCharacterRelationList: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn() }));
vi.mock("./ipc", () => api);
import { getWindowHostRole, setWindowHostRole } from "../../../lib/windowHost";
import { CharacterArcPanel } from "./CharacterArcPanel";
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
let operation = 0;
function publish(kind: string) {
  act(() => useAgentOperationsStore.setState({ recent: [{ id: `arc-op-${++operation}`, projectId: "p1",
    resourceKind: kind, status: "committed" } as AgentOperation] }));
}
beforeEach(() => {
  const previousHost = getWindowHostRole();
  setWindowHostRole("workbench");
  vi.resetAllMocks(); operation = 0; useAgentOperationsStore.setState({ recent: [] });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [stage] });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelChapterList.mockResolvedValue({ chapters: [], volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
  return () => setWindowHostRole(previousHost);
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

it("删除弧光展示节点数并绑定预览版本，取消不发起删除", async () => {
  api.novelArcDeletePreview.mockResolvedValue({
    projectId: "p1", target: { ...arc, revision: 8 }, impact: { arcNodes: 2 }, previewHash: "arc-proof",
  });
  render(<CharacterArcPanel {...props} />);
  const remove = await screen.findByRole("button", { name: `删除弧光 ${arc.title}` });
  fireEvent.click(remove);
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText(/2 个弧光节点/)).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(api.novelCharacterArcDelete).not.toHaveBeenCalled();

  fireEvent.click(remove);
  const confirmed = await screen.findByRole("dialog");
  fireEvent.click(within(confirmed).getByRole("button", { name: "删除弧光" }));
  await waitFor(() => expect(api.novelCharacterArcDelete).toHaveBeenCalledWith("p1", arc.id, 8, "arc-proof"));
});

it("读不到弧光影响时拒绝打开删除确认", async () => {
  api.novelArcDeletePreview.mockRejectedValue(new Error("影响读取失败"));
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: `删除弧光 ${arc.title}` }));
  await screen.findByText(/无法读取删除影响：影响读取失败/);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.novelCharacterArcDelete).not.toHaveBeenCalled();
});

it("最后一条弧光删除后保留所选人物，即使其他人物仍有弧光", async () => {
  const otherArc = { ...arc, id: "other-arc", characterId: "other-character", characterName: "其他人物", title: "另一人的弧光" };
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc, otherArc], nodes: [], relationStages: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [{ id: arc.characterId, name: arc.characterName }], total: 1 });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: `选择人物「${arc.characterName}」` }));
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [otherArc], nodes: [], relationStages: [] });
  publish("novel.character_arc");
  await screen.findByText("该人物还没有弧光");
  expect(screen.queryByRole("button", { name: `弧光 ${otherArc.title}` })).toBeNull();
});

it.each([
  ["arc", "novelCharacterArcDelete", "删除弧光", arc],
  ["arc-node", "novelCharacterArcNodeDelete", "删除节点", node],
  ["relation-stage", "novelRelationStageDelete", "删除阶段", stage],
] as const)("%s 删除携带预览版本和指纹，失败后等候重新确认", async (kind, apiName, label, target) => {
  api.novelArcDeletePreview.mockResolvedValue({
    projectId: "p1", target, impact: { arcNodes: 0 }, previewHash: "preview-before-cli-update",
  });
  render(<CharacterArcPanel {...props} />);
  if (kind === "relation-stage") {
    fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
    fireEvent.click(await screen.findByRole("button", { name: "删除阶段" }));
  } else {
    fireEvent.click(await screen.findByRole("button", { name: kind === "arc" ? `删除弧光 ${arc.title}` : `删除弧光节点 ${node.title}` }));
  }
  const dialog = await screen.findByRole("dialog");
  expect(api.novelArcDeletePreview).toHaveBeenCalledWith("p1", kind, target.id);
  api[apiName].mockRejectedValue(new Error("删除版本冲突"));
  fireEvent.click(within(dialog).getByRole("button", { name: label }));
  await waitFor(() => expect(api[apiName]).toHaveBeenCalledWith("p1", target.id, 1, "preview-before-cli-update"));
  await screen.findByText("删除版本冲突");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api[apiName]).toHaveBeenCalledTimes(1);
});

it("后台刷新失败保留旧数据并给出 stale-error 提示，重试后恢复", async () => {
  render(<CharacterArcPanel {...props} />);
  await screen.findByRole("heading", { name: arc.title });

  api.novelCharacterArcSnapshot.mockRejectedValueOnce(new Error("暂时离线"));
  publish("novel.character_arc");
  await screen.findByText("人物弧光刷新失败");
  expect(screen.getByRole("heading", { name: arc.title })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.queryByText("人物弧光刷新失败")).toBeNull());
});

const activeChapter = { id: "current-chapter", projectId: "p1", volumeId: null, title: "当前章节", sortOrder: 0, wordCount: 2, createdAt: "", updatedAt: "" };

it("历史退役章与失效父章场景不自动清空，显式解除后才可保存节点", async () => {
  const oldNode = { ...node, chapterId: "retired", chapterTitle: "旧章节", sceneId: "old-scene", sceneTitle: "旧章场景" };
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [oldNode], relationStages: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [activeChapter], volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "old-scene", projectId: "p1", chapterId: "retired", title: "旧章场景" }], links: [] });
  api.novelCharacterArcNodeSave.mockResolvedValue({ ...node, title: "修改后的节点" });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: `编辑弧光节点 ${node.title}` }));
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "保存节点" });
  await screen.findByText("章节关联已失效，请重新选择或解除关联。");
  expect(save.disabled).toBe(true);
  const chapter = screen.getByRole("combobox", { name: "节点关联章节" });
  const scene = screen.getByRole("combobox", { name: "节点关联场景" });
  expect(chapter.textContent).toContain("旧章节");
  expect(scene.textContent).toContain("旧章场景");
  fireEvent.click(chapter);
  fireEvent.click(await screen.findByRole("option", { name: "不关联章节" }));
  await screen.findByText("场景所属章节已失效，请重新选择或解除关联。");
  expect(save.disabled).toBe(true);
  fireEvent.click(scene);
  fireEvent.click(await screen.findByRole("option", { name: "不关联场景" }));
  expect(save.disabled).toBe(false);
  fireEvent.change(screen.getByRole("textbox", { name: "节点标题" }), { target: { value: "修改后的节点" } });
  fireEvent.click(save);
  await waitFor(() => expect(api.novelCharacterArcNodeSave).toHaveBeenCalledWith("p1", arc.id,
    expect.objectContaining({ title: "修改后的节点", chapterId: null, sceneId: null }), node.id, 1));
});

it("两者均有效但场景不属于所选章节时阻止阶段保存，显式改章后才提交", async () => {
  const otherChapter = { ...activeChapter, id: "other-chapter", title: "场景所在章节" };
  const invalidStage = { ...stage, chapterId: activeChapter.id, chapterTitle: activeChapter.title, sceneId: "scene", sceneTitle: "真实场景" };
  api.novelChapterList.mockResolvedValue({ chapters: [activeChapter, otherChapter], volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "scene", projectId: "p1", chapterId: otherChapter.id, title: "真实场景" }], links: [] });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [invalidStage] });
  api.novelRelationStageSave.mockResolvedValue({ ...invalidStage, chapterId: otherChapter.id, chapterTitle: otherChapter.title });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  await screen.findByText("所选场景不属于指定章节，请调整章节或解除场景关联。");
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "保存阶段" });
  expect(save.disabled).toBe(true);
  expect(api.novelRelationStageSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("combobox", { name: "阶段关联章节" }));
  fireEvent.click(await screen.findByRole("option", { name: "场景所在章节" }));
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(api.novelRelationStageSave).toHaveBeenCalledWith("p1", relation.id,
    expect.objectContaining({ chapterId: otherChapter.id, sceneId: "scene" }), stage.id, stage.revision));
});

it("新增阶段期间父关系被CLI删除，即使存在另一关系也不重定向草稿或提交", async () => {
  const other = { ...relation, id: "another-relation", toName: "其他人物", toCharacterId: "another-person" };
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation, other] });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.click(await screen.findByRole("button", { name: "新增阶段" }));
  const title = await screen.findByRole("textbox", { name: "阶段名称" });
  fireEvent.change(title, { target: { value: "原关系专属草稿" } });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [other] });
  publish("novel.character_relation");
  await waitFor(() => expect(screen.getByRole("combobox", { name: "关系阶段所属关系" }).textContent).toContain("原关系不可用"));
  expect(screen.getByDisplayValue("原关系专属草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "创建阶段" }));
  await screen.findByText(/所属关系已删除或不可用/);
  expect(api.novelRelationStageSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消新增" }));
  expect(screen.queryByDisplayValue("原关系专属草稿")).toBeNull();
});

it("阶段草稿未保存时拒绝切换另一阶段或新增，放弃后可以切换", async () => {
  const another = { ...stage, id: "another-stage", label: "另一阶段", sortOrder: 1 };
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [node], relationStages: [stage, another] });
  render(<CharacterArcPanel {...props} />);
  fireEvent.click(await screen.findByRole("tab", { name: "关系阶段" }));
  fireEvent.change(await screen.findByDisplayValue(stage.label), { target: { value: "保留阶段草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "关系阶段 另一阶段" }));
  fireEvent.click(screen.getByRole("button", { name: "新增阶段" }));
  expect(screen.getByDisplayValue("保留阶段草稿")).toBeTruthy();
  expect(props.onNotice).toHaveBeenCalledWith("info", "请先保存或放弃当前关系阶段草稿，再切换。");
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  fireEvent.click(screen.getByRole("button", { name: "关系阶段 另一阶段" }));
  expect(screen.getByDisplayValue("另一阶段")).toBeTruthy();
});
