/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildFeatureReviewRef, BuildFeatureReviews as Page } from "../../../lib/developmentLifecycleDelivery";

const api = vi.hoisted(() => ({ queryLifecycleBuildReviews: vi.fn() }));
vi.mock("../../../lib/developmentLifecycleDelivery", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../lib/developmentLifecycleDelivery")>(),
  queryLifecycleBuildReviews: api.queryLifecycleBuildReviews,
}));
import { BuildFeatureReviews } from "./BuildFeatureReviews";

function row(patch: Partial<BuildFeatureReviewRef> = {}): BuildFeatureReviewRef {
  return {
    ref: { workspaceProjectId: "p", kind: "feature", id: "f1", planningProjectId: "current" },
    title: "预览功能", featureRevision: 3, currentRevision: 3, reviewId: "r1",
    reviewedAt: "2026-12-12T02:00:00Z", actor: "human", verdict: "pass",
    artifactName: "app.exe", runId: "run-1", buildLinkId: "d1", reviewCount: 1,
    revisionMatches: true, criteriaMatches: true, ...patch,
  };
}

function page(patch: Partial<Page> = {}): Page {
  return { reviews: [row()], truncated: false, unreadable: false, ...patch };
}

const base = { workspaceProjectId: "p", devProjectId: "main", buildId: "b1" };

beforeEach(() => {
  vi.clearAllMocks();
  api.queryLifecycleBuildReviews.mockResolvedValue(page());
});
afterEach(cleanup);

describe("构建引用的功能验收", () => {
  it("列出记录时点的判定与版本，点击交给壳层定位该功能", async () => {
    const onOpenFeature = vi.fn();
    const user = userEvent.setup();
    render(<BuildFeatureReviews {...base} onOpenFeature={onOpenFeature} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    expect(api.queryLifecycleBuildReviews).toHaveBeenCalledWith("p", "main", "b1");
    expect(within(region).getByText("预览功能")).toBeTruthy();
    expect(within(region).getByText("通过")).toBeTruthy();
    const detail = within(region).getByText(/记录版本 r3 · 当前 r3/).textContent ?? "";
    expect(detail).toContain("app.exe");
    await user.click(within(region).getByRole("button", { name: "在质量与验收中核对：预览功能" }));
    expect(onOpenFeature).toHaveBeenCalledWith(row().ref);
  });

  it("反查响应中的其他项目、非功能或无计划引用不允许跨域跳转", async () => {
    const onOpenFeature = vi.fn();
    api.queryLifecycleBuildReviews.mockResolvedValue(page({ reviews: [
      row({ ref: { ...row().ref, workspaceProjectId: "other" }, reviewId: "foreign-review", title: "外部项目" }),
      row({ ref: { ...row().ref, kind: "task" }, reviewId: "wrong-kind", title: "错误对象" }),
      row({ ref: { ...row().ref, planningProjectId: null }, reviewId: "unknown-plan", title: "无归属计划" }),
    ] }));
    render(<BuildFeatureReviews {...base} onOpenFeature={onOpenFeature} />);
    await waitFor(() => expect(api.queryLifecycleBuildReviews).toHaveBeenCalledWith("p", "main", "b1"));
    await waitFor(() => expect(screen.queryByText("正在核对引用此构建的功能验收…")).toBeNull());
    expect(screen.queryAllByRole("button", { name: /在质量与验收中核对：/ })).toHaveLength(0);
    expect(onOpenFeature).not.toHaveBeenCalled();
  });

  it("切换构建在途不得把上次反查功能当作新构建的来源", async () => {
    const onOpenFeature = vi.fn();
    let finish!: (result: Page) => void;
    const pending = new Promise<Page>(resolve => { finish = resolve; });
    api.queryLifecycleBuildReviews.mockResolvedValueOnce(page()).mockReturnValueOnce(pending);
    const view = render(<BuildFeatureReviews {...base} onOpenFeature={onOpenFeature} />);
    expect(await screen.findByRole("button", { name: "在质量与验收中核对：预览功能" })).toBeTruthy();
    view.rerender(<BuildFeatureReviews {...base} buildId="b2" onOpenFeature={onOpenFeature} />);
    expect(screen.queryByRole("button", { name: "在质量与验收中核对：预览功能" })).toBeNull();
    await act(async () => { finish(page({ reviews: [row({ title: "另一构建功能", ref: { ...row().ref, id: "f2" } })] })); await pending; });
    await userEvent.click(await screen.findByRole("button", { name: "在质量与验收中核对：另一构建功能" }));
    expect(onOpenFeature).toHaveBeenCalledWith({ ...row().ref, id: "f2" });
  });

  it("功能改版或标准变化时只标记漂移，不宣称原结论仍有效", async () => {
    api.queryLifecycleBuildReviews.mockResolvedValue(page({
      reviews: [row({ currentRevision: 5, revisionMatches: false }), row({ reviewId: "r2", criteriaMatches: false })],
    }));
    render(<BuildFeatureReviews {...base} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    expect(within(region).getByText("功能已改版（当前 r5）")).toBeTruthy();
    expect(within(region).getByText("验收标准已变")).toBeTruthy();
    // 未注入回调时不渲染跳转，避免出现点了没反应的入口。
    expect(within(region).queryByRole("button", { name: /在质量与验收中核对/ })).toBeNull();
  });

  it("没有引用时说明来源，而不是伪装成读取失败", async () => {
    api.queryLifecycleBuildReviews.mockResolvedValue(page({ reviews: [] }));
    render(<BuildFeatureReviews {...base} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    await waitFor(() => expect(region.textContent).toContain("还没有功能验收引用这个构建"));
    expect(region.textContent).toContain("功能验收在「质量与验收」保存时会记录所选的制品与测试执行");
  });

  it("仓库不唯一时不发请求，直接说明无法反查", () => {
    render(<BuildFeatureReviews {...base} devProjectId={null} />);
    const region = screen.getByLabelText("引用此构建的功能验收");
    expect(region.textContent).toContain("无法唯一确定构建所属仓库");
    expect(api.queryLifecycleBuildReviews).not.toHaveBeenCalled();
  });

  it("读取失败给出原因与重试，重试成功后替换为列表", async () => {
    api.queryLifecycleBuildReviews.mockRejectedValueOnce(new Error("数据库忙"));
    const user = userEvent.setup();
    render(<BuildFeatureReviews {...base} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    await waitFor(() => expect(region.textContent).toContain("数据库忙"));
    await user.click(within(region).getByRole("button", { name: /重试/ }));
    await waitFor(() => expect(within(region).getByText("预览功能")).toBeTruthy());
    expect(api.queryLifecycleBuildReviews).toHaveBeenCalledTimes(2);
  });

  it("超过单页上限时明确不是完整范围，并提示缺失快照的记录", async () => {
    api.queryLifecycleBuildReviews.mockResolvedValue(page({ truncated: true, unreadable: true }));
    render(<BuildFeatureReviews {...base} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    expect(region.textContent).toContain("只列出最近 20 个功能");
    expect(region.textContent).toContain("缺少完整的制品快照");
  });

  it("同一功能被验收多次时显示次数，不重复成两行", async () => {
    api.queryLifecycleBuildReviews.mockResolvedValue(page({ reviews: [row({ reviewCount: 3, currentRevision: 4, revisionMatches: false })] }));
    render(<BuildFeatureReviews {...base} />);
    const region = await screen.findByLabelText("引用此构建的功能验收");
    expect(within(region).getAllByText("预览功能")).toHaveLength(1);
    expect(region.textContent).toContain("共 3 次验收引用");
  });
});