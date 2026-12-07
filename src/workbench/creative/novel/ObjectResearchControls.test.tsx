/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ObjectResearchControls, ObjectResearchHistory } from "./ObjectResearchControls";
import type { ObjectResearchKind, ObjectResearchRecord } from "./objectResearchIpc";

const api = vi.hoisted(() => ({ workspaceResourceList: vi.fn(), invoke: vi.fn() }));
vi.mock("../../../lib/bridge", async (original) => ({ ...await original<object>(), workspaceResourceList: api.workspaceResourceList }));
vi.mock("../ipc", () => ({ creativeInvoke: api.invoke }));

const note = { id: "note", title: "航道调查", content: "渡口石阶只在退潮时露出。", revision: 2 };
const link = { id: "link", projectId: "book", kind: "note", target: note.id, label: note.title, targetExists: true };
const appliedText = "核对渡口出现的线索。";
const source = { linkId: link.id, noteId: note.id, noteRevision: note.revision, sourceExcerpts: [note.content], appliedText };
const identity = {
  worldview: { kindLabel: "世界观设定", title: "同名渡口", route: { moduleId: "worldview", entryId: "target" } },
  timeline_event: { kindLabel: "时间线事件", title: "潮位变化", route: { moduleId: "timeline", eventId: "target" } },
  scene: { kindLabel: "场景", title: "寻找石阶", route: { moduleId: "scenePlanning", sceneId: "target" } },
} as const;
const kinds = Object.keys(identity) as ObjectResearchKind[];

function record(targetKind: ObjectResearchKind): ObjectResearchRecord {
  return { ...source, id: "saved", targetKind, targetId: "target", targetTitle: identity[targetKind].title,
    targetAvailable: true, noteTitle: note.title, sourceAvailable: true, createdAt: "2026-12-07T04:40:00Z" };
}
async function form() {
  fireEvent.click(screen.getByRole("button", { name: "记录调研来源" }));
  const dialog = screen.getByRole("dialog", { name: "记录调研来源" });
  fireEvent.click(await within(dialog).findByRole("button", { name: note.title }));
  const original = await within(dialog).findByLabelText("笔记原文：" + note.title) as HTMLTextAreaElement;
  fireEvent.focus(original);
  original.setSelectionRange(0, original.value.length);
  fireEvent.select(original);
  fireEvent.click(within(dialog).getByRole("button", { name: "追加选中文字" }));
  fireEvent.change(within(dialog).getByLabelText("摘录或我的结论"), { target: { value: appliedText } });
  return dialog;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.workspaceResourceList.mockResolvedValue({ links: [link], limit: 20, offset: 0, total: 1, hasMore: false });
});
afterEach(cleanup);

it.each(kinds)("%s 保存本书笔记的原文与结论，并在当前对象显示成功", async (targetKind) => {
  api.invoke.mockImplementation(async (command) => command === "notes_get" ? note : record(targetKind));
  render(<ObjectResearchControls projectId="book" targetKind={targetKind} targetId="target"
    targetTitle={identity[targetKind].title} disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  expect(within(dialog).getByText("关联到" + identity[targetKind].kindLabel + "「" + identity[targetKind].title + "」。")).toBeTruthy();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  expect(await screen.findByText("已保存「航道调查」的调研记录。")).toBeTruthy();
  expect(api.invoke).toHaveBeenLastCalledWith("novel_object_research_save", { projectId: "book", targetKind, targetId: "target", source });
});

it.each(kinds)("整书历史中的 %s 使用稳定 ID 打开对象", async (targetKind) => {
  const navigateTo = vi.fn();
  api.invoke.mockResolvedValue({ items: [record(targetKind)], hasMore: false });
  render(<ObjectResearchHistory projectId="book" targetKind={null} navigateTo={navigateTo} />);
  fireEvent.click(screen.getByRole("button", { name: "本书设定、事件与场景调研" }));
  fireEvent.click(await screen.findByText(identity[targetKind].kindLabel + " · 航道调查"));
  expect(screen.getByDisplayValue(note.content)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "打开原对象" }));
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith(identity[targetKind].route);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("归档保留回读但禁写，目标和笔记失效后仍查看原文与作者说明", async () => {
  api.invoke.mockResolvedValue({ hasMore: false, items: [{ ...record("scene"), targetAvailable: false, sourceAvailable: false }] });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target"
    targetTitle="寻找石阶" disabled onNotice={vi.fn()} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "记录调研来源" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "调研记录" }));
  fireEvent.click(await screen.findByText("场景 · 航道调查"));
  expect(screen.getByDisplayValue(appliedText)).toBeTruthy();
  expect(screen.getByDisplayValue(note.content)).toBeTruthy();
  expect(screen.getByText(/原对象已删除/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect(api.invoke).toHaveBeenCalledExactlyOnceWith("novel_object_research_list", { projectId: "book", targetKind: "scene", targetId: "target", limit: 12, offset: 0 });
});

it("对象失效或笔记版本变化时显示错误并保留调研说明", async () => {
  api.invoke.mockImplementation(async (command) => {
    if (command === "notes_get") return note;
    throw new Error("来源笔记版本已变化");
  });
  render(<ObjectResearchControls projectId="book" targetKind="scene" targetId="target"
    targetTitle="寻找石阶" disabled={false} onNotice={vi.fn()} />);
  const dialog = await form();
  fireEvent.click(within(dialog).getByRole("button", { name: "保存调研记录" }));
  expect(await within(dialog).findByText(/来源笔记版本已变化/)).toBeTruthy();
  expect(within(dialog).getByDisplayValue(appliedText)).toBeTruthy();
});
