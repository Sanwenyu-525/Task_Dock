// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(), novelCharacterSave: vi.fn(), novelCharacterDelete: vi.fn(),
  novelCharacterRelationList: vi.fn(), novelCharacterRelationSave: vi.fn(), novelCharacterRelationDelete: vi.fn(),
  novelWorldviewList: vi.fn(), novelWorldviewSave: vi.fn(), novelWorldviewDelete: vi.fn(),
  novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefDelete: vi.fn(), novelEntityRefUpdate: vi.fn(),
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("./entityIpc", async (original) => ({ ...await original<typeof import("./entityIpc")>(), novelEntityDeleteImpact: vi.fn() }));
import { novelEntityDeleteImpact } from "./entityIpc";
import { entityDeletePreview } from "./entityDeleteFixtures";
import { charA } from "./characterRelationFixtures";
import { worldview } from "./chapterContextFixtures";
import { CharactersPanel } from "./CharactersPanel";
import { WorldviewPanel } from "./WorldviewPanel";

const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(), archived: false, onNotice: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: [charA], total: 1 });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [{ ...worldview("w1", "location", "桥头"), revision: 1 }], filteredTotal: 1, offset: 0, truncated: false });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] }); api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelCharacterDelete.mockResolvedValue({ ok: true }); api.novelWorldviewDelete.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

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
