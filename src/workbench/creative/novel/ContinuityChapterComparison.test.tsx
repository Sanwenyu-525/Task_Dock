/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContinuityChapterComparison } from "./ContinuityChapterComparison";
import { revisionFixture, revisionListFixture } from "./revisionCliFixtures";

const list = vi.hoisted(() => vi.fn());
vi.mock("./manuscriptIpc", () => ({ novelManuscriptRevisionList: list }));
afterEach(() => { cleanup(); list.mockReset(); });

const props = { projectId: "p1", chapterId: "ch1", contentSha256: "snapshot-hash" };
const compare = () => fireEvent.click(screen.getByRole("button", { name: "与当前正文对比" }));

it("留版中防重复、互斥对比，撤销写权限时使原请求失效", async () => {
  let finish!: (message: string) => void;
  const save = vi.fn((_current: () => boolean) => new Promise<string>(resolve => { finish = resolve; }));
  const onCompare = vi.fn();
  const view = render(<ContinuityChapterComparison {...props} onCompare={onCompare} onSaveBeforeEdit={save} />);
  const button = screen.getByRole("button", { name: "留版并打开正文" });
  fireEvent.click(button);
  fireEvent.click(button);
  compare();
  expect(save).toHaveBeenCalledTimes(1);
  expect(list).not.toHaveBeenCalled();
  const active = save.mock.calls[0][0];
  expect(active()).toBe(true);
  view.rerender(<ContinuityChapterComparison {...props} onCompare={onCompare} />);
  expect(active()).toBe(false);
  await act(async () => finish("已保存"));
  expect(screen.queryByText("已保存")).toBeNull();
});

it("留版冲突可见且允许显式重试", async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error("正文已变化")).mockResolvedValueOnce("已复用快照 v4");
  render(<ContinuityChapterComparison {...props} onCompare={vi.fn()} onSaveBeforeEdit={save} />);
  const button = screen.getByRole("button", { name: "留版并打开正文" });
  fireEvent.click(button);
  await screen.findByText("正文已变化");
  fireEvent.click(button);
  await screen.findByText("已复用快照 v4");
  expect(save).toHaveBeenCalledTimes(2);
});

it("仅点击后查询，排除异项目、异章和同修订号异内容的快照，允许重新查询", async () => {
  const onCompare = vi.fn();
  const unrelated = [
    revisionFixture({ projectId: "p2" }), revisionFixture({ chapterId: "ch2" }),
    revisionFixture({ contentSha256: "another" }),
  ];
  list.mockResolvedValueOnce({ ...revisionListFixture(), revisions: unrelated })
    .mockResolvedValueOnce({ ...revisionListFixture(), revisions: [...unrelated, revisionFixture({ id: "match" })] });
  render(<ContinuityChapterComparison {...props} onCompare={onCompare} />);
  expect(list).not.toHaveBeenCalled();
  compare();
  await screen.findByText(/未找到与检查时正文一致的快照/);
  expect(onCompare).not.toHaveBeenCalled();
  compare();
  await waitFor(() => expect(onCompare.mock.calls).toEqual([["match"]]));
  expect(list.mock.calls).toEqual([["p1", "ch1"], ["p1", "ch1"]]);
  expect(screen.queryByText(/未找到/)).toBeNull();
});

it("读取失败可重试，现稿相同即使没有快照也明确提示", async () => {
  const onCompare = vi.fn();
  list.mockRejectedValueOnce(new Error("读取中断")).mockResolvedValueOnce({ ...revisionListFixture(), revisions: [] });
  render(<ContinuityChapterComparison {...props} contentSha256="body-7" onCompare={onCompare} />);
  compare();
  await screen.findByText(/读取中断.*重试/);
  compare();
  await screen.findByText("当前正文与检查时一致。");
  expect(screen.queryByText(/读取中断/)).toBeNull();
  expect(onCompare).not.toHaveBeenCalled();
});

it.each([{ projectId: "p2" }, { chapterId: "ch2" }, { contentSha256: "other" }, null])(
  "切换检查对象或卸载时忽略在途快照查询 %j", async change => {
    let resolve!: (data: ReturnType<typeof revisionListFixture>) => void;
    list.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const onCompare = vi.fn();
    const view = render(<ContinuityChapterComparison {...props} onCompare={onCompare} />);
    compare();
    expect(screen.getByRole("button").hasAttribute("disabled")).toBe(true);
    if (change) view.rerender(<ContinuityChapterComparison {...props} {...change} onCompare={onCompare} />);
    else view.unmount();
    await act(async () => { resolve(revisionListFixture()); });
    expect(onCompare).not.toHaveBeenCalled();
    if (change) expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
  },
);
