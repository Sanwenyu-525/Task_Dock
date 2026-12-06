/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeNavigationRequest } from "../types";
import { issue, props, round, snapshotOf } from "./reviewCliFixtures";
import type { NovelReviewSnapshot } from "./revisionsReview";

const api = vi.hoisted(() => ({
  novelReviewSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(), novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueSave: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewDeletePreview: vi.fn(),
  novelReviewIssueDelete: vi.fn(), novelReviewRoundDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);

import { ReviewPanel } from "./ReviewPanel";

function request(issueId = "issue-2", createdAt = Date.now()): CreativeNavigationRequest {
  return { id: "review-nav-1", createdAt, target: { moduleId: "review", issueId } };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf(
    [round, { ...round, id: "round-2", name: "第二轮校对", roundNo: 2 }],
    [issue(), issue({ id: "issue-2", roundId: "round-2", title: "第二轮已修复问题", status: "fixed", description: "目标问题详情" })],
  ));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelManuscriptRevisionList.mockResolvedValue({ revisions: [] });
});
afterEach(cleanup);

describe("审校问题一次性定位", () => {
  it("等待快照后选中指定轮次的问题，并显示默认筛选隐藏的已修复问题", async () => {
    let resolve!: (value: NovelReviewSnapshot) => void;
    const snapshot = await api.novelReviewSnapshot();
    api.novelReviewSnapshot.mockReturnValueOnce(new Promise<NovelReviewSnapshot>((done) => { resolve = done; }));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    const view = render(<ReviewPanel {...p} />);
    expect(p.onNavigationConsumed).not.toHaveBeenCalled();
    await act(async () => resolve(snapshot));
    expect(await screen.findByText("目标问题详情")).toBeTruthy();
    expect(screen.getByRole("button", { name: "审校问题 第二轮已修复问题" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "编辑问题" })).toBeNull();
    expect(p.onNavigationConsumed).toHaveBeenCalledWith("review-nav-1");
    view.rerender(<ReviewPanel {...p} />);
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("目标被删除时提示并消费请求，不按标题或首条猜测目标", async () => {
    const p = props({ navigationRequest: request("deleted"), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("目标问题详情")).toBeNull();
  });

  it("问题存在但所属轮次缺失时不定位", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ id: "issue-2", roundId: "deleted-round" })]));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("过期请求在读取尚未完成时直接丢弃", async () => {
    api.novelReviewSnapshot.mockReturnValue(new Promise(() => {}));
    const p = props({ navigationRequest: request("issue-2", Date.now() - 20_000), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已过期")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("目标问题详情")).toBeNull();
  });

  it("其他项目的同 ID 问题不能成为定位目标", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ id: "issue-2", projectId: "p2" })]));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("新定位请求不关闭或覆盖已打开的审校草稿", async () => {
    const p = props({ onNavigationConsumed: vi.fn() });
    const view = render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    fireEvent.change(screen.getByLabelText("问题标题"), { target: { value: "正在编辑的草稿" } });
    view.rerender(<ReviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("草稿已保留")));
    expect((screen.getByLabelText("问题标题") as HTMLInputElement).value).toBe("正在编辑的草稿");
    expect(screen.queryByText("目标问题详情")).toBeNull();
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });
});
