/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { AgentOperation } from "../../../lib/bridge";
import { ReviewIssueDetail } from "./ReviewIssueDetail";
import { issue } from "./reviewCliFixtures";
import { reviewSource } from "./continuityReviewFixtures";
import type { ContinuityReviewSource } from "./continuityReviewIpc";

const api = vi.hoisted(() => ({ novelContinuityReviewSource: vi.fn(), novelBetaReadIssueSource: vi.fn() }));
vi.mock("./continuityReviewIpc", () => api);
vi.mock("./betaReadIpc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
const props = () => ({ projectId: "p1", issue: issue({ sourceDetail: "连续性发现：f1" }), history: [],
  hasManuscriptChapter: true, reveal: false, onRevealed: vi.fn(), navigateTo: vi.fn() });
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelContinuityReviewSource.mockResolvedValue(reviewSource);
  api.novelBetaReadIssueSource.mockResolvedValue(null);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("在真实审校详情展示不可变来源，来源说明已编辑仍能精确返回原发现", async () => {
  const consoleError = vi.spyOn(console, "error");
  const p = props();
  render(<ReviewIssueDetail {...p} issue={issue({ sourceDetail: "作者已编辑来源说明" })} />);
  const receipt = await screen.findByRole("region", { name: "连续性发现来源凭证" });
  expect(receipt.textContent).toContain("灯一直是暖黄色，下一刻却变成冷白。");
  expect(receipt.textContent).toContain("转换时状态历史（1）");
  fireEvent.click(screen.getByRole("button", { name: "返回原连续性发现" }));
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "continuity", findingId: "f1" });
  expect(api.novelContinuityReviewSource).toHaveBeenCalledWith("p1", { issueId: "issue-1" });
  expect(consoleError).not.toHaveBeenCalled();
});

it("原发现删除后保留原证据和历史，隐藏不可用的回跳入口", async () => {
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, findingAvailable: false });
  render(<ReviewIssueDetail {...props()} />);
  expect(await screen.findByText("原连续性发现已删除，转换时的证据与状态历史仍保留。")).toBeTruthy();
  expect(screen.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
  expect(screen.getByText("转换时状态历史（1）")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "返回原连续性发现" })).toBeNull();
});

it("来源核验失败不覆盖问题正文，重试成功后才出现回跳", async () => {
  api.novelContinuityReviewSource.mockRejectedValueOnce(new Error("暂时不可读"));
  render(<ReviewIssueDetail {...props()} />);
  expect(await screen.findByText("连续性来源读取失败：暂时不可读")).toBeTruthy();
  expect(screen.getByText("前文暖黄，后文冷白")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "返回原连续性发现" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取连续性来源" }));
  expect(await screen.findByRole("button", { name: "返回原连续性发现" })).toBeTruthy();
});

it("没有真实关联时不依赖来源标记伪造凭证，普通问题查询失败保持安静", async () => {
  api.novelContinuityReviewSource.mockResolvedValueOnce(null);
  const p = props();
  const { rerender } = render(<ReviewIssueDetail {...p} />);
  expect(await screen.findByText("未找到可核验的连续性来源，原问题说明仍保留。")).toBeTruthy();
  api.novelContinuityReviewSource.mockRejectedValueOnce(new Error("无可用接口"));
  rerender(<ReviewIssueDetail {...p} issue={issue({ id: "manual", sourceDetail: "作者记录" })} />);
  await waitFor(() => expect(api.novelContinuityReviewSource).toHaveBeenCalledTimes(2));
  expect(screen.queryByRole("region", { name: "连续性发现来源凭证" })).toBeNull();
  expect(screen.queryByText(/连续性来源读取失败/)).toBeNull();
  expect(screen.getByText("前文暖黄，后文冷白")).toBeTruthy();
});

it("快切问题及项目后晚到的来源不污染当前详情", async () => {
  let resolve!: (value: ContinuityReviewSource | null) => void;
  api.novelContinuityReviewSource.mockReturnValueOnce(new Promise(done => { resolve = done; }))
    .mockResolvedValueOnce({ ...reviewSource, projectId: "p2", issueId: "new-issue", findingId: "new-finding", snapshot: { ...reviewSource.snapshot, finding: { ...reviewSource.snapshot.finding, projectId: "p2", id: "new-finding" } } });
  const p = props();
  const { rerender } = render(<ReviewIssueDetail {...p} />);
  rerender(<ReviewIssueDetail {...p} projectId="p2" issue={issue({ id: "new-issue", projectId: "p2", sourceDetail: "连续性发现：new-finding" })} />);
  const back = await screen.findByRole("button", { name: "返回原连续性发现" });
  await act(async () => resolve(reviewSource));
  fireEvent.click(back);
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "continuity", findingId: "new-finding" });
});

it("CLI 删除原发现后自动保留来源证据并收起回跳，不需要重新打开审校问题", async () => {
  render(<ReviewIssueDetail {...props()} />);
  await screen.findByRole("button", { name: "返回原连续性发现" });
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, findingAvailable: false });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "deleted-finding", resourceKind: "novel.continuity_finding", projectId: "p1", status: "committed" } as AgentOperation] }));
  await screen.findByText("原连续性发现已删除，转换时的证据与状态历史仍保留。");
  expect(screen.queryByRole("button", { name: "返回原连续性发现" })).toBeNull();
  expect(screen.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
});

it("外部刷新错源或失败时保留上次历史凭证，但不能回跳到未核实的目标", async () => {
  render(<ReviewIssueDetail {...props()} />);
  await screen.findByRole("button", { name: "返回原连续性发现" });
  api.novelContinuityReviewSource.mockResolvedValue({ ...reviewSource, snapshot: { ...reviewSource.snapshot, finding: { ...reviewSource.snapshot.finding, projectId: "other" } } });
  act(() => useAgentOperationsStore.setState({ recent: [{ id: "wrong-finding", resourceKind: "novel.continuity_finding", projectId: "p1", status: "committed" } as AgentOperation] }));
  await screen.findByText(/连续性来源读取失败：来源凭证与当前审校问题不一致/);
  expect(screen.queryByRole("button", { name: "返回原连续性发现" })).toBeNull();
  expect(screen.getByText("灯一直是暖黄色，下一刻却变成冷白。")).toBeTruthy();
});
