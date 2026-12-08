/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { ContinuityPanel } from "./ContinuityPanel";
import { finding, props, snapshot } from "./continuityCliFixtures";
import { latestObservation } from "./continuityObservationFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelContinuitySnapshot: vi.fn(),
  novelContinuityRun: vi.fn(), novelContinuityFindingUpdate: vi.fn(),
  novelContinuityFindingDelete: vi.fn(), novelContinuityFindingDeletePreview: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
vi.mock("./ContinuityReviewLink", () => ({ ContinuityReviewLink: () => <span>原关联审校问题</span> }));
vi.mock("./ContinuityObjectNavigation", () => ({
  ContinuityObjectNavigation: ({ children }: { children: ReactNode }) => <>{children}</>, ContinuityObjectLink: () => null,
}));

const fixed = finding({ status: "fixed", revision: 9, statusReason: "上次已补齐证据", latestObservation });
beforeEach(() => {
  vi.resetAllMocks();
  act(() => useAgentOperationsStore.setState({ recent: [] }));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([fixed]));
});
afterEach(cleanup);

async function openFixed() {
  fireEvent.click(await screen.findByRole("button", { name: "已修复" }));
  return screen.findByRole("heading", { name: fixed.title });
}

it.each([false, true])("已修复重复记录同时可由原筛选和再次检出入口打开，归档=%s", async archived => {
  render(<ContinuityPanel {...props({ archived })} />);
  const repeatedFilter = await screen.findByRole("button", { name: "再次检出" });
  expect(screen.queryByRole("button", { name: `连续性问题 ${fixed.title}` })).toBeNull();
  fireEvent.click(repeatedFilter);
  expect(await screen.findByRole("button", { name: `连续性问题 ${fixed.title}` })).toBeTruthy();
  expect(await screen.findByRole("heading", { name: fixed.title })).toBeTruthy();
  expect(within(screen.getByRole("region", { name: "处理与记录" })).getByText("已修复")).toBeTruthy();
  await openFixed();
  expect(screen.getByRole("button", { name: `连续性问题 ${fixed.title}` })).toBeTruthy();
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
});

it("再次发现只提示而不改人工状态，作者填原因后才携带原版本显式重开", async () => {
  const p = props();
  render(<ContinuityPanel {...p} />);
  await openFixed();
  expect(screen.getByText("再次发现已处理的问题")).toBeTruthy();
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  expect(screen.getByText("原关联审校问题")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新打开" }));
  expect((await screen.findByRole("alert")).textContent).toContain("请填写处理原因");
  const reason = screen.getByLabelText<HTMLTextAreaElement>(/处理原因/);
  expect(document.activeElement).toBe(reason);
  expect(reason.getAttribute("aria-invalid")).toBe("true");
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  fireEvent.change(reason, { target: { value: " 本轮仍有位置冲突，重新核对 " } });
  api.novelContinuityFindingUpdate.mockImplementation(async () => {
    api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ ...fixed, revision: 10, status: "new", statusReason: "本轮仍有位置冲突，重新核对",
      history: [...fixed.history, { id: "reopened", projectId: "p1", findingId: "f1", fromStatus: "fixed", toStatus: "new", reason: "本轮仍有位置冲突，重新核对", changedAt: latestObservation.createdAt }] })]));
    return { ok: true };
  });
  fireEvent.click(screen.getByRole("button", { name: "重新打开" }));
  await waitFor(() => expect(api.novelContinuityFindingUpdate).toHaveBeenCalledWith("p1", "f1", "new", "本轮仍有位置冲突，重新核对", 9));
  await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("ok", "已更新为「待处理」。"));
  expect(within(screen.getByRole("region", { name: "状态历史" })).getByText("已修复 → 待处理")).toBeTruthy();
  expect(screen.getByText("原关联审校问题")).toBeTruthy();
});

it("重开失败保留原因与已修复状态，并提供明确错误反馈", async () => {
  api.novelContinuityFindingUpdate.mockRejectedValue(new Error("问题版本已变化，请刷新后核对"));
  render(<ContinuityPanel {...props()} />);
  await openFixed();
  fireEvent.change(screen.getByLabelText(/处理原因/), { target: { value: "需要继续核对" } });
  fireEvent.click(screen.getByRole("button", { name: "重新打开" }));
  await screen.findByText(/问题版本已变化，请刷新后核对/);
  expect(screen.getByLabelText<HTMLTextAreaElement>(/处理原因/).value).toBe("需要继续核对");
  expect(screen.getByText(/当前人工状态：已修复/)).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "重新打开" }).disabled).toBe(false);
});

it("归档时可读复查摘要，不能填写原因或重开", async () => {
  render(<ContinuityPanel {...props({ archived: true })} />);
  await openFixed();
  expect(screen.getByText("再次发现已处理的问题")).toBeTruthy();
  expect(screen.getByText(/项目已归档，连续性问题只读/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新打开" })).toBeNull();
  expect(screen.queryByLabelText(/处理原因/)).toBeNull();
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
});
