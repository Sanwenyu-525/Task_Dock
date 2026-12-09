// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { __resetWindowHostForTests, setWindowHostRole } from "../../../lib/windowHost";

const api = vi.hoisted(() => ({
  novelWorldviewGet: vi.fn(), novelWorldviewList: vi.fn(), novelWorldviewSave: vi.fn(), novelWorldviewDelete: vi.fn(),
  novelCharacterList: vi.fn(), novelCharacterSave: vi.fn(), novelCharacterDelete: vi.fn(),
  novelEntityRefList: vi.fn(), novelEntityRefAdd: vi.fn(), novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), read: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("./worldviewSceneIpc", () => ({ novelWorldviewSceneReferences: api.read }));
import { WorldviewPanel } from "./WorldviewPanel";

beforeEach(() => {
  vi.clearAllMocks();
  setWindowHostRole("workbench");
  const entry = { id: "place-42", projectId: "p1", kind: "location", name: "桥头", description: "决战地点",
    tags: [], sortOrder: 0, revision: 1, createdAt: "2026-12-09", updatedAt: "2026-12-09" };
  api.novelWorldviewList.mockResolvedValue({ entries: [entry], total: 1, filteredTotal: 1, limit: 200, offset: 0, truncated: false });
  api.novelEntityRefList.mockResolvedValue({ refs: [], refsRevision: 1 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.read.mockResolvedValue({ total: 1, scenes: [{ sceneId: "scene-exact-201", sceneTitle: "桥头决战", chapterId: "c1",
    chapterTitle: "第三章", volumeTitle: null, primaryLocation: true, linked: false, role: "", note: "" }] });
});
afterEach(() => { cleanup(); __resetWindowHostForTests(); });

it("从世界观列表进入详情，展开反查并由壳层按 ID 打开场景", async () => {
  const navigateTo = vi.fn();
  render(<WorldviewPanel projectId="p1" projectName="小说" kind="novel" archived={false} rootPath={null}
    rootExists={false} devProjectId={null} onNotice={vi.fn()} switchModule={vi.fn()} navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByText("桥头"));
  await screen.findByRole("button", { name: "展开关联场景" });
  expect(api.read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "展开关联场景" }));
  await waitFor(() => expect(api.read).toHaveBeenCalledExactlyOnceWith("p1", "place-42", 0));
  fireEvent.click(await screen.findByRole("button", { name: "打开场景：桥头决战" }));
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "scenePlanning", sceneId: "scene-exact-201" });
});
