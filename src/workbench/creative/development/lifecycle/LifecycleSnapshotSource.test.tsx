// @vitest-environment jsdom
import { releaseCandidateFixture } from "./lifecycleFixtures.testHelpers";
import { useState } from "react";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRef, LifecycleDetail } from "../../../../lib/developmentLifecycle";
import type { ProjectHubDeliverable, ProjectHubSnapshot } from "../../../../lib/bridge";
import { FIXTURE_TIME, lifecycleItem, lifecycleRelease } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleObject: vi.fn(), queryLifecycleReleases: vi.fn(), projectHubGetProject: vi.fn(),
  projectHubDeliverableHistory: vi.fn(), collabIssueGet: vi.fn(), readDevelopmentEvidence: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/bridge", async (original) => ({
  ...await original<typeof import("../../../../lib/bridge")>(), projectHubGetProject: api.projectHubGetProject,
  projectHubDeliverableHistory: api.projectHubDeliverableHistory,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
vi.mock("../../../../lib/developmentEvidence", () => ({ readDevelopmentEvidence: api.readDevelopmentEvidence }));
import { LifecycleSnapshotSource, type SnapshotSource } from "./LifecycleSnapshotSource";
import LifecycleReleasesView from "./LifecycleReleasesView";
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleReleases: api.queryLifecycleReleases,
}));

const source = (kind = "feature", id = "source-a"): SnapshotSource => ({ kind, id, title: "版本保存时的旧标题" });
function detail(ref: EntityRef): LifecycleDetail {
  return { item: { ...lifecycleItem(ref.kind, ref.id, `当前标题 ${ref.id}`),
    ref: { ...ref, planningProjectId: ref.planningProjectId ?? "real-history-plan" } },
    description: `当前正文 ${ref.id}`, relations: [], relationsTruncated: false };
}
const deliverable = (): ProjectHubDeliverable => ({ id: "delivery-a", title: "当前交付物标题", kind: "document", status: "accepted",
  phaseId: "phase-a", targetPath: "out/current.pdf", externalUrl: "https://example.com/current", evidence: "当前交付证据",
  producedAt: FIXTURE_TIME, acceptedAt: FIXTURE_TIME, submittedAt: FIXTURE_TIME, reviewNote: "当前验收意见",
  rejectReason: "上轮修订原因", rejectedAt: FIXTURE_TIME, revision: 4 });
function project(): ProjectHubSnapshot {
  return { project: { id: "root-a", name: "当前项目", kind: "development", status: "active", description: "", goal: "",
    targetDate: null, activePlanId: "real-history-plan", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME,
    revision: 1, phaseCount: 0, taskCount: 0, completedTaskCount: 0, capabilityCount: 0,
    capabilityGapCount: 0, deliverableCount: 1 }, planId: "real-history-plan", goals: [], phases: [], milestones: [],
    features: [], capabilities: [], tasks: [], deliverables: [deliverable()], events: [], risks: [] };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => detail(ref));
  api.collabIssueGet.mockImplementation(async (id: string) => ({ issue: { id, projectId: "real-history-plan", reproSteps: [] }, evidence: [] }));
  api.projectHubGetProject.mockResolvedValue(project());
  api.projectHubDeliverableHistory.mockResolvedValue([{ id: "event-a", kind: "deliverable_accepted", actor: "验收人",
    summary: "真实历史验收结果", createdAt: FIXTURE_TIME, payload: { reviewNote: "当次原始验收意见" } }]);
  api.readDevelopmentEvidence.mockImplementation(async ({ workspaceProjectId, kind, id }) => ({ workspaceProjectId, kind, id,
    title: "当前证据标题", available: true, unavailableReason: null, mime: "text/plain", text: "真实证据正文", record: null }));
});
afterEach(cleanup);

describe("版本快照到真实原对象", () => {
  it("从已展开的版本范围打开当前功能后返回同一快照和触发按钮", async () => {
    const user = userEvent.setup();
    const release = lifecycleRelease();
    release.items = [{ ...source(), kind: "feature", detail: "当时的状态", trace: [] }];
    api.queryLifecycleReleases.mockResolvedValue({ releases: [release], deliverables: [], builds: [], readOnly: false });
    render(<LifecycleReleasesView root="root-a" targetReleaseId={release.id} candidateBaseline={releaseCandidateFixture()} plans={[]} active revision={0}
      readOnly={false} onSelect={vi.fn()} onChanged={vi.fn()} />);
    const summary = await screen.findByText("功能快照 · 版本保存时的旧标题");
    await user.click(summary);
    const trigger = screen.getByRole("button", { name: "打开原记录：版本保存时的旧标题" });
    await user.click(trigger);
    expect(await screen.findByText("当前正文 source-a")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "返回版本快照" }));
    expect(summary.closest("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("当时的状态")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
  it.each([["feature", "feature"], ["bug", "issue"], ["requirement", "issue"], ["issue", "issue"], ["task", "task"]] as const)(
    "%s 按项目与精确 ID 读取当前详情，由后端解析真实计划", async (kind, targetKind) => {
      render(<LifecycleSnapshotSource root="root-a" source={source(kind)} onClose={vi.fn()} />);
      expect(await screen.findByText("当前正文 source-a")).toBeTruthy();
      expect(api.queryLifecycleObject).toHaveBeenCalledWith({ workspaceProjectId: "root-a", planningProjectId: null,
        kind: targetKind, id: "source-a" });
      expect(screen.getByRole("dialog", { name: "当前标题 source-a" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "返回版本快照" })).toBeTruthy();
      expect(api.projectHubGetProject).not.toHaveBeenCalled();
    });

  it.each(["root", "kind", "id"])("拒绝返回的错误 %s，不泄露别的对象正文", async (field) => {
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => {
      const value = detail(ref);
      if (field === "root") value.item.ref.workspaceProjectId = "other-root";
      if (field === "kind") value.item.ref.kind = "task";
      if (field === "id") value.item.ref.id = "other-id";
      value.description = "不应泄露的正文"; return value;
    });
    render(<LifecycleSnapshotSource root="root-a" source={source()} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("与所选来源不一致"));
    expect(screen.queryByText("不应泄露的正文")).toBeNull();
    expect(screen.getByRole("button", { name: "返回版本快照" })).toBeTruthy();
  });

  it("关联对象逐层返回，最后回到保留原文的版本快照", async () => {
    const user = userEvent.setup();
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => {
      const value = detail(ref);
      if (ref.kind === "feature") value.relations = [{ ref: { workspaceProjectId: "root-a", planningProjectId: "real-history-plan",
        kind: "issue", id: "related-issue" }, title: "当前关联需求", relation: "implements" }];
      return value;
    });
    function SourcePage() {
      const [open, setOpen] = useState(false);
      return <><section aria-label="保存的版本快照">保存时的正文和状态</section>
        <button type="button" onClick={() => setOpen(true)}>查看真实原对象</button>
        {open && <LifecycleSnapshotSource root="root-a" source={source()} onClose={() => setOpen(false)} />}</>;
    }
    render(<SourcePage />); await user.click(screen.getByRole("button", { name: "查看真实原对象" }));
    await user.click(await screen.findByRole("button", { name: "当前关联需求" }));
    expect(await screen.findByText("当前正文 related-issue")).toBeTruthy();
    expect(api.queryLifecycleObject).toHaveBeenLastCalledWith({ workspaceProjectId: "root-a", planningProjectId: "real-history-plan",
      kind: "issue", id: "related-issue" });
    await user.click(screen.getByRole("button", { name: "返回来源对象" }));
    expect(await screen.findByText("当前正文 source-a")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "返回版本快照" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("region", { name: "保存的版本快照" })).toHaveProperty("textContent", "保存时的正文和状态");
  });

  it("归档对象只读，即使动作列表错误保留可用项也不出现写按钮", async () => {
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => {
      const value = detail(ref); value.item.archived = true; value.item.actions = [{ id: "start", enabled: true }]; return value;
    });
    render(<LifecycleSnapshotSource root="root-a" source={source("bug")} onClose={vi.fn()} />);
    expect(await screen.findByText("归档只读")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "开始处理" })).toBeNull();
  });

  it("源对象被删除或无权访问时提示保留快照，并允许按原引用重试", async () => {
    const user = userEvent.setup(); api.queryLifecycleObject.mockRejectedValueOnce(new Error("对象不存在"));
    render(<LifecycleSnapshotSource root="root-a" source={source()} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("版本快照仍保留"));
    await user.click(screen.getByRole("button", { name: "重试读取原对象" }));
    expect(await screen.findByText("当前正文 source-a")).toBeTruthy();
    expect(api.queryLifecycleObject.mock.calls[0]).toEqual(api.queryLifecycleObject.mock.calls[1]);
  });

  it("切换项目和源对象丢弃迟到正文", async () => {
    const old = deferred<LifecycleDetail>(); api.queryLifecycleObject.mockImplementation((ref: EntityRef) =>
      ref.id === "old" ? old.promise : Promise.resolve(detail(ref)));
    const view = render(<LifecycleSnapshotSource root="root-a" source={source("feature", "old")} onClose={vi.fn()} />);
    view.rerender(<LifecycleSnapshotSource root="root-b" source={source("feature", "new")} onClose={vi.fn()} />);
    expect(await screen.findByText("当前正文 new")).toBeTruthy();
    old.resolve(detail({ workspaceProjectId: "root-a", kind: "feature", id: "old", planningProjectId: "old-plan" }));
    await waitFor(() => expect(screen.queryByText("当前正文 old")).toBeNull());
  });

  it("跨项目的关联引用在请求前阻止，仍可返回原对象", async () => {
    const user = userEvent.setup(); api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => ({ ...detail(ref),
      relations: [{ ref: { workspaceProjectId: "foreign", kind: "task", id: "private", planningProjectId: null },
        title: "不可访问的关联", relation: "related" }] }));
    render(<LifecycleSnapshotSource root="root-a" source={source()} onClose={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "不可访问的关联" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("不属于当前项目"));
    expect(api.queryLifecycleObject).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "返回来源对象" }));
    expect(await screen.findByText("当前正文 source-a")).toBeTruthy();
  });
});

describe("交付物当前详情与不可变历史", () => {
  it("读取当前登记、归档状态和真实验收历史，而非重复保存时摘要", async () => {
    const user = userEvent.setup(); const value = project(); value.project.status = "archived";
    api.projectHubGetProject.mockResolvedValue(value);
    render(<LifecycleSnapshotSource root="root-a" source={source("deliverable", "delivery-a")} onClose={vi.fn()} />);
    const dialog = await screen.findByRole("dialog", { name: "交付物当前详情" });
    expect(await within(dialog).findByText("当前交付证据")).toBeTruthy();
    expect(within(dialog).getByText("当前验收意见")).toBeTruthy();
    expect(within(dialog).getByText("项目已归档，只读查看。")).toBeTruthy();
    expect(await within(dialog).findByText("真实历史验收结果")).toBeTruthy();
    await user.click(within(dialog).getByText("查看当次原始记录"));
    expect(within(dialog).getByText(/当次原始验收意见/)).toBeTruthy();
    expect(api.projectHubGetProject).toHaveBeenCalledWith("root-a");
    expect(api.projectHubDeliverableHistory).toHaveBeenCalledWith("root-a", "delivery-a");
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
  });

  it("登记删除后不伪造当前对象，仍可核对保留的验收记录", async () => {
    const value = project(); value.deliverables = []; api.projectHubGetProject.mockResolvedValue(value);
    render(<LifecycleSnapshotSource root="root-a" source={source("deliverable", "deleted")} onClose={vi.fn()} />);
    expect(await screen.findByText(/交付物登记已删除或当前不可访问/)).toBeTruthy();
    expect(await screen.findByText("真实历史验收结果")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "交付物当前信息" })).toBeNull();
  });

  it("项目响应不匹配时不展示交付物或其历史", async () => {
    const value = project(); value.project.id = "foreign"; api.projectHubGetProject.mockResolvedValue(value);
    render(<LifecycleSnapshotSource root="root-a" source={source("deliverable", "delivery-a")} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("不属于当前项目"));
    expect(screen.queryByText("当前交付证据")).toBeNull(); expect(screen.queryByText("真实历史验收结果")).toBeNull();
  });

  it("历史读取失败与空历史区分，重试保留精确引用", async () => {
    const user = userEvent.setup(); api.projectHubDeliverableHistory.mockRejectedValueOnce(new Error("读取被拒绝"));
    render(<LifecycleSnapshotSource root="root-a" source={source("deliverable", "delivery-a")} onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("验收历史读取失败"));
    expect(screen.queryByText("没有保留的验收历史。")).toBeNull();
    await user.click(screen.getByRole("button", { name: "重试读取交付物" }));
    expect(await screen.findByText("真实历史验收结果")).toBeTruthy();
    expect(api.projectHubDeliverableHistory).toHaveBeenLastCalledWith("root-a", "delivery-a");
  });
});

describe("证据类型路由", () => {
  it.each([["evidence", "collab"], ["review", "review"], ["build", "build"]])("%s 使用原始证据读取", async (kind, expected) => {
    render(<LifecycleSnapshotSource root="root-a" source={source(kind, "record-a")} onClose={vi.fn()} />);
    expect(await screen.findByText("真实证据正文")).toBeTruthy();
    expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: expected, id: "record-a" });
    expect(screen.getByRole("button", { name: "返回版本快照" })).toBeTruthy();
    expect(api.queryLifecycleObject).not.toHaveBeenCalled();
  });
  it.each(["unknown", "commit"])("不支持的 %s 不猜测对象来源", async (kind) => {
    render(<LifecycleSnapshotSource root="root-a" source={source(kind)} onClose={vi.fn()} />);
    expect(screen.getByText(/暂不支持打开这类来源对象/)).toBeTruthy();
    expect(api.queryLifecycleObject).not.toHaveBeenCalled(); expect(api.readDevelopmentEvidence).not.toHaveBeenCalled();
  });
});
