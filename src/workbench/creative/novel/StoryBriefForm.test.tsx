/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryBriefSave: vi.fn() }));
vi.mock("./ipc", () => api);
import { BriefForm } from "./StoryBriefForm";
import type { NovelStoryBrief } from "./storyPlanning";
import { activeModuleGuard } from "../../../lib/moduleGuard";

const brief: NovelStoryBrief = {
  projectId: "p1", title: "原企划", genre: [], audience: "", premise: "", logline: "", theme: "",
  synopsis: "", tone: "", povStrategy: "", tense: "", plannedDeadline: null, constraints: [],
  status: "draft", createdAt: "t", updatedAt: "t",
};
const props = { projectId: "p1", brief, projectName: "小说", revision: 1, archived: false, onSaved: vi.fn(), onNotice: vi.fn() };
function edit() {
  fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
  fireEvent.change(screen.getByLabelText(/作品名称（必填）/), { target: { value: "保留草稿" } });
}
beforeEach(() => {
  vi.clearAllMocks();
  props.onSaved.mockResolvedValue(undefined);
  api.novelStoryBriefSave.mockResolvedValue(brief);
});
afterEach(cleanup);

it("快照刷新保留草稿并绑定原版本，取消后才能基于最新版编辑", async () => {
  const view = render(<BriefForm {...props} />);
  edit();
  view.rerender(<BriefForm {...props} brief={{ ...brief, title: "CLI 新企划" }} revision={2} />);
  expect(screen.getByDisplayValue("保留草稿")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("本地草稿已保留");
  expect((screen.getByRole("button", { name: "保存企划" }) as HTMLButtonElement).disabled).toBe(true);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  fireEvent.click(screen.getByRole("button", { name: /编辑企划/ }));
  expect(screen.getByDisplayValue("CLI 新企划")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.novelStoryBriefSave).toHaveBeenCalledWith("p1", expect.objectContaining({ title: "CLI 新企划" }), 2));
});
it("写入冲突保留可复制草稿且不会刷新覆盖", async () => {
  api.novelStoryBriefSave.mockRejectedValue(new Error("故事企划已变化，请重新读取后确认"));
  render(<BriefForm {...props} />);
  edit();
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByDisplayValue("保留草稿")).toBeTruthy();
  expect(props.onSaved).not.toHaveBeenCalled();
});
it("未取得版本时禁止编辑，首次创建携带零版本", async () => {
  const view = render(<BriefForm {...props} revision={undefined} />);
  expect((screen.getByRole("button", { name: /编辑企划/ }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<BriefForm {...props} brief={null} revision={0} />);
  fireEvent.click(screen.getByRole("button", { name: /创建企划/ }));
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  await waitFor(() => expect(api.novelStoryBriefSave).toHaveBeenCalledWith("p1", expect.objectContaining({ title: "小说" }), 0));
});
it("一次保存只发起一个写入，卸载后的成功不通知或刷新", async () => {
  let resolve!: () => void;
  api.novelStoryBriefSave.mockImplementation(() => new Promise<void>((done) => { resolve = done; }));
  const view = render(<BriefForm {...props} />);
  edit();
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  fireEvent.click(screen.getByRole("button", { name: "保存中…" }));
  expect(api.novelStoryBriefSave).toHaveBeenCalledTimes(1);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  view.unmount();
  await act(async () => resolve());
  expect(props.onSaved).not.toHaveBeenCalled();
  expect(props.onNotice).not.toHaveBeenCalled();
});
it("刷新失败与归档都保留草稿的离开保护", async () => {
  const view = render(<BriefForm {...props} />);
  edit();
  view.rerender(<BriefForm {...props} archived />);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  expect(screen.getByDisplayValue("保留草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "保存企划" }));
  expect(api.novelStoryBriefSave).not.toHaveBeenCalled();
});
