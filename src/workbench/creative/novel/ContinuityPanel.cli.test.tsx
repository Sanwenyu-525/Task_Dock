/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { props, finding, snapshot } from "./continuityCliFixtures";
const api = vi.hoisted(() => ({ novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelContinuitySnapshot: vi.fn(), novelContinuityRun: vi.fn(), novelContinuityFindingUpdate: vi.fn(), novelContinuityFindingDelete: vi.fn(), novelContinuityFindingDeletePreview: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { ContinuityPanel } from "./ContinuityPanel";
function publish(id: string, kind = "novel.continuity_finding") {
  act(() => useAgentOperationsStore.setState({ recent: [{ id, resourceKind: kind, projectId: "p1", status: "committed" } as AgentOperation] }));
}
async function reason() { return await screen.findByLabelText<HTMLTextAreaElement>(/处理原因/); }
function typeReason(value: string) { fireEvent.change(screen.getByLabelText(/处理原因/), { target: { value } }); }
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [] }); api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()], 7));
  api.novelContinuityRun.mockResolvedValue({ createdCount: 0, refreshedCount: 1, staleCount: 0 });
  api.novelContinuityFindingUpdate.mockResolvedValue({ ok: true }); api.novelContinuityFindingDelete.mockResolvedValue({ ok: true });
}); afterEach(cleanup);

it("运行检查绑定当前聚合版本", async () => {
  render(<ContinuityPanel {...props()} />); await reason();
  fireEvent.click(screen.getByRole("button", { name: "运行检查" }));
  await waitFor(() => expect(api.novelContinuityRun).toHaveBeenCalledTimes(1));
  expect(api.novelContinuityRun.mock.calls[0]).toEqual(["p1", "book", null, ["thread.resolved_without_actual", "thread.no_setup_position"], 7]);
});

it("外部刷新保留原因，提交仍使用开始填写时的 Finding 版本", async () => {
  render(<ContinuityPanel {...props()} />); await reason(); typeReason("旧证据下填写的原因");
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ revision: 2, explanation: "外部更新的说明" })], 8)); publish("finding-refreshed");
  await screen.findByText("外部更新的说明"); expect((await reason()).value).toBe("旧证据下填写的原因");
  api.novelContinuityFindingUpdate.mockRejectedValue(new Error("Finding 版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "接受" })); await screen.findByText("Finding 版本冲突");
  expect(api.novelContinuityFindingUpdate).toHaveBeenCalledWith("p1", "f1", "accepted", "旧证据下填写的原因", 1);
  expect((await reason()).value).toBe("旧证据下填写的原因");
});

it("外部删除后继续显示可复制原因，禁止向不存在的 Finding 提交", async () => {
  render(<ContinuityPanel {...props()} />); await reason(); typeReason("保留的处理原因");
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([], 8)); publish("finding-deleted");
  await screen.findByText("Finding 已删除，原因草稿已保留，请复制后放弃草稿。");
  expect((await reason()).value).toBe("保留的处理原因"); expect((await reason()).disabled).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "接受" }).disabled).toBe(true);
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "放弃原因草稿" }));
  await waitFor(() => expect(screen.queryByLabelText(/处理原因/)).toBeNull());
});

it("外部标记修复后可复制或放弃旧原因，保留重新打开的入口", async () => {
  render(<ContinuityPanel {...props()} />); await reason(); typeReason("尚未提交的原因");
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ revision: 3, status: "fixed", explanation: "终态证据更新" })], 9)); publish("finding-fixed");
  await screen.findByText("终态证据更新");
  expect((await reason()).value).toBe("尚未提交的原因");
  fireEvent.click(screen.getByRole("button", { name: "放弃原因草稿" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "放弃原因草稿" })).toBeNull());
  expect((await reason()).value).toBe("");
  expect(screen.getByRole("button", { name: "重新打开" })).toBeTruthy();
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
});

it("删除确认使用打开时的版本，外部刷新不能替换确认基线", async () => {
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ status: "stale" })], 7));
  render(<ContinuityPanel {...props()} />); await reason();
  api.novelContinuityFindingDeletePreview.mockResolvedValueOnce({ projectId: "p1", target: finding({ status: "stale" }), canDelete: true, previewHash: "continuity-preview", impact: { evidenceDeleted: 1, historyEntriesDeleted: 0 } });
  fireEvent.click(screen.getByRole("button", { name: "删除这条已处理问题" }));
  await screen.findByRole("dialog", { name: "删除这条连续性问题？" });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ revision: 4, status: "stale" })], 8)); publish("delete-baseline-updated");
  await waitFor(() => expect(api.novelContinuitySnapshot).toHaveBeenCalledTimes(2));
  api.novelContinuityFindingDelete.mockRejectedValue(new Error("删除版本冲突"));
  fireEvent.click(screen.getByRole("button", { name: "删除问题" })); await screen.findByText("删除版本冲突");
  expect(api.novelContinuityFindingDelete).toHaveBeenCalledWith("p1", "f1", 1, "continuity-preview");
});

it.each(["run", "finding"])("缺少版本时禁止 %s 写入", async mode => {
  const state = snapshot([finding({ revision: mode === "finding" ? undefined : 1 })], 7);
  if (mode === "run") state.revision = undefined;
  api.novelContinuitySnapshot.mockResolvedValue(state);
  render(<ContinuityPanel {...props()} />); await reason();
  if (mode === "finding") { typeReason("不能丢失"); fireEvent.click(screen.getByRole("button", { name: "接受" })); }
  else fireEvent.click(screen.getByRole("button", { name: "运行检查" }));
  await screen.findByText("尚未读取对象版本，请刷新并重新选择后提交");
  expect(api.novelContinuityRun).not.toHaveBeenCalled(); expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  if (mode === "finding") expect((await reason()).value).toBe("不能丢失");
});

it("同一轮重复点击只提交一次状态更新", async () => {
  let resolve!: (value: { ok: boolean }) => void;
  api.novelContinuityFindingUpdate.mockReturnValue(new Promise(done => { resolve = done; }));
  render(<ContinuityPanel {...props()} />); await reason(); typeReason("一次提交");
  const button = screen.getByRole("button", { name: "接受" });
  act(() => { fireEvent.click(button); fireEvent.click(button); });
  expect(api.novelContinuityFindingUpdate).toHaveBeenCalledTimes(1);
  await act(async () => { resolve({ ok: true }); });
});

it("项目 A-B-A 后旧写响应不会清空新原因或发出旧成功通知", async () => {
  let resolve!: (value: { ok: boolean }) => void; const p = props();
  api.novelContinuityFindingUpdate.mockReturnValue(new Promise(done => { resolve = done; }));
  const view = render(<ContinuityPanel {...p} />); await reason(); typeReason("旧会话原因");
  fireEvent.click(screen.getByRole("button", { name: "接受" }));
  view.rerender(<ContinuityPanel {...p} projectId="p2" />); view.rerender(<ContinuityPanel {...p} />);
  await reason(); typeReason("新会话原因"); await act(async () => { resolve({ ok: true }); });
  expect((await reason()).value).toBe("新会话原因"); expect(p.onNotice).not.toHaveBeenCalled();
});

it("刷新失败和切换条目不会静默丢弃原因草稿", async () => {
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding(), finding({ id: "f2", title: "另一条问题" })], 7));
  render(<ContinuityPanel {...props()} />); await reason(); typeReason("正在核对的原因");
  fireEvent.click(screen.getByRole("button", { name: "连续性问题 另一条问题" }));
  await screen.findByText("请先处理或放弃当前原因草稿。"); expect((await reason()).value).toBe("正在核对的原因");
  api.novelContinuitySnapshot.mockRejectedValue(new Error("读取失败")); publish("refresh-error");
  await screen.findByText("连续性数据刷新失败，正在显示上次加载的结果"); expect((await reason()).value).toBe("正在核对的原因");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "接受" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "接受" }));
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding(), finding({ id: "f2", title: "另一条问题" })], 8));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "接受" }).disabled).toBe(false));
  expect((await reason()).value).toBe("正在核对的原因");
});

it("核心重新读取中与失败后不能运行、预览删除或确认旧删除，恢复后继续显示历史", async () => {
  let finish!: (error: Error) => void;
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ status: "stale" })], 7));
  api.novelContinuityFindingDeletePreview.mockResolvedValue({ projectId: "p1", target: finding({ status: "stale" }), canDelete: true, previewHash: "checked", impact: { evidenceDeleted: 1, historyEntriesDeleted: 0 } });
  render(<ContinuityPanel {...props()} />); await reason();
  fireEvent.click(screen.getByRole("button", { name: "删除这条已处理问题" }));
  await screen.findByRole("dialog", { name: "删除这条连续性问题？" });
  api.novelContinuitySnapshot.mockReturnValueOnce(new Promise((_resolve, reject) => { finish = reject; }));
  publish("ongoing-core-refresh");
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "删除问题" }).disabled).toBe(true));
  await act(async () => { finish(new Error("CLI 变更后读取失败")); });
  await screen.findByText("连续性数据刷新失败，正在显示上次加载的结果");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "删除问题" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "删除问题" }));
  expect(api.novelContinuityFindingDelete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "运行检查" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "删除这条已处理问题" }).disabled).toBe(true);
  expect(api.novelContinuityRun).not.toHaveBeenCalled();
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ status: "stale" })], 8));
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "运行检查" }).disabled).toBe(false));
});
