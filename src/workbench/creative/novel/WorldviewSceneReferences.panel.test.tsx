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
import type { CreativeNavigationTarget } from "../types";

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
    chapterTitle: "第三章", volumeTitle: null, chapterAvailable: true, primaryLocation: true, linked: false, role: "", note: "" }] });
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
  await waitFor(() => expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "scenePlanning", sceneId: "scene-exact-201",
    returnTo: { moduleId: "worldview", entryId: "place-42", sceneReturn: { projectId: "p1", sceneId: "scene-exact-201",
      kindFilter: "all", search: "", referenceOffset: 0 } } }));
  expect(api.read).toHaveBeenCalledTimes(2);
});

it("返回世界观原条目，恢复类型、关键词、已展开的关联页和具体来源场景", async () => {
  const navigateTo = vi.fn();
  const entry = { id: "place-42", projectId: "p1", kind: "location", name: "桥头", description: "决战地点",
    tags: [], sortOrder: 0, revision: 1, createdAt: "2026-12-09", updatedAt: "2026-12-09" };
  const scene = { sceneId: "target-scene", sceneTitle: "原关联场景", chapterId: "c1", chapterTitle: "第三章",
    volumeTitle: null, chapterAvailable: true, primaryLocation: true, linked: false, role: "", note: "" };
  api.read.mockImplementation(async (_project, _entry, offset: number) => offset === 0
    ? { total: 26, scenes: Array.from({ length: 25 }, (_, i) => ({ ...scene, sceneId: `other-${i}`, sceneTitle: `场景${i}` })) }
    : { total: 26, scenes: [scene] });
  const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, archived: false, rootPath: null,
    rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo, onNavigationConsumed: vi.fn() };
  const view = render(<WorldviewPanel {...props} />);
  await screen.findByText("桥头");
  fireEvent.click(screen.getByRole("button", { name: "地点" }));
  fireEvent.change(screen.getByRole("textbox", { name: "搜索设定" }), { target: { value: "桥" } });
  await waitFor(() => expect(api.novelWorldviewList).toHaveBeenCalledWith("p1", "location", "桥",
    expect.objectContaining({ offset: 0 })));
  fireEvent.click(await screen.findByText("桥头"));
  fireEvent.click(await screen.findByRole("button", { name: "展开关联场景" }));
  await screen.findByText("第 1 页，共 2 页");
  fireEvent.click(screen.getByRole("button", { name: "下一页场景" }));
  fireEvent.click(await screen.findByRole("button", { name: "打开场景：原关联场景" }));
  await waitFor(() => expect(navigateTo).toHaveBeenCalledTimes(1));
  const destination = navigateTo.mock.calls[0][0] as CreativeNavigationTarget;
  if (destination.moduleId !== "scenePlanning" || destination.returnTo?.moduleId !== "worldview") throw new Error("世界观来源未保留");
  expect(destination.returnTo.sceneReturn).toEqual({ projectId: "p1", sceneId: "target-scene", kindFilter: "location", search: "桥", referenceOffset: 25 });
  view.unmount();
  api.novelWorldviewGet.mockResolvedValue({ entry });
  render(<WorldviewPanel {...props} navigationRequest={{ id: "return-from-scene", createdAt: Date.now(), target: destination.returnTo }} />);
  await screen.findByText("刚才查看的场景");
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "搜索设定" }).value).toBe("桥");
  expect(screen.getByRole("button", { name: "地点" }).getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[data-worldview-entry-id="place-42"]')).toBeTruthy();
  expect(api.novelWorldviewGet).toHaveBeenCalledWith("place-42");
  expect(api.read).toHaveBeenLastCalledWith("p1", "place-42", 25);
  expect(screen.getByText("第 2 页，共 2 页")).toBeTruthy();
});
