/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { OutlineProgressPanel } from "./OutlineProgressPanel";
import type { OutlineProgressSnapshot } from "./outlineProgressIpc";

const read = vi.hoisted(() => vi.fn());
vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: read }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
afterEach(() => { cleanup(); read.mockReset(); });

const props = { projectId: "p", blocked: false, archived: false, onOpenNode: vi.fn(), refreshPlanning: vi.fn(),
  snapshot: { brief: null, outlineRevision: 1, nodes: [], plotlines: [], nodePlotlines: [] } };
function data(count: number): OutlineProgressSnapshot {
  return { projectId: "p", outlineRevision: 1, volumes: [], nodes: [],
    chapters: Array.from({ length: count }, (_, i) => ({
      id: "c" + i, volumeId: null, volumeTitle: null, title: "归港" + i, sortOrder: i, wordCount: 12,
    })) };
}

it("编辑期间暂停进度读取，补写后按章节找回已变成节点的跨页记录", async () => {
  const after = data(51);
  after.chapters.push(after.chapters.shift()!);
  after.nodes.push({ id: "n", title: "新章纲", parentId: null, targetChapterId: "c0",
    status: "drafting", nodeKind: "chapter_ref", sortOrder: 0 });
  read.mockResolvedValueOnce(data(51)).mockResolvedValueOnce(after);
  const view = render(<OutlineProgressPanel {...props} />);
  fireEvent.change(await screen.findByRole("textbox", { name: "搜索进度对照" }), { target: { value: "归港" } });
  view.rerender(<OutlineProgressPanel {...props} pausedAt="chapter:c0" />);
  view.rerender(<OutlineProgressPanel {...props} pausedAt="chapter:c0" snapshot={{ ...props.snapshot }} />);
  expect(read).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("list")).toBeNull();
  view.rerender(<OutlineProgressPanel {...props} />);
  await screen.findByTestId("node:n");
  expect(screen.getByText("第 2 / 2 页")).toBeTruthy();
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "搜索进度对照" }).value).toBe("归港");
  expect(read).toHaveBeenCalledTimes(2);
});

it("最后一页清空后回退，后续刷新不会跳回原页", async () => {
  read.mockResolvedValueOnce(data(51)).mockResolvedValueOnce(data(50)).mockResolvedValueOnce(data(51));
  const view = render(<OutlineProgressPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
  view.rerender(<OutlineProgressPanel {...props} pausedAt="chapter:c50" />);
  view.rerender(<OutlineProgressPanel {...props} />);
  await screen.findByTestId("chapter:c0");
  fireEvent.click(screen.getByRole("button", { name: "刷新进度对照" }));
  await screen.findByText("第 1 / 2 页");
});
