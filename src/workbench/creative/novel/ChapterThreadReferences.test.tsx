/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChapterThreadReferences } from "./ChapterThreadReferences";
import { readThreadLocations, type ThreadChapterLocation } from "./threadLocationsIpc";

vi.mock("./threadLocationsIpc", () => ({ readThreadLocations: vi.fn() }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: () => {} }));
const read = vi.mocked(readThreadLocations);
const link: ThreadChapterLocation = {
  threadId: "thread-9", threadTitle: "遗失的钥匙", threadKind: "foreshadow", status: "planted",
  linkId: "setup", role: "setup", targetId: "chapter-2", targetType: "chapter", targetName: "第二章", chapterId: "chapter-2",
};
const scene: ThreadChapterLocation = { ...link, linkId: "payoff", role: "expected_payoff", targetId: "scene-6",
  targetType: "scene", targetName: "夜行" };
const onOpen = vi.fn();
function renderChapter(chapterId = link.chapterId) {
  return <ChapterThreadReferences key={chapterId} projectId="book" chapterId={chapterId} onOpen={onOpen} />;
}
const expand = () => fireEvent.click(screen.getByRole("button", { name: "本章伏笔与线索" }));
beforeEach(() => { read.mockReset(); onOpen.mockReset(); });
afterEach(cleanup);

it("展开才读取本章，同一线索的章节与场景角色分列，按具体关联导航", async () => {
  read.mockResolvedValueOnce({ locations: [link, scene] }).mockResolvedValueOnce({ locations: [scene] });
  render(renderChapter());
  expect(read).not.toHaveBeenCalled();
  expand();
  const action = await screen.findByRole("button", { name: "查看「遗失的钥匙」的预期回收 · 夜行" });
  expect(screen.getAllByText("遗失的钥匙")).toHaveLength(1);
  expect(screen.getByRole("button", { name: "查看「遗失的钥匙」的设置位置 · 本章正文" })).toBeTruthy();
  fireEvent.click(action);
  await waitFor(() => expect(onOpen).toHaveBeenCalledWith(link.chapterId, "payoff"));
  expect(read.mock.calls).toEqual([["book", { chapterId: link.chapterId }], ["book", { linkId: "payoff" }]]);
});

it("点击前场景移入其他章，保留当前页；刷新后按现有关联显示空态", async () => {
  read.mockResolvedValueOnce({ locations: [scene] }).mockResolvedValueOnce({ locations: [{ ...scene, chapterId: "other" }] })
    .mockResolvedValueOnce({ locations: [] });
  render(renderChapter()); expand();
  fireEvent.click(await screen.findByRole("button", { name: /查看「遗失的钥匙」/ }));
  expect((await screen.findByRole("alert")).textContent).toContain("关联已变更");
  expect(onOpen).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "刷新本章伏笔" }));
  await screen.findByText("本章及其场景尚未关联伏笔或线索。");
});

it("回查关联时切章，晚到的旧请求不跳走", async () => {
  let finish!: (value: { locations: ThreadChapterLocation[] }) => void;
  read.mockResolvedValueOnce({ locations: [link] }).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const view = render(renderChapter()); expand();
  fireEvent.click(await screen.findByRole("button", { name: /查看「遗失的钥匙」/ }));
  view.rerender(renderChapter("another"));
  await act(async () => finish({ locations: [link] }));
  expect(onOpen).not.toHaveBeenCalled();
  expect(screen.queryByText(link.threadTitle)).toBeNull();
});
