/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { ContinuityReviewLink } from "./ContinuityReviewLink";
import { snapshotOf } from "./reviewCliFixtures";
import { reviewChapter, reviewFinding, reviewPreview, reviewRound, reviewSource } from "./continuityReviewFixtures";
import type { ContinuityReviewSource } from "./continuityReviewIpc";

const api = vi.hoisted(() => ({
  novelContinuityReviewPreview: vi.fn(), novelContinuityReviewConvert: vi.fn(), novelContinuityReviewSource: vi.fn(),
  novelReviewSnapshot: vi.fn(), novelReviewRoundSave: vi.fn(),
}));
vi.mock("./continuityReviewIpc", () => api);
vi.mock("./reviewIpc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

const props = () => ({ finding: reviewFinding, chapters: [reviewChapter], archived: false, busy: false, blocked: false,
  navigateTo: vi.fn(), onBusyChange: vi.fn() });
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelContinuityReviewSource.mockResolvedValue(null);
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([reviewRound], []));
  api.novelContinuityReviewPreview.mockResolvedValue(reviewPreview);
  api.novelContinuityReviewConvert.mockResolvedValue({ issueId: "actual-issue", created: true, linkId: "actual-link" });
  api.novelReviewRoundSave.mockResolvedValue(reviewRound);
});
afterEach(cleanup);

async function openPreview() {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  await waitFor(() => expect(button.disabled).toBe(false));
  fireEvent.click(button);
  return screen.findByRole("dialog", { name: "核对连续性转审校" });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it("先预览原证据和将创建的章节基线，明确确认后只转换一次并打开后端实际问题", async () => {
  const p = props();
  render(<ContinuityReviewLink {...p} />);
  const dialog = within(await openPreview());
  expect(dialog.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
  expect(dialog.getByText("关联章节：B 第一章")).toBeTruthy();
  expect(dialog.getByText(/确认后将为关联章节生成审校基线快照/)).toBeTruthy();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
  expect(dirtyModuleGuard()?.label()).toBe("连续性转审校确认");
  const confirm = dialog.getByRole("button", { name: "确认转为审校问题" });
  fireEvent.click(confirm); fireEvent.click(confirm);
  const open = await screen.findByRole("button", { name: "打开关联审校问题" });
  expect(api.novelContinuityReviewConvert).toHaveBeenCalledTimes(1);
  expect(api.novelContinuityReviewConvert).toHaveBeenCalledWith("p1", {
    findingId: "f1", reviewRoundId: "round-1", expectedFindingRevision: 7, expectedRoundRevision: 4, previewHash: "preview-hash", confirm: true,
  });
  expect(screen.queryByRole("button", { name: "预览转为审校问题" })).toBeNull();
  fireEvent.click(open);
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "actual-issue" });
  expect(p.onBusyChange).toHaveBeenLastCalledWith(false);
});

it("归档且轮次读取挂起时仍独立回查已关联问题与不可变证据", async () => {
  api.novelContinuityReviewSource.mockResolvedValue(reviewSource);
  api.novelReviewSnapshot.mockReturnValue(new Promise(() => {}));
  const p = props();
  render(<ContinuityReviewLink {...p} archived />);
  fireEvent.click(await screen.findByRole("button", { name: "打开关联审校问题" }));
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "issue-1" });
  expect(screen.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "预览转为审校问题" })).toBeNull();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("原问题失效仍保留凭证，不开放重复转换", async () => {
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, issueAvailable: false, reviewRoundAvailable: false });
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
  render(<ContinuityReviewLink {...props()} />);
  expect(await screen.findByText(/原审校问题或轮次已删除/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "打开关联审校问题" })).toBeNull();
  expect(screen.queryByRole("button", { name: "预览转为审校问题" })).toBeNull();
});

it("没有轮次可原位创建，失败保留名称，成功后选择新轮次并重新预览", async () => {
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
  api.novelReviewRoundSave.mockRejectedValueOnce(new Error("保存失败")).mockResolvedValueOnce(reviewRound);
  render(<ContinuityReviewLink {...props()} />);
  const create = await screen.findByRole<HTMLButtonElement>("button", { name: "新建审校轮次" });
  await waitFor(() => expect(create.disabled).toBe(false));
  fireEvent.click(create);
  const dialog = within(screen.getByRole("dialog", { name: "新建审校轮次" }));
  const name = dialog.getByRole<HTMLInputElement>("textbox", { name: "轮次名称" });
  fireEvent.change(name, { target: { value: "第一章复查" } });
  fireEvent.click(dialog.getByRole("button", { name: "创建并选中" }));
  expect(await dialog.findByRole("alert")).toBeTruthy();
  expect(name.value).toBe("第一章复查");
  fireEvent.click(dialog.getByRole("button", { name: "创建并选中" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("combobox", { name: "连续性目标审校轮次" }).textContent).toContain(reviewRound.name);
  await openPreview();
  expect(api.novelContinuityReviewPreview).toHaveBeenCalledWith("p1", "f1", "round-1");
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("预览阻止理由明确，不能确认不匹配的轮次", async () => {
  api.novelContinuityReviewPreview.mockResolvedValue({ ...reviewPreview, canConvert: false, blockedReason: "目标轮次不包含此章节" });
  render(<ContinuityReviewLink {...props()} />);
  const dialog = within(await openPreview());
  expect(dialog.getByText("目标轮次不包含此章节")).toBeTruthy();
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "确认转为审校问题" });
  expect(confirm.disabled).toBe(true);
  fireEvent.click(confirm);
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(dirtyModuleGuard()).toBeNull();
});

it("预览发现版本已变时不使用当前页旧证据确认", async () => {
  api.novelContinuityReviewPreview.mockResolvedValue({ ...reviewPreview, finding: { ...reviewPreview.finding, revision: 8 } });
  render(<ContinuityReviewLink {...props()} />);
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  await waitFor(() => expect(button.disabled).toBe(false)); fireEvent.click(button);
  expect(await screen.findByText(/连续性发现已更新/)).toBeTruthy();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("转换响应失败后重新核验已提交关联，不重复创建问题", async () => {
  api.novelContinuityReviewConvert.mockRejectedValueOnce(new Error("响应中断"));
  api.novelContinuityReviewSource.mockResolvedValueOnce(null).mockResolvedValueOnce(reviewSource);
  render(<ContinuityReviewLink {...props()} />);
  const dialog = within(await openPreview());
  fireEvent.click(dialog.getByRole("button", { name: "确认转为审校问题" }));
  expect(await screen.findByRole("button", { name: "打开关联审校问题" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "预览转为审校问题" })).toBeNull();
  expect(api.novelContinuityReviewConvert).toHaveBeenCalledTimes(1);
});

it("原关联核验失败时保留轮次但阻止转换，手动重读可恢复", async () => {
  api.novelContinuityReviewSource.mockRejectedValueOnce(new Error("来源不可读"));
  render(<ContinuityReviewLink {...props()} />);
  expect(await screen.findByText(/审校关联读取失败：来源不可读/)).toBeTruthy();
  const preview = screen.getByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  expect(preview.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新读取审校关联与轮次" }));
  await waitFor(() => expect(preview.disabled).toBe(false));
});

it("切换项目后丢弃旧来源响应，只能导航到新项目实际问题", async () => {
  const old = deferred<ContinuityReviewSource | null>();
  api.novelContinuityReviewSource.mockImplementation((projectId: string) => projectId === "p1" ? old.promise
    : Promise.resolve({ ...reviewSource, projectId: "p2", issueId: "new-issue", snapshot: { ...reviewSource.snapshot, finding: { ...reviewFinding, projectId: "p2" } } }));
  const p = props();
  const { rerender } = render(<ContinuityReviewLink {...p} />);
  rerender(<ContinuityReviewLink {...p} finding={{ ...reviewFinding, projectId: "p2" }} />);
  const open = await screen.findByRole("button", { name: "打开关联审校问题" });
  await act(async () => old.resolve(reviewSource));
  fireEvent.click(open);
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "new-issue" });
});

it("预览时已被另一入口转换，沿用实际关联而不再次确认创建", async () => {
  api.novelContinuityReviewPreview.mockResolvedValue({ ...reviewPreview, existing: reviewSource, canConvert: false });
  const p = props();
  render(<ContinuityReviewLink {...p} />);
  const preview = await screen.findByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  await waitFor(() => expect(preview.disabled).toBe(false)); fireEvent.click(preview);
  fireEvent.click(await screen.findByRole("button", { name: "打开关联审校问题" }));
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "issue-1" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("预览后项目归档，旧确认不再有写权限", async () => {
  const p = props();
  const { rerender } = render(<ContinuityReviewLink {...p} />);
  const dialog = within(await openPreview());
  rerender(<ContinuityReviewLink {...p} archived />);
  const confirm = dialog.getByRole<HTMLButtonElement>("button", { name: "确认转为审校问题" });
  expect(confirm.disabled).toBe(true); fireEvent.click(confirm);
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("Finding 换版后丢弃旧预览，旧证据不会重新弹出", async () => {
  const pending = deferred<typeof reviewPreview>();
  api.novelContinuityReviewPreview.mockReturnValueOnce(pending.promise);
  const p = props();
  const { rerender } = render(<ContinuityReviewLink {...p} />);
  const preview = await screen.findByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  await waitFor(() => expect(preview.disabled).toBe(false)); fireEvent.click(preview);
  rerender(<ContinuityReviewLink {...p} finding={{ ...reviewFinding, revision: 8 }} />);
  await act(async () => pending.resolve(reviewPreview));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("切项目后旧转换才完成，不把旧关联覆盖到新项目", async () => {
  const pending = deferred<{ issueId: string; created: boolean; linkId: string }>();
  api.novelContinuityReviewConvert.mockReturnValueOnce(pending.promise);
  const p = props();
  const { rerender } = render(<ContinuityReviewLink {...p} />);
  const dialog = within(await openPreview());
  fireEvent.click(dialog.getByRole("button", { name: "确认转为审校问题" }));
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, projectId: "p2", issueId: "new-issue", snapshot: { ...reviewSource.snapshot, finding: { ...reviewFinding, projectId: "p2" } } });
  rerender(<ContinuityReviewLink {...p} finding={{ ...reviewFinding, projectId: "p2" }} />);
  const open = await screen.findByRole("button", { name: "打开关联审校问题" });
  await act(async () => pending.resolve({ issueId: "old-issue", created: true, linkId: "old-link" }));
  fireEvent.click(open);
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "review", issueId: "new-issue" });
  expect(p.navigateTo).not.toHaveBeenCalledWith({ moduleId: "review", issueId: "old-issue" });
});

function publish(id: string, resourceKind: string) {
  act(() => useAgentOperationsStore.setState({ recent: [{ id, resourceKind, projectId: "p1", status: "committed" } as AgentOperation] }));
}

it("CLI 撤回原审校问题后自动移除跳转入口，保留原凭证并禁止再次转换", async () => {
  api.novelContinuityReviewSource.mockResolvedValue(reviewSource);
  const p = props();
  render(<ContinuityReviewLink {...p} />);
  await screen.findByRole("button", { name: "打开关联审校问题" });
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, issueAvailable: false });
  publish("issue-deleted", "novel.review_issue");
  await screen.findByText(/原审校问题或轮次已删除/);
  expect(screen.queryByRole("button", { name: "打开关联审校问题" })).toBeNull();
  expect(screen.queryByRole("button", { name: "预览转为审校问题" })).toBeNull();
  expect(screen.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
});

it("错项目的非空来源不是无关联，禁止继续转换", async () => {
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, projectId: "other" });
  render(<ContinuityReviewLink {...props()} />);
  await screen.findByText(/来源凭证与当前发现不一致/);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" }).disabled).toBe(true);
  expect(api.novelContinuityReviewPreview).not.toHaveBeenCalled();
});

it("CLI 关闭目标轮次后保留原确认并禁止改选到其他轮次", async () => {
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([reviewRound, { ...reviewRound, id: "another", name: "另一个轮次" }], []));
  render(<ContinuityReviewLink {...props()} />);
  const dialog = within(await openPreview());
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...reviewRound, id: "another", name: "另一个轮次" }], []));
  publish("round-closed", "novel.review_round");
  await dialog.findByText("轮次或关联已变化，请取消后重新核验。");
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "确认转为审校问题" }).disabled).toBe(true);
  expect(api.novelContinuityReviewConvert).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole("button", { name: "取消" }));
  expect(screen.getByText("原选轮次已不可用，请重新选择。")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" }).disabled).toBe(true);
});
