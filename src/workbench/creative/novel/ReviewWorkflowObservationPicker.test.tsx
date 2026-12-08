/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReviewIssueWorkflow } from "./ReviewIssueWorkflow";
import { ReviewWorkflowObservationPicker } from "./ReviewWorkflowObservationPicker";
import { observation, observationPage } from "./continuityObservationFixtures";
import { reviewSource } from "./continuityReviewFixtures";
import { issue } from "./reviewCliFixtures";
import { workflowEntry, workflowResult, workflowSnapshot } from "./reviewWorkflowFixtures";
import type { NovelContinuityObservationPage } from "./continuity";
import type { ReviewWorkflowContinuityObservation, ReviewWorkflowSnapshot } from "./reviewWorkflowIpc";

const api = vi.hoisted(() => ({ novelContinuityReviewSource: vi.fn(), novelContinuityObservationsList: vi.fn(),
  novelReviewWorkflowSnapshot: vi.fn(), novelReviewWorkflowReview: vi.fn() }));
vi.mock("./continuityReviewIpc", () => api);
vi.mock("./continuityIpc", () => api);
vi.mock("./reviewWorkflowIpc", () => api);
let current: ReviewWorkflowSnapshot;
const receipt: ReviewWorkflowContinuityObservation = {
  observationId: "observation-2", findingId: "f1", runId: "run-2", baselineId: "baseline-2", sequence: 2,
  outcome: "matched", coverage: "structured_rules", ruleId: "rule-1", ruleVersion: 1,
  ruleTitle: "引用章前后矛盾", createdAt: "2026-12-08T12:00:00Z", createdBy: "user",
};
const workflowProps = () => ({ projectId: "p1", issue: issue({ status: "in_progress", sourceDetail: "连续性发现：f1" }), archived: false, blocked: false });
const pickerProps = () => ({ projectId: "p1", issueId: "issue-1", hasSourceMarker: true, value: "", disabled: false, onChange: vi.fn() });
beforeEach(() => {
  vi.resetAllMocks();
  current = workflowSnapshot({ issueStatus: "in_progress", currentCycleNo: 1, activeCycleNo: 1, verificationState: "in_progress" });
  api.novelReviewWorkflowSnapshot.mockImplementation(async () => current);
  api.novelContinuityReviewSource.mockResolvedValue(reviewSource);
  api.novelContinuityObservationsList.mockResolvedValue(observationPage([observation()]));
  api.novelReviewWorkflowReview.mockImplementation(async (_project, input) => {
    const kind = input.outcome === "passed" ? "manual_review_passed" : "manual_review_failed";
    const entry = workflowEntry(kind, { reason: input.conclusion,
      context: { ...workflowEntry(kind).context, continuityObservation: input.observationId ? receipt : null } });
    current = { ...current, issueRevision: 2, issueStatus: entry.toStatus, verificationState: input.outcome, entries: [entry] };
    return { ...workflowResult(kind, 2), context: entry.context };
  });
});
afterEach(cleanup);

async function openReview() {
  const button = await screen.findByRole<HTMLButtonElement>("button", { name: "记录复核" });
  await waitFor(() => expect(button.disabled).toBe(false)); fireEvent.click(button);
  return within(screen.getByRole("dialog", { name: "记录人工复核" }));
}
async function select(name: string, label: string | RegExp) {
  fireEvent.click(screen.getByRole("combobox", { name }));
  fireEvent.click(await screen.findByRole("option", { name: label }));
}

it("人工结论引用同一发现的一次实际规则复查，独立确认通过并稳定回读当次运行", async () => {
  const p = workflowProps(); render(<ReviewIssueWorkflow {...p} />);
  const dialog = await openReview();
  const picker = await screen.findByRole<HTMLButtonElement>("combobox", { name: "关联连续性复查（选填）" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  expect(picker.textContent).toContain("仅记录人工复核，不关联规则复查");
  await select("关联连续性复查（选填）", /第 2 次 · 发现问题/);
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("run-2");
  expect(dialog.getByRole("combobox", { name: "复核结果" }).textContent).toContain("请选择复核结果");
  await select("复核结果", "通过并关闭问题");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "规则仍命中，人工核对这是有意的时间倒叙" } });
  fireEvent.click(dialog.getByRole("button", { name: "确认通过并关闭" }));
  const saved = await screen.findByRole("region", { name: "本次人工结论引用的规则复查" });
  expect(saved.textContent).toContain("第 2 次 · 发现问题");
  expect(saved.textContent).toContain("运行：run-2 · 记录：observation-2");
  expect(api.novelReviewWorkflowReview).toHaveBeenCalledWith("p1", expect.objectContaining({
    observationId: "observation-2", outcome: "passed", conclusion: "规则仍命中，人工核对这是有意的时间倒叙",
  }));
  expect(api.novelContinuityObservationsList).toHaveBeenCalledWith({ projectId: "p1", findingId: "f1" });
  api.novelContinuityObservationsList.mockResolvedValue(observationPage([observation({ id: "observation-3", runId: "run-3", outcome: "not_matched" })]));
  fireEvent.click(screen.getByRole("button", { name: "重新读取修订记录" }));
  await waitFor(() => expect(api.novelReviewWorkflowSnapshot).toHaveBeenCalledTimes(3));
  expect(saved.textContent).toContain("运行：run-2 · 记录：observation-2");
  expect(saved.textContent).not.toContain("run-3");
});

it("分页引用较早真实结果并排除 AI 建议，不把当前复查替换为旧人工结论", async () => {
  const ai = observation({ id: "ai", baseline: { ...observation().baseline, coverage: "ai_suggestion" } });
  api.novelContinuityObservationsList.mockResolvedValueOnce(observationPage([ai], { total: 2, hasMore: true }))
    .mockResolvedValueOnce(observationPage([observation({ id: "old", sequence: 1, runId: "old-run", outcome: "not_matched" })], { total: 2, offset: 1 }));
  const p = pickerProps(); render(<ReviewWorkflowObservationPicker {...p} />);
  const more = await screen.findByRole<HTMLButtonElement>("button", { name: "加载更早的复查记录" });
  await waitFor(() => expect(more.disabled).toBe(false)); fireEvent.click(more);
  await screen.findByText("已加载 2 / 共 2 次检查记录，其中 1 次为结构规则检查。");
  fireEvent.click(screen.getByRole("combobox", { name: "关联连续性复查（选填）" }));
  expect(screen.getAllByRole("option")).toHaveLength(2);
  fireEvent.click(screen.getByRole("option", { name: /第 1 次 · 未再发现/ }));
  expect(p.onChange).toHaveBeenCalledWith("old");
  expect(api.novelContinuityObservationsList).toHaveBeenLastCalledWith({ projectId: "p1", findingId: "f1", offset: 1 });
});

it("读取失败和重试保留人工草稿，未关联仍能保存纯人工复核", async () => {
  api.novelContinuityObservationsList.mockRejectedValueOnce(new Error("暂时无法读取"));
  render(<ReviewIssueWorkflow {...workflowProps()} />);
  const dialog = await openReview();
  await screen.findByRole("alert");
  await select("复核结果", "未通过，继续修订");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "已核对原文，仍需补充交代" } });
  fireEvent.click(dialog.getByRole("button", { name: "重新读取连续性复查" }));
  await screen.findByText("已加载 1 / 共 1 次检查记录，其中 1 次为结构规则检查。");
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "人工复核结论" }).value).toBe("已核对原文，仍需补充交代");
  fireEvent.click(dialog.getByRole("button", { name: "保存未通过结论" }));
  await screen.findByText("人工复核未通过");
  expect(api.novelReviewWorkflowReview.mock.calls[0][1]).not.toHaveProperty("observationId");
  expect(screen.queryByRole("region", { name: "本次人工结论引用的规则复查" })).toBeNull();
});

it("先选第二页旧记录，刷新后新记录晚到仍展示原凭证，并按原 ID 保存", async () => {
  let resolve!: (page: NovelContinuityObservationPage) => void;
  api.novelContinuityObservationsList
    .mockResolvedValueOnce(observationPage([observation({ id: "observation-3", sequence: 3, runId: "run-3" })], { total: 2, hasMore: true }))
    .mockResolvedValueOnce(observationPage([observation()], { total: 2, offset: 1 }))
    .mockReturnValueOnce(new Promise(done => { resolve = done; }));
  render(<ReviewIssueWorkflow {...workflowProps()} />);
  const dialog = await openReview();
  const more = await screen.findByRole<HTMLButtonElement>("button", { name: "加载更早的复查记录" });
  await waitFor(() => expect(more.disabled).toBe(false)); fireEvent.click(more);
  await screen.findByText("已加载 2 / 共 2 次检查记录，其中 2 次为结构规则检查。");
  await select("关联连续性复查（选填）", /第 2 次 · 发现问题/);
  await select("复核结果", "通过并关闭问题");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "引用已选旧记录作为这次人工判断依据" } });
  fireEvent.click(dialog.getByRole("button", { name: "重新读取连续性复查" }));
  await waitFor(() => expect(api.novelContinuityObservationsList).toHaveBeenCalledTimes(3));
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("运行：run-2");
  await act(async () => resolve(observationPage([observation({ id: "observation-4", sequence: 4, runId: "run-4", outcome: "not_matched" })], { total: 3, hasMore: true })));
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("记录：observation-2");
  expect(screen.getByRole("combobox", { name: "关联连续性复查（选填）" }).textContent).toContain("第 2 次 · 发现问题");
  expect(screen.getByText("已选记录来自此前加载的页面，刷新列表不会替换此引用。")).toBeTruthy();
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "人工复核结论" }).value).toBe("引用已选旧记录作为这次人工判断依据");
  fireEvent.click(dialog.getByRole("button", { name: "确认通过并关闭" }));
  const saved = await screen.findByRole("region", { name: "本次人工结论引用的规则复查" });
  expect(saved.textContent).toContain("运行：run-2 · 记录：observation-2");
  expect(api.novelReviewWorkflowReview).toHaveBeenCalledWith("p1", expect.objectContaining({ observationId: "observation-2" }));
});

it("已选引用遇刷新失败或来源不可用仍保留，必须由作者主动取消后才保存纯人工结论", async () => {
  render(<ReviewIssueWorkflow {...workflowProps()} />);
  const dialog = await openReview();
  const picker = await screen.findByRole<HTMLButtonElement>("combobox", { name: "关联连续性复查（选填）" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  await select("关联连续性复查（选填）", /第 2 次 · 发现问题/);
  await select("复核结果", "未通过，继续修订");
  fireEvent.change(dialog.getByRole("textbox", { name: "人工复核结论" }), { target: { value: "保留已核对的当次依据" } });
  api.novelContinuityObservationsList.mockRejectedValueOnce(new Error("读取中断"));
  fireEvent.click(dialog.getByRole("button", { name: "重新读取连续性复查" }));
  expect((await screen.findByRole("alert")).textContent).toContain("已选引用仍保留，保存时会核验其真实关联");
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("记录：observation-2");
  api.novelContinuityReviewSource.mockResolvedValueOnce(null);
  fireEvent.click(dialog.getByRole("button", { name: "重新读取连续性复查" }));
  await screen.findByText("当前无法核验连续性来源，已选引用仍保留。请重试读取，或主动取消引用后仅记录人工复核。");
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("运行：run-2");
  fireEvent.click(dialog.getByRole("button", { name: "取消规则复查引用" }));
  expect(screen.queryByLabelText("选中的规则复查")).toBeNull();
  expect(dialog.getByRole<HTMLTextAreaElement>("textbox", { name: "人工复核结论" }).value).toBe("保留已核对的当次依据");
  fireEvent.click(dialog.getByRole("button", { name: "保存未通过结论" }));
  await screen.findByText("人工复核未通过");
  expect(api.novelReviewWorkflowReview.mock.calls[0][1]).not.toHaveProperty("observationId");
});

it("已核对快照不能被带入另一个项目或问题的选择器", async () => {
  const p = pickerProps(); const view = render(<ReviewWorkflowObservationPicker {...p} />);
  const picker = await screen.findByRole<HTMLButtonElement>("combobox", { name: "关联连续性复查（选填）" });
  await waitFor(() => expect(picker.disabled).toBe(false));
  await select("关联连续性复查（选填）", /第 2 次 · 发现问题/);
  view.rerender(<ReviewWorkflowObservationPicker {...p} value="observation-2" />);
  expect(screen.getByLabelText("选中的规则复查").textContent).toContain("run-2");
  api.novelContinuityReviewSource.mockResolvedValueOnce({ ...reviewSource, projectId: "p2", issueId: "i2", findingId: "f2" });
  api.novelContinuityObservationsList.mockResolvedValueOnce(observationPage([]));
  view.rerender(<ReviewWorkflowObservationPicker {...p} projectId="p2" issueId="i2" value="" />);
  await screen.findByText("已加载记录中尚无可引用的结构规则复查；AI 建议不作为规则复查凭证。");
  expect(screen.queryByLabelText("选中的规则复查")).toBeNull();
  expect(screen.queryByText(/run-2/)).toBeNull();
});

it("来源说明可编辑，真实关联仍可读取；普通无来源问题保持原有人工流程", async () => {
  const p = pickerProps();
  const view = render(<ReviewWorkflowObservationPicker {...p} hasSourceMarker={false} />);
  await screen.findByRole("combobox", { name: "关联连续性复查（选填）" });
  view.unmount();
  api.novelContinuityReviewSource.mockResolvedValueOnce(null);
  render(<ReviewIssueWorkflow {...workflowProps()} issue={issue({ status: "in_progress", sourceDetail: "作者记录" })} />);
  const dialog = await openReview();
  await waitFor(() => expect(api.novelContinuityReviewSource).toHaveBeenCalledTimes(2));
  expect(dialog.queryByRole("combobox", { name: "关联连续性复查（选填）" })).toBeNull();
});

it("跨问题和项目拒绝错误记录，过期请求不会污染当前候选", async () => {
  let resolve!: (page: NovelContinuityObservationPage) => void;
  api.novelContinuityObservationsList.mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce(observationPage([observation({ projectId: "p2", findingId: "f2", id: "p2-observation" })]));
  api.novelContinuityReviewSource.mockResolvedValueOnce(reviewSource)
    .mockResolvedValueOnce({ ...reviewSource, projectId: "p2", issueId: "i2", findingId: "f2" });
  const p = pickerProps(); const view = render(<ReviewWorkflowObservationPicker {...p} />);
  await waitFor(() => expect(api.novelContinuityObservationsList).toHaveBeenCalledTimes(1));
  view.rerender(<ReviewWorkflowObservationPicker {...p} projectId="p2" issueId="i2" />);
  await screen.findByText("已加载 1 / 共 1 次检查记录，其中 1 次为结构规则检查。");
  await act(async () => resolve(observationPage([observation()])));
  await select("关联连续性复查（选填）", /第 2 次 · 发现问题/);
  expect(p.onChange).toHaveBeenCalledWith("p2-observation");
  view.unmount();
  api.novelContinuityReviewSource.mockResolvedValueOnce(reviewSource);
  api.novelContinuityObservationsList.mockResolvedValueOnce(observationPage([observation({ findingId: "unrelated" })]));
  render(<ReviewWorkflowObservationPicker {...p} />);
  expect((await screen.findByRole("alert")).textContent).toContain("复查记录与当前问题不匹配");
  expect(screen.queryByText("已加载 1 / 共 1 次检查记录，其中 1 次为结构规则检查。")).toBeNull();
});
