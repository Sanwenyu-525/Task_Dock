/** @vitest-environment jsdom */
import { useCallback, useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import type { CreativeNavigationRequest, CreativeNavigationTarget } from "../types";
import { ContinuityPanel } from "./ContinuityPanel";
import { ReviewPanel } from "./ReviewPanel";
import { finding, props, snapshot } from "./continuityCliFixtures";
import { issue, snapshotOf } from "./reviewCliFixtures";
import { reviewChapter, reviewFinding, reviewPreview, reviewRound, reviewSource } from "./continuityReviewFixtures";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(),
  novelStoryThreadSnapshot: vi.fn(), novelWorldviewGet: vi.fn(), novelContinuitySnapshot: vi.fn(), novelContinuityRun: vi.fn(),
  novelContinuityFindingUpdate: vi.fn(), novelContinuityFindingDelete: vi.fn(), novelContinuityFindingDeletePreview: vi.fn(),
  novelReviewSnapshot: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewRoundDelete: vi.fn(), novelReviewIssueSave: vi.fn(),
  novelReviewIssueDelete: vi.fn(), novelReviewDeletePreview: vi.fn(), novelManuscriptRevisionList: vi.fn(),
  novelContinuityReviewPreview: vi.fn(), novelContinuityReviewConvert: vi.fn(), novelContinuityReviewSource: vi.fn(), novelBetaReadIssueSource: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("./reviewIpc", () => api);
vi.mock("./continuityReviewIpc", () => api);
vi.mock("./betaReadIpc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));

let converted = false;
beforeEach(() => {
  vi.resetAllMocks(); converted = false; useAgentOperationsStore.setState({ recent: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [reviewChapter] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [], eventLinks: [] });
  api.novelStoryThreadSnapshot.mockResolvedValue({ threads: [], links: [], statusHistory: [], warnings: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([reviewFinding, finding({ id: "f2", title: "另一条发现" })], 1));
  api.novelContinuityReviewPreview.mockResolvedValue(reviewPreview);
  api.novelContinuityReviewSource.mockImplementation(async () => converted ? reviewSource : null);
  api.novelReviewSnapshot.mockImplementation(async () => snapshotOf([reviewRound], converted
    ? [issue({ title: "已转换的实际问题", source: "rule", sourceDetail: "连续性发现：f1" })] : []));
  api.novelManuscriptRevisionList.mockResolvedValue({ revisions: [] });
  api.novelBetaReadIssueSource.mockResolvedValue(null);
});
afterEach(cleanup);

it("从真实连续性页面预览并转换，经实际审校详情回到同一 Finding，转换在途进入既有离开守卫", async () => {
  let finish!: () => void;
  api.novelContinuityReviewConvert.mockImplementation(() => new Promise<void>(done => { finish = done; }).then(() => {
    converted = true;
    return { issueId: "issue-1", linkId: "link-1", created: true };
  }));
  const base = props();
  const consumed = vi.fn();
  function Flow() {
    const [view, setView] = useState<"continuity" | "review">("continuity");
    const [request, setRequest] = useState<CreativeNavigationRequest | undefined>();
    const sequence = useRef(0);
    const navigateTo = useCallback((target: CreativeNavigationTarget) => {
      setRequest({ id: `flow-${++sequence.current}`, target, createdAt: Date.now() });
      setView(target.moduleId === "review" ? "review" : "continuity");
    }, []);
    const shared = { ...base, navigateTo, navigationRequest: request, onNavigationConsumed: consumed };
    return view === "continuity" ? <ContinuityPanel {...shared} /> : <ReviewPanel {...shared} />;
  }
  render(<Flow />);
  const preview = await screen.findByRole<HTMLButtonElement>("button", { name: "预览转为审校问题" });
  await waitFor(() => expect(preview.disabled).toBe(false));
  fireEvent.click(preview);
  const dialog = within(await screen.findByRole("dialog", { name: "核对连续性转审校" }));
  fireEvent.click(dialog.getByRole("button", { name: "确认转为审校问题" }));
  expect(dirtyModuleGuard()?.isDirty()).toBe(true);
  expect(dialog.getByRole<HTMLButtonElement>("button", { name: "正在转换…" }).disabled).toBe(true);
  await act(async () => finish());
  fireEvent.click(await screen.findByRole("button", { name: "打开关联审校问题" }));
  expect(await screen.findByRole("heading", { name: "已转换的实际问题" })).toBeTruthy();
  expect(await screen.findByRole("region", { name: "连续性发现来源凭证" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "返回原连续性发现" }));
  const heading = await screen.findByRole("heading", { name: reviewFinding.title });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(screen.getByRole("button", { name: `连续性问题 ${reviewFinding.title}` }).getAttribute("aria-current")).toBe("true");
  expect(api.novelContinuityReviewConvert).toHaveBeenCalledTimes(1);
  expect(api.novelContinuityFindingUpdate).not.toHaveBeenCalled();
  expect(consumed).toHaveBeenCalledWith("flow-1");
  expect(consumed).toHaveBeenCalledWith("flow-2");
});
