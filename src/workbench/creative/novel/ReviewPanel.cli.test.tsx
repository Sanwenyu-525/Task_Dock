/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { round, issue, props, snapshotOf } from "./reviewCliFixtures";
const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelReviewSnapshot: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewRoundDelete: vi.fn(), novelReviewDeletePreview: vi.fn(),
  novelReviewIssueSave: vi.fn(), novelReviewIssueDelete: vi.fn(), novelManuscriptRevisionList: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge/novel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge/novel")>();
  return {
    ...actual,
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
    novelMobileReviewResolve: vi.fn(async () => ({
      issueId: "",
      status: "fixed" as const,
      pushedAt: 0,
      changes: [],
    })),
  };
});
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { ReviewPanel } from "./ReviewPanel";
function publish(id: string, kind = "novel.review_issue") {
  act(() => useAgentOperationsStore.setState({ recent: [{ id, resourceKind: kind, projectId: "p1", status: "committed" } as AgentOperation] }));
}
async function loaded() { await screen.findByRole("button", { name: "编辑轮次" }); }
function input(id: string) { return document.querySelector<HTMLInputElement>(id)!; }
function change(id: string, value: string) { fireEvent.change(input(id), { target: { value } }); }
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, issueCount: 1 }], [issue()]));
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "B 第一章", volumeId: null }] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelManuscriptRevisionList.mockImplementation(async (_, id) => ({ chapter: { id }, revisions: [] }));
  api.novelReviewRoundSave.mockResolvedValue(round);
  api.novelReviewIssueSave.mockResolvedValue(issue());
});
afterEach(cleanup);

it("章节移卷提交后显示原审校问题定位失效，保留作者状态和证据", async () => {
  const original = issue();
  const volumeRound = { ...round, scopeKind: "volume" as const, scopeVolumeId: "v-a", scopeChapterId: null, scopeVolumeTitle: "卷A", scopeChapterTitle: "", issueCount: 1 };
  api.novelVolumeList.mockResolvedValue({ volumes: [{ id: "v-a", title: "卷A" }, { id: "v-b", title: "卷B" }] });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([volumeRound], [original]));
  render(<ReviewPanel {...props()} />); await loaded();
  expect(screen.queryByText("定位失效")).toBeNull();
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "移卷章节", volumeId: "v-b" }] });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...volumeRound, revision: 2 }], [{ ...original, locationState: "stale", revision: 2 }]));
  publish("chapter-moved", "novel.chapter");
  await screen.findByText("定位失效");
  expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2);
  expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  expect(screen.getAllByText(original.evidence).length).toBeGreaterThan(0);
});

it("外部更新保留轮次草稿，提交仍使用编辑时版本并显示冲突", async () => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" })); change("#review-round-name", "本地草稿");
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, revision: 2, name: "外部修改" }], [issue()]));
  publish("external-round", "novel.review_round");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2));
  expect(input("#review-round-name").value).toBe("本地草稿");
  api.novelReviewRoundSave.mockRejectedValue(new Error("审校版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));
  await screen.findByText("审校版本冲突");
  expect(api.novelReviewRoundSave.mock.calls[0].slice(2)).toEqual(["round-1", 1]);
  expect(input("#review-round-name").value).toBe("本地草稿");
});

it("轮次被外部删除后保留编辑内容并禁止将更新降级为新建", async () => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" })); change("#review-round-name", "待复制的轮次");
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], [])); publish("delete-round", "novel.review_round");
  await screen.findByRole("alert");
  expect(input("#review-round-name").value).toBe("待复制的轮次");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存轮次" }).disabled).toBe(true);
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
});

it.each([false, true])("外部删除问题或其父轮次时保留问题草稿（父轮次=%s）", async parent => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(await screen.findByRole("button", { name: "编辑问题" })); change("#review-issue-title", "待复制的问题");
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf(parent ? [] : [round], [])); publish(`delete-issue-${parent}`);
  expect((await screen.findByText(/编辑对象或所属轮次已删除/)).getAttribute("role")).toBe("alert");
  expect(input("#review-issue-title").value).toBe("待复制的问题");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "保存问题" }).disabled).toBe(true);
  expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
});

it("删除确认固定打开时版本，外部问题更新不能替换确认基线", async () => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  api.novelReviewDeletePreview.mockResolvedValueOnce({ projectId: "p1", target: { id: "round-1", revision: 1 }, previewHash: "review-preview", impact: { issuesDeleted: 1, historyEntriesDeleted: 0 } });
  fireEvent.click(screen.getByRole("button", { name: "删除轮次" }));
  await screen.findByRole("dialog", { name: "删除审校轮次？" });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, revision: 5 }], [issue()])); publish("child-edited");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2));
  api.novelReviewRoundDelete.mockRejectedValue(new Error("删除版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "删除轮次及问题" }));
  await screen.findByText("删除版本冲突");
  expect(api.novelReviewRoundDelete).toHaveBeenCalledWith("p1", "round-1", 1, "review-preview");
});

it("缺少对象版本时禁止写入，保留草稿并提示刷新", async () => {
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, revision: undefined }], []));
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" })); change("#review-round-name", "保留内容");
  fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));
  await screen.findByText("尚未读取对象版本，请刷新并重新选择后提交");
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled(); expect(input("#review-round-name").value).toBe("保留内容");
});

it("同一轮点击不会发起重复保存", async () => {
  let resolve!: (value: typeof round) => void;
  api.novelReviewRoundSave.mockReturnValue(new Promise(done => { resolve = done; }));
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  const button = screen.getByRole("button", { name: "保存轮次" });
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  expect(api.novelReviewRoundSave).toHaveBeenCalledTimes(1);
  await act(async () => { resolve(round); });
});

it("项目 A-B-A 后旧保存响应不会关闭新草稿或发出成功通知", async () => {
  let resolve!: (value: typeof round) => void;
  const p = props(); api.novelReviewRoundSave.mockReturnValue(new Promise(done => { resolve = done; }));
  const view = render(<ReviewPanel {...p} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));
  view.rerender(<ReviewPanel {...p} projectId="p2" />);
  view.rerender(<ReviewPanel {...p} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "新建轮次" })); change("#review-round-name", "新会话草稿");
  await act(async () => { resolve(round); });
  expect(input("#review-round-name").value).toBe("新会话草稿");
  expect(p.onNotice).not.toHaveBeenCalled();
});

it("刷新失败保留已加载表单与草稿", async () => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" })); change("#review-round-name", "刷新失败也要保留");
  api.novelReviewSnapshot.mockRejectedValue(new Error("暂时读不到")); publish("refresh-fail");
  await screen.findByText("审校数据刷新失败，正在显示上次加载的结果");
  expect(input("#review-round-name").value).toBe("刷新失败也要保留");
  const save=screen.getByRole<HTMLButtonElement>("button",{name:"保存轮次"});
  expect(save.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button",{name:"删除轮次"}).disabled).toBe(true);
  fireEvent.click(save);
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{...round,issueCount:1}],[issue()]));
  fireEvent.click(screen.getByRole("button",{name:"重试"}));
  await waitFor(()=>expect(save.disabled).toBe(false));
  expect(input("#review-round-name").value).toBe("刷新失败也要保留");
});

function deferredRead<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

it.each([false, true])("较早刷新先返回不解锁更新中的审校写入，最新读取失败=%s", async fail => {
  render(<ReviewPanel {...props()} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  change("#review-round-name", "不得丢失的作者草稿");
  const first = deferredRead<ReturnType<typeof snapshotOf>>();
  const second = deferredRead<ReturnType<typeof snapshotOf>>();
  api.novelReviewSnapshot.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  publish("refresh-first");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2));
  publish("refresh-second");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(3));
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "保存轮次" });
  expect(save.disabled).toBe(true);
  await act(async () => first.resolve(snapshotOf([{ ...round, name: "已过期读取" }], [issue()])));
  expect(save.disabled).toBe(true);
  expect(screen.getByText("正在更新审校数据…")).toBeTruthy();
  fireEvent.click(save);
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
  await act(async () => {
    if (fail) second.reject(new Error("最新读取尚未核实"));
    else second.resolve(snapshotOf([{ ...round, revision: 2, name: "最新读取" }], [issue()]));
  });
  await waitFor(() => expect(screen.queryByText("正在更新审校数据…")).toBeNull());
  expect(input("#review-round-name").value).toBe("不得丢失的作者草稿");
  if (fail) {
    expect(screen.getByText("审校数据刷新失败，正在显示上次加载的结果")).toBeTruthy();
    expect(save.disabled).toBe(true);
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue()]));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(save.disabled).toBe(false));
  } else {
    expect(save.disabled).toBe(false);
  }
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
});

it("项目 A-B-A 切回后旧刷新结束不影响新一代审校数据的写入门控", async () => {
  api.novelChapterList.mockImplementation(async projectId => ({ chapters: [
    { id: "ch1", projectId, title: "第一章", volumeId: null },
  ] }));
  const p = props();
  const view = render(<ReviewPanel {...p} />); await loaded();
  const previousProjectRead = deferredRead<ReturnType<typeof snapshotOf>>();
  api.novelReviewSnapshot.mockReturnValueOnce(previousProjectRead.promise);
  publish("refresh-before-switch");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2));
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, projectId: "p2", name: "小说B轮次" }], []));
  view.rerender(<ReviewPanel {...p} projectId="p2" />); await loaded();
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, name: "返回A的新读取" }], [issue()]));
  view.rerender(<ReviewPanel {...p} />); await loaded();
  fireEvent.click(screen.getByRole("button", { name: "编辑轮次" }));
  change("#review-round-name", "新一代作者草稿");
  const latest = deferredRead<ReturnType<typeof snapshotOf>>();
  api.novelReviewSnapshot.mockReturnValueOnce(latest.promise);
  publish("refresh-after-switch");
  await waitFor(() => expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(5));
  const save = screen.getByRole<HTMLButtonElement>("button", { name: "保存轮次" });
  await act(async () => previousProjectRead.resolve(snapshotOf([], [])));
  expect(save.disabled).toBe(true);
  expect(input("#review-round-name").value).toBe("新一代作者草稿");
  expect(screen.getByText("正在更新审校数据…")).toBeTruthy();
  await act(async () => latest.resolve(snapshotOf([round], [issue()])));
  await waitFor(() => expect(save.disabled).toBe(false));
  expect(input("#review-round-name").value).toBe("新一代作者草稿");
  expect(api.novelReviewRoundSave).not.toHaveBeenCalled();
});
