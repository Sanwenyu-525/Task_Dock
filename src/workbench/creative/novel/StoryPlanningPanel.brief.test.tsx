/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelStoryBriefSave: vi.fn() }));
const operation = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_id: string, _kinds: string[], refresh: () => void) => { operation.refresh = refresh; },
}));
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import type { NovelStoryBrief } from "./storyPlanning";

afterEach(cleanup);
it("草稿未保存时不切走页签，外部提交后仍保留草稿与起始版本", async () => {
  const brief: NovelStoryBrief = {
    projectId: "p1", title: "旧企划", genre: [], audience: "", premise: "", logline: "", theme: "",
    synopsis: "", tone: "", povStrategy: "", tense: "", plannedDeadline: null, constraints: [],
    status: "draft", createdAt: "t", updatedAt: "t",
  };
  const value = { brief, briefRevision: 1, nodes: [], plotlines: [], nodePlotlines: [] };
  api.novelStoryPlanningSnapshot.mockResolvedValue(value);
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  render(<StoryPlanningPanel projectId="p1" projectName="小说" kind="novel" rootPath={null} rootExists={false} devProjectId={null} switchModule={vi.fn()} archived={false} onNotice={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /编辑企划/ }));
  fireEvent.change(screen.getByLabelText(/作品名称（必填）/), { target: { value: "我的草稿" } });
  fireEvent.click(screen.getByRole("tab", { name: /大纲/ }));
  expect((screen.getByRole("tab", { name: /大纲/ }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByDisplayValue("我的草稿")).toBeTruthy();
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...value, brief: { ...brief, title: "外部企划" }, briefRevision: 2 });
  await act(async () => operation.refresh());
  fireEvent.click(screen.getByRole("tab", { name: /企划/ }));
  expect(screen.getByDisplayValue("我的草稿")).toBeTruthy();
  expect((screen.getByRole("button", { name: "保存企划" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("本地草稿已保留");
  expect(api.novelStoryBriefSave).not.toHaveBeenCalled();
});
