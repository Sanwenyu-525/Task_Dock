// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelCharacterSave: vi.fn(), novelCharacterDelete: vi.fn(),
  novelCharacterRelationList: vi.fn(), novelCharacterRelationSave: vi.fn(), novelCharacterRelationDelete: vi.fn(), novelCharacterRelationDeletePreview: vi.fn(),
  novelWorldviewList: vi.fn(), novelWorldviewSave: vi.fn(), novelWorldviewDelete: vi.fn(),
  novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefDelete: vi.fn(), novelEntityRefUpdate: vi.fn(),
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("./entityIpc", async (original) => ({ ...await original<typeof import("./entityIpc")>(), novelEntityDeleteImpact: vi.fn() }));
import { novelEntityDeleteImpact } from "./entityIpc";
import type { AgentOperation } from "../../../lib/bridge";
import { __resetWindowHostForTests, setWindowHostRole } from "../../../lib/windowHost";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { entityDeletePreview } from "./entityDeleteFixtures";
import { charA, charB, relation } from "./characterRelationFixtures";
import { worldview } from "./chapterContextFixtures";
import { CharactersPanel } from "./CharactersPanel";
import { WorldviewPanel } from "./WorldviewPanel";

const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(), archived: false, onNotice: vi.fn() };
beforeEach(() => {
  // 外部改动刷新由 useFullViewVisible() 门控，只有工作台宿主才订阅；
  // 本组用例验证 CLI 写入后的补读，必须按真实工作台窗口运行。
  setWindowHostRole("workbench");
  vi.resetAllMocks();
  useAgentOperationsStore.setState({ recent: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [charA], total: 1 });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [{ ...worldview("w1", "location", "桥头"), revision: 1 }], filteredTotal: 1, offset: 0, truncated: false });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] }); api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelCharacterDelete.mockResolvedValue({ ok: true }); api.novelWorldviewDelete.mockResolvedValue({ ok: true });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });

it("外部关系更新保留新增描述，解除前确认阶段影响与版本", async () => {
  api.novelCharacterList.mockResolvedValue({ characters: [charA, charB] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelCharacterRelationDelete.mockResolvedValue({ ok: true });
  render(<CharactersPanel {...props} />);
  fireEvent.click(await screen.findByText("林雷"));
  await screen.findByText("好友 · 挚友");
  fireEvent.change(screen.getByRole("textbox", { name: "关系描述" }), { target: { value: "未提交关系描述" } });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [{ ...relation, revision: 2, description: "外部关系" }] });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "external-relation", projectId: "p1",
    resourceKind: "novel.character_relation", status: "committed" } as AgentOperation] }));
  await screen.findByText("好友 · 外部关系");
  expect(screen.getByDisplayValue("未提交关系描述")).toBeTruthy();
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelCharacterRelationDeletePreview.mockResolvedValue({ projectId: "p1",
    target: { ...relation, revision: 2 }, impact: { relationStages: 2 }, previewHash: "relation-proof" });
  fireEvent.click(screen.getByRole("button", { name: "解除关系" }));
  const confirmation = await screen.findByRole("dialog", { name: "解除人物关系？" });
  expect(within(confirmation).getByText(/2 个关系阶段/)).toBeTruthy();
  expect(api.novelCharacterRelationDelete).not.toHaveBeenCalled();
  fireEvent.click(within(confirmation).getByRole("button", { name: "确认解除" }));
  await waitFor(() => expect(api.novelCharacterRelationDelete).toHaveBeenCalledWith("p1", "r1", 2, "relation-proof"));
  await screen.findByText("还没有关系记录");
  expect(screen.getByText("可把当前人物与其他人物关联，关系会双向可查。")).toBeTruthy();
  expect(screen.getByDisplayValue("未提交关系描述")).toBeTruthy();
});

it("人物界面展示完整预览计数，确认后向原生接口传递该预览版本和指纹", async () => {
  const preview = entityDeletePreview("p1", "ca", "林雷", "character", 5);
  preview.impact.arcsDeleted = 2; preview.impact.scenePovDetached = 3;
  vi.mocked(novelEntityDeleteImpact).mockResolvedValue(preview);
  render(<CharactersPanel {...props} />); fireEvent.click(await screen.findByText("林雷"));
  fireEvent.click(screen.getByRole("button", { name: "删除人物" }));
  const dialog = await screen.findByRole("dialog", { name: "删除人物？" });
  expect(dialog.textContent).toContain("人物弧光 2 项"); expect(dialog.textContent).toContain("场景视角绑定 3 项");
  expect(api.novelCharacterDelete).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "删除人物" }));
  await waitFor(() => expect(api.novelCharacterDelete).toHaveBeenCalledWith("ca", { expectedRevision: 5, previewHash: "preview-original" }));
});

it("设定删除冲突后旧确认失效，必须重新预览；保留编辑内容并展示定位解除影响", async () => {
  const first = entityDeletePreview("p1", "w1", "桥头", "worldview", 5);
  first.impact.sceneLocationsDetached = 2; first.impact.eventLocationsDetached = 1;
  vi.mocked(novelEntityDeleteImpact).mockResolvedValueOnce(first);
  api.novelWorldviewDelete.mockRejectedValueOnce(new Error("删除影响已变化"));
  render(<WorldviewPanel {...props} />); fireEvent.click(await screen.findByText("桥头"));
  fireEvent.click(await screen.findByRole("button", { name: /编辑/ }));
  fireEvent.click(screen.getByRole("button", { name: "删除设定" }));
  let dialog = await screen.findByRole("dialog", { name: "删除设定？" });
  expect(dialog.textContent).toContain("场景地点绑定 2 项"); expect(dialog.textContent).toContain("事件地点绑定 1 项");
  fireEvent.click(within(dialog).getByRole("button", { name: "删除设定" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect((screen.getByLabelText("名称") as HTMLInputElement).value).toBe("桥头"); expect(api.novelWorldviewDelete).toHaveBeenCalledTimes(1);
  const second = entityDeletePreview("p1", "w1", "桥头", "worldview", 6); second.previewHash = "new-preview";
  vi.mocked(novelEntityDeleteImpact).mockResolvedValueOnce(second);
  fireEvent.click(screen.getByRole("button", { name: "删除设定" }));
  dialog = await screen.findByRole("dialog", { name: "删除设定？" });
  fireEvent.click(within(dialog).getByRole("button", { name: "删除设定" }));
  await waitFor(() => expect(api.novelWorldviewDelete).toHaveBeenLastCalledWith("w1", { expectedRevision: 6, previewHash: "new-preview" }));
});
