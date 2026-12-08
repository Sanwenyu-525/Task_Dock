/** @vitest-environment jsdom */
import { StrictMode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
const api = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }));
vi.mock("./outlineBriefIpc", async (original) => ({
  ...await original<typeof import("./outlineBriefIpc")>(),
  novelOutlineBriefRefsList: api.list, novelOutlineBriefRefsSave: api.save,
}));
import { OutlineBriefEditor } from "./OutlineBriefEditor";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";
import type { OutlineBriefRefsNode } from "./outlineBriefIpc";

const node = { id: "n1", projectId: "p1", parentId: null, nodeKind: "beat" as const, title: "出发", summary: "", status: "planned" as const, targetChapterId: null, sortOrder: 0, createdAt: "t", updatedAt: "t" };
const snapshot: NovelStoryPlanningSnapshot = {
  briefRevision: 4, outlineRevision: 8, nodes: [node], plotlines: [], nodePlotlines: [],
  brief: { projectId: "p1", title: "远航", genre: [], audience: "", premise: "远航的代价", logline: "", theme: "信任同伴", synopsis: "", tone: "", povStrategy: "", tense: "", plannedDeadline: null, constraints: [], status: "draft", createdAt: "t", updatedAt: "t" },
};
const empty: OutlineBriefRefsNode = { nodeId: "n1", nodeTitle: "出发", chapterId: null, refsVersion: 0, fields: [] };
const adopted: OutlineBriefRefsNode = { ...empty, refsVersion: 1, fields: [{ field: "theme", capturedValue: "信任同伴", currentValue: "信任同伴", capturedBriefRevision: 4, stale: false }] };
const props = { projectId: "p1", node, snapshot, archived: false, blockedReason: null, onDirtyChange: vi.fn(), onSaved: vi.fn(async () => {}), onNotice: vi.fn() };
beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue({ projectId: "p1", briefRevision: 4, nodes: [empty] });
  props.onSaved.mockResolvedValue(undefined);
});
afterEach(cleanup);

async function openFieldPicker() {
  const summary = await screen.findByText("选择采用字段（已选 0 项）");
  expect(summary.closest("details")?.open).toBe(false);
  fireEvent.click(summary);
  return screen.getByRole("checkbox", { name: "采用企划字段：故事主题" });
}

it("勾选仅产生草稿，显式采用携带双版本；企划变化后保留原文，显式复核才刷新", async () => {
  api.save.mockResolvedValue(adopted);
  const view = render(<StrictMode><OutlineBriefEditor {...props} /></StrictMode>);
  const theme = await openFieldPicker();
  fireEvent.click(theme);
  expect(api.save).not.toHaveBeenCalled();
  expect(dirtyModuleGuard()?.label()).toBe("大纲企划采用");
  fireEvent.click(screen.getByRole("button", { name: "采用所选企划字段" }));
  await waitFor(() => expect(api.save).toHaveBeenCalledExactlyOnceWith("p1", "n1", ["theme"], 4, 0));
  await waitFor(() => expect(props.onSaved).toHaveBeenCalledOnce());
  await waitFor(() => expect(dirtyModuleGuard()).toBeNull());
  expect(screen.getByText("取用时 · 企划 v4 · 与当前一致")).toBeTruthy();

  const stale = { ...adopted, fields: [{ ...adopted.fields[0], currentValue: "信任与牺牲", stale: true }] };
  api.list.mockResolvedValue({ projectId: "p1", briefRevision: 5, nodes: [stale] });
  const revised = { ...snapshot, briefRevision: 5, brief: { ...snapshot.brief!, theme: "信任与牺牲" } };
  view.rerender(<StrictMode><OutlineBriefEditor {...props} snapshot={revised} /></StrictMode>);
  expect(await screen.findByText("取用时 · 企划 v4 · 已过期")).toBeTruthy();
  expect(screen.getByText("信任同伴")).toBeTruthy();
  expect(api.save).toHaveBeenCalledTimes(1);
  api.save.mockResolvedValue({ ...adopted, refsVersion: 2, fields: [{ ...adopted.fields[0], capturedValue: "信任与牺牲", currentValue: "信任与牺牲", capturedBriefRevision: 5 }] });
  fireEvent.click(screen.getByRole("button", { name: "复核并采用当前企划" }));
  await waitFor(() => expect(api.save).toHaveBeenLastCalledWith("p1", "n1", ["theme"], 5, 1));
  expect(await screen.findByText("取用时 · 企划 v5 · 与当前一致")).toBeTruthy();
  expect(screen.queryByText("信任同伴")).toBeNull();
});

it("外部更新不覆盖本地字段选择，重新读取前阻止采用", async () => {
  const view = render(<OutlineBriefEditor {...props} />);
  fireEvent.click(await openFieldPicker());
  api.list.mockResolvedValue({ projectId: "p1", briefRevision: 5, nodes: [{ ...empty, refsVersion: 2 }] });
  view.rerender(<OutlineBriefEditor {...props} snapshot={{ ...snapshot, briefRevision: 5 }} />);
  expect(await screen.findByText(/企划或采用记录已更新/)).toBeTruthy();
  expect((screen.getByRole("checkbox", { name: "采用企划字段：故事主题" }) as HTMLInputElement).checked).toBe(true);
  expect((screen.getByRole("button", { name: "采用所选企划字段" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃选择并重新读取" }));
  await waitFor(() => expect((screen.getByRole("checkbox", { name: "采用企划字段：故事主题" }) as HTMLInputElement).checked).toBe(false));
  expect(api.save).not.toHaveBeenCalled();
});

it("归档与未保存节点编辑阻止采用，并保留读取的原文", async () => {
  api.list.mockResolvedValue({ projectId: "p1", briefRevision: 4, nodes: [adopted] });
  const view = render(<OutlineBriefEditor {...props} archived />);
  expect(await screen.findByText("信任同伴", { selector: "dd" })).toBeTruthy();
  fireEvent.click(screen.getByText("选择采用字段（已选 1 项）"));
  expect((screen.getByRole("checkbox", { name: "采用企划字段：故事主题" }) as HTMLInputElement).closest("fieldset")?.disabled).toBe(true);
  view.rerender(<OutlineBriefEditor {...props} blockedReason="请先保存或放弃节点修改，再更改企划采用。" />);
  expect(screen.getByText(/请先保存或放弃节点修改/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "采用所选企划字段" }) as HTMLButtonElement).disabled).toBe(true);
  expect(api.save).not.toHaveBeenCalled();
});

it("采用保存失败保留选择并显示具体错误，不把失败当成成功", async () => {
  api.save.mockRejectedValue(new Error("采用版本冲突，请重新读取"));
  render(<OutlineBriefEditor {...props} />);
  fireEvent.click(await openFieldPicker());
  fireEvent.click(screen.getByRole("button", { name: "采用所选企划字段" }));
  expect(await screen.findByText(/采用版本冲突，请重新读取/)).toBeTruthy();
  expect((screen.getByRole("checkbox", { name: "采用企划字段：故事主题" }) as HTMLInputElement).checked).toBe(true);
  expect(props.onSaved).not.toHaveBeenCalled();
  expect(props.onNotice).not.toHaveBeenCalled();
});
