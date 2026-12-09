/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CharacterTimelineEvents } from "./CharacterTimelineEvents";
import { readCharacterTimelinePage } from "./characterTimelineIpc";
import { emptyEventDraft } from "./timelineScene";
import { deferred } from "./worldviewNavigationTestFixtures";

const host = vi.hoisted(() => ({ invoke: vi.fn(), refresh: () => {} }));
vi.mock("../ipc", () => ({ creativeInvoke: host.invoke }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_project: string, _kinds: string[], callback: () => void) => { host.refresh = callback; },
}));
const props = { projectId: "p1", characterId: "person", blocked: false, navigateTo: vi.fn() };
function row(index: number) {
  return {
    event: { ...emptyEventDraft(), projectId: "p1", id: `event-${index}`, title: "归来", summary: `第 ${index} 段旅程`,
      createdAt: "t", updatedAt: "t", status: "confirmed" as const, timeKind: "relative" as const,
      relativeAnchorEventId: "anchor", relativeOffset: "三天后" },
    linkId: `link-${index}`, role: `参与者 ${index}`, note: `证词 ${index}`, anchorTitle: "入城",
  };
}
function page(rows: ReturnType<typeof row>[], total = rows.length) {
  return { characterId: props.characterId, events: rows, total };
}
const toggle = () => fireEvent.click(screen.getByRole("button", { name: "参与的事件" }));
beforeEach(() => { vi.resetAllMocks(); });
afterEach(cleanup);

it("展开后才读人物参与链接，翻页显示同名事件的时间、摘要、角色和备注并按 ID 打开", async () => {
  host.invoke.mockResolvedValueOnce(page(Array.from({ length: 25 }, (_, i) => row(i)), 26)).mockResolvedValueOnce(page([row(25)], 26));
  const view = render(<CharacterTimelineEvents {...props} />);
  expect(host.invoke).not.toHaveBeenCalled();
  toggle();
  await screen.findByText("第 1 页，共 2 页");
  expect(host.invoke).toHaveBeenCalledWith("novel_timeline_snapshot", { projectId: "p1", characterId: "person", offset: 0 });
  fireEvent.click(screen.getByRole("button", { name: "下一页事件" }));
  await screen.findByText("第 2 页，共 2 页");
  expect(host.invoke).toHaveBeenLastCalledWith("novel_timeline_snapshot", { projectId: "p1", characterId: "person", offset: 25 });
  const record = within(screen.getByRole("listitem"));
  expect(record.getByText("三天后 · 相对「入城」 · 已确认")).toBeTruthy();
  expect(record.getByText("第 25 段旅程")).toBeTruthy();
  expect(record.getByText("参与角色 · 参与者 25")).toBeTruthy();
  expect(record.getByText("参与备注 · 证词 25")).toBeTruthy();
  const open = record.getByRole<HTMLButtonElement>("button", { name: "打开事件：归来" });
  fireEvent.click(open);
  expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "timeline", eventId: "event-25", characterLinkId: "link-25",
    returnTo: { moduleId: "characters", characterId: "person" } });
  view.rerender(<CharacterTimelineEvents {...props} blocked />);
  expect(open.disabled).toBe(true);
});

it("旧宿主或错人物返回可重试错误，成功的空页才显示未参与", async () => {
  host.invoke.mockResolvedValueOnce({ events: [], relations: [] }).mockResolvedValueOnce({ ...page([row(0)]), characterId: "other" })
    .mockResolvedValueOnce(page([]));
  render(<CharacterTimelineEvents {...props} />);
  toggle();
  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await screen.findByRole("alert")).textContent).toContain("未能核对人物");
    expect(screen.queryByText(/暂无参与的事件/)).toBeNull();
    expect(screen.queryByRole("button", { name: /打开事件/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
  }
  expect(await screen.findByText(/暂无参与的事件/)).toBeTruthy();
});

it("缩页后的外部刷新重读最后有效页，收起时丢弃迟到记录", async () => {
  const pending = deferred();
  host.invoke.mockResolvedValueOnce(page(Array.from({ length: 25 }, (_, i) => row(i)), 26)).mockResolvedValueOnce(page([row(25)], 26))
    .mockResolvedValueOnce(page([], 1)).mockResolvedValueOnce(page([row(3)])).mockReturnValueOnce(pending.promise);
  render(<CharacterTimelineEvents {...props} />);
  toggle();
  fireEvent.click(await screen.findByRole("button", { name: "下一页事件" }));
  await screen.findByText("第 25 段旅程");
  await act(async () => host.refresh());
  await screen.findByText("第 3 段旅程");
  expect(screen.queryByText("第 25 段旅程")).toBeNull();
  await act(async () => host.refresh());
  toggle();
  await act(async () => pending.resolve(page([row(99)])));
  expect(screen.queryByText("第 99 段旅程")).toBeNull();
  expect(host.invoke).toHaveBeenCalledTimes(5);
});

it("跨项目、无效状态、重复事件或不完整页均不能打开", async () => {
  const entry = row(3);
  for (const invalid of [
    page([{ ...entry, event: { ...entry.event, projectId: "other" } }]),
    { ...page([entry]), events: [{ ...entry, event: { ...entry.event, status: "?" } }] },
    page([entry, entry]), page([], 1),
  ]) {
    host.invoke.mockResolvedValueOnce(invalid);
    await expect(readCharacterTimelinePage("p1", "person", 0)).rejects.toThrow("人物参与事件");
  }
});
