/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelScenePlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelVolumeList: vi.fn(), novelSceneSave: vi.fn(), novelSceneReorder: vi.fn(), novelSceneDelete: vi.fn(), novelSceneDeleteImpact: vi.fn() }));
const operation = vi.hoisted(() => ({ refresh: () => {}, kinds: [] as readonly string[] }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: (_id: string, kinds: readonly string[], refresh: () => void) => { operation.refresh = refresh; operation.kinds = kinds; } }));
import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { emptySceneDraft, type NovelScenePlanningSnapshot } from "./timelineScene";
const row = { ...emptySceneDraft("ch"), id: "s", projectId: "p1", title: "原场景", createdAt: "t", updatedAt: "t" };
let current: NovelScenePlanningSnapshot;
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, archived: false, onNotice: vi.fn(), switchModule: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks(); current = { sceneRevision: 1, scenes: [row], links: [] };
  api.novelScenePlanningSnapshot.mockImplementation(async () => current);
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch", projectId: "p1", title: "章", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "t", updatedAt: "t" }] });
  api.novelCharacterList.mockResolvedValue({ characters: [] }); api.novelWorldviewList.mockResolvedValue({ entries: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] }); api.novelTimelineSnapshot.mockResolvedValue({ events: [] }); api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelSceneSave.mockImplementation(async (_p, draft, id, revision, links) => {
    const saved = { ...row, ...draft, id: id ?? "new", revision: revision + 1, links };
    current = { sceneRevision: saved.revision, scenes: [saved], links }; return saved;
  });
});
afterEach(cleanup);
it("核心快照关联集合损坏时显示读取失败，不冒充空场景", async () => {
  current = { sceneRevision: 1, scenes: [row], links: {} } as unknown as NovelScenePlanningSnapshot;
  render(<ScenePlanningPanel {...props} />);
  expect(await screen.findByText("场景规划读取失败")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "原场景" })).toBeNull();
});
it("Operation刷新保留文字草稿，场景和章节都消失后仍可复制，放弃才采用当前数据", async () => {
  render(<ScenePlanningPanel {...props} />); await screen.findByRole("heading", { name: "原场景" });
  expect(operation.kinds).toContain("novel.scene"); expect(operation.kinds).toContain("novel.timeline");
  fireEvent.change(screen.getByLabelText("场景标题"), { target: { value: "保留我的草稿" } });
  current = { sceneRevision: 2, scenes: [], links: [] }; api.novelChapterList.mockResolvedValue({ chapters: [] });
  await act(async () => operation.refresh());
  await waitFor(() => expect((screen.getByRole("button", { name: "保存场景" }) as HTMLButtonElement).disabled).toBe(true));
  expect((screen.getByLabelText("场景标题") as HTMLInputElement).value).toBe("保留我的草稿");
  fireEvent.click(screen.getByRole("button", { name: "保存场景" })); expect(api.novelSceneSave).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿并读取当前场景" })); expect(await screen.findByText("还没有章节可规划")).toBeTruthy();
});
it("界面保存显式带起始版本和完整关联；成功后读取新快照才允许下一次写入", async () => {
  render(<ScenePlanningPanel {...props} />); await screen.findByRole("heading", { name: "原场景" });
  fireEvent.change(screen.getByLabelText("场景标题"), { target: { value: "保存后的场景" } });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" }));
  await waitFor(() => expect(api.novelSceneSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ title: "保存后的场景" }), "s", 1, []));
  await screen.findByRole("heading", { name: "保存后的场景" });
  await waitFor(() => expect((screen.getByRole("button", { name: "保存场景" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "保存场景" })); await waitFor(() => expect(api.novelSceneSave).toHaveBeenLastCalledWith("p1", expect.anything(), "s", 2, []));
});
it("旧后端忽略预览参数而返回普通快照时，只读失败，不能删除", async () => {
  api.novelSceneDeleteImpact.mockResolvedValue(current); render(<ScenePlanningPanel {...props} />); await screen.findByRole("heading", { name: "原场景" });
  fireEvent.click(screen.getByRole("button", { name: /删除场景 原场景/ }));
  expect(await screen.findByText("未取得完整删除预览，请重新读取场景")).toBeTruthy(); expect(screen.queryByRole("dialog")).toBeNull(); expect(api.novelSceneDelete).not.toHaveBeenCalled();
});
it("保存冲突后可以显式重读，草稿保持原基线，放弃才采用外部版本", async () => {
  api.novelSceneSave.mockRejectedValueOnce(new Error("场景版本冲突"));
  render(<ScenePlanningPanel {...props} />); await screen.findByRole("heading", { name: "原场景" });
  fireEvent.change(screen.getByLabelText("场景标题"), { target: { value: "我的草稿" } });
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "前置条件" });
  fireEvent.change(field, { target: { value: "我记录的入城条件" } });
  fireEvent.click(screen.getByRole("button", { name: "保存场景" })); await screen.findByText("场景版本冲突");
  current = { sceneRevision: 2, scenes: [{ ...row, title: "外部版本", preconditions: "外部记录的条件" }], links: [] };
  fireEvent.click(screen.getByRole("button", { name: "重新读取场景" }));
  await screen.findByRole("button", { name: "放弃草稿并读取当前场景" });
  expect((screen.getByLabelText("场景标题") as HTMLInputElement).value).toBe("我的草稿");
  expect(field.value).toBe("我记录的入城条件");
  fireEvent.click(screen.getByRole("button", { name: "放弃草稿并读取当前场景" }));
  await waitFor(() => expect((screen.getByLabelText("场景标题") as HTMLInputElement).value).toBe("外部版本"));
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "前置条件" }).value).toBe("外部记录的条件");
});
