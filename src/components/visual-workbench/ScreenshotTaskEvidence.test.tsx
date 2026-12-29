/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ object: vi.fn(), quality: vi.fn(), direct: vi.fn(), original: vi.fn() }));
vi.mock("../../lib/developmentLifecycle", () => ({ queryLifecycleObject: api.object }));
vi.mock("../../lib/developmentLifecycleDelivery", () => ({ queryLifecycleQuality: api.quality, queryLifecycleTaskEvidence: api.direct }));
vi.mock("../../lib/developmentEvidence", () => ({ readDevelopmentEvidence: api.original }));
import { loadScreenshotTaskEvidence, ScreenshotTaskEvidenceButton } from "./ScreenshotTaskEvidence";
import LifecycleEvidenceDetail from "../../workbench/creative/development/lifecycle/LifecycleEvidenceDetail";

const relation = (id: string, workspaceProjectId = "root1") => ({
  ref: { workspaceProjectId, kind: "feature", id, planningProjectId: "plan1" },
});
const object = () => ({ item: { ref: { workspaceProjectId: "root1", kind: "task", id: "same", planningProjectId: null },
  title: "修复任务" }, relations: [relation("feature1")], relationsTruncated: false, relationsUnavailable: false });
const row = (id: string, kind: string, subjectKind?: string, subjectId = "same") => ({
  id, kind, subjectKind, subjectId, title: id, detail: "记录状态", available: true, at: "2026-12-01",
});
const quality = () => ({ featureId: "feature1", planId: "plan1", evidence: [
  row("accept-task", "acceptance", "task"), row("accept-feature", "acceptance", "planning_feature"),
  row("collab-task", "collab", "task"), row("collab-bug", "collab", "bug"),
  row("legacy", "collab"), row("other-task", "build", "task", "another"),
  row("build-task", "build", "task"), row("handoff-task", "handoff", "task"),
], artifactRuns: [
  { buildLinkId: "build-task", runId: "run-real", digest: "digest", artifactName: "artifact", unavailableReason: "原件不可读" },
  { buildLinkId: "other-task", runId: "run-other", digest: "digest", artifactName: "artifact2" },
], unavailableSources: [], truncated: false, runsTruncated: false });
const direct = () => ({ workspaceProjectId: "root1", taskId: "same", rows: quality().evidence.filter(row =>
  row.subjectKind === "task" && row.subjectId === "same"), artifactRuns: [quality().artifactRuns[0]],
  unavailableSources: [], truncated: false, runsTruncated: false, nextOffset: null });
beforeEach(() => {
  vi.resetAllMocks();
  api.object.mockResolvedValue(object());
  api.quality.mockResolvedValue(quality());
  api.direct.mockResolvedValue(direct());
});
afterEach(cleanup);

describe("截图关联任务的实际证据读取", () => {
  it("同 ID 的 feature/bug 证据和其他任务报告不属于当前任务", async () => {
    const result = await loadScreenshotTaskEvidence("root1", "same");
    expect(api.object).toHaveBeenCalledWith({ workspaceProjectId: "root1", kind: "task", id: "same", planningProjectId: null });
    expect(api.quality).toHaveBeenCalledWith("root1", "feature1");
    expect(api.direct).toHaveBeenCalledWith({ workspaceProjectId:"root1",taskId:"same",offset:0,limit:20 });
    expect(result.rows.map(row => row.id).sort()).toEqual(["accept-task", "build-task", "collab-task", "handoff-task"]);
    expect(result.candidates.map(row => row.id)).toEqual(["legacy"]);
    expect(result.runs.map(run => run.runId)).toEqual(["run-real"]);
    expect(api.original).not.toHaveBeenCalled();
  });
  it("拒绝跨根任务回执和质量回执，部分来源失败不是空记录", async () => {
    const wrong = object();
    wrong.item.ref.workspaceProjectId = "root2";
    api.object.mockResolvedValueOnce(wrong);
    await expect(loadScreenshotTaskEvidence("root1", "same")).rejects.toThrow("任务详情范围不一致");
    expect(api.quality).not.toHaveBeenCalled();
    api.quality.mockResolvedValueOnce({ ...quality(), planId: "other" });
    const result = await loadScreenshotTaskEvidence("root1", "same");
    expect(result.rows.map(row => row.id).sort()).toEqual(["accept-task", "build-task", "collab-task", "handoff-task"]);
    expect(result.candidates).toEqual([]);
    expect(result.omissions.join()).toContain("范围不一致");
  });
  it("最多查询三个真实同项目关联功能，清楚显示范围受限", async () => {
    api.object.mockResolvedValueOnce({ ...object(), relations: [
      relation("feature1"), relation("feature2"), relation("feature1"), relation("bad", "root2"),
      relation("feature3"), relation("feature4"),
    ] });
    api.quality.mockImplementation(async (_root: string, featureId: string) => ({ ...quality(), featureId }));
    const result = await loadScreenshotTaskEvidence("root1", "same");
    expect(api.quality.mock.calls.map(call => call[1])).toEqual(["feature1", "feature2", "feature3"]);
    expect(result.limited).toBe(true);
    expect(result.rows.length).toBe(4);
  });
  it("打开记录才读取原件；候选同 ID 但主体类型不匹配，不展示原图", async () => {
    api.original.mockResolvedValue({ workspaceProjectId: "root1", id: "legacy", kind: "collab",
      record: { subject_kind: "bug", subject_id: "same" }, title: "错误主体",
      available: true, previewDataUrl: "data:image/png;base64,QQ==" });
    render(<ScreenshotTaskEvidenceButton workspaceProjectId="root1" taskId="same" />);
    fireEvent.click(screen.getByRole("button", { name: "查看执行证据" }));
    const candidate = await screen.findByRole("button", { name: "核对 协作证据 · legacy" });
    expect(screen.getByText(/不等于 Bug 已修复/)).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.original).not.toHaveBeenCalled();
    fireEvent.click(candidate);
    expect((await screen.findByRole("alert")).textContent).toContain("原始主体不属于所选任务");
    expect(screen.queryByRole("img")).toBeNull();
    expect(api.original).toHaveBeenCalledWith({ workspaceProjectId: "root1", id: "legacy", kind: "collab" });
  });
  it("检查器原图保持可见，内联详情返回恢复焦点且不重新查询索引", async () => {
    api.original.mockResolvedValue({ workspaceProjectId: "root1", id: "accept-task", kind: "acceptance",
      record: { subject_kind: "task", subject_id: "same", verdict: "not_verified", summary: "待复核" },
      title: "人工记录", available: true });
    render(<><main aria-label="原始截图">原图</main><aside aria-label="对象属性与关联">
      <ScreenshotTaskEvidenceButton workspaceProjectId="root1" taskId="same" />
    </aside></>);
    const aside = screen.getByRole("complementary", { name: "对象属性与关联" });
    const inspector = within(aside);
    const toggle = inspector.getByRole("button", { name: "查看执行证据" });
    expect(api.object).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const record = await inspector.findByRole("button", { name: "人工验收记录 · accept-task" });
    aside.scrollTop = 120;
    fireEvent.click(record);
    expect((await inspector.findByText("人工结论：未验证")).closest(".ui-status-badge")?.getAttribute("data-tone")).toBe("warning");
    expect(screen.getByRole("main", { name: "原始截图" })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    aside.scrollTop = 10;
    fireEvent.click(inspector.getByRole("button", { name: "返回任务执行证据" }));
    expect(document.activeElement).toBe(record);
    expect(aside.scrollTop).toBe(120);
    expect(api.object).toHaveBeenCalledTimes(1);
    expect(api.quality).toHaveBeenCalledTimes(1);
    fireEvent.click(inspector.getByRole("button", { name: "收起执行证据" }));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(inspector.queryByRole("region", { name: "任务执行证据" })).toBeNull();
  });
  it("元数据与导航操作分层，部分来源和不可用记录有语义状态且不制造通过", async () => {
    const available = direct();
    available.rows[0].available = false;
    api.direct.mockResolvedValueOnce({ ...available, truncated: true, unavailableSources: ["构建来源失败"] });
    render(<ScreenshotTaskEvidenceButton workspaceProjectId="root1" taskId="same" />);
    fireEvent.click(screen.getByRole("button", { name: "查看执行证据" }));
    const navigation = await screen.findByRole("button", { name: "人工验收记录 · accept-task" });
    expect(navigation.textContent).toBe("accept-task");
    expect(navigation.closest("li")?.querySelector("time")?.textContent).toBe("2026-12-01");
    expect(screen.getByText("任务 ID · same").classList.contains("vwb-muted")).toBe(true);
    for (const label of ["范围受限", "部分来源未能读取", "原记录不可用，需重新核对", "主体待核对"]) {
      expect(screen.getByText(label).closest(".ui-status-badge")?.getAttribute("data-tone")).toBe("warning");
    }
    expect(screen.queryByText("人工结论：通过")).toBeNull();
    expect(api.original).not.toHaveBeenCalled();
  });
  it("没有关联功能的修复任务仍能看到直接记录和测试执行", async () => {
    api.object.mockResolvedValueOnce({ ...object(), relations: [] });
    render(<ScreenshotTaskEvidenceButton workspaceProjectId="root1" taskId="same" />);
    fireEvent.click(screen.getByRole("button", { name: "查看执行证据" }));
    expect(await screen.findByRole("button", { name:"人工验收记录 · accept-task" })).toBeTruthy();
    expect(screen.getByText(/仍显示任务直接证据/)).toBeTruthy();
    expect(screen.getByText(/当前任务构建的测试报告/)).toBeTruthy();
    expect(api.quality).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("关联功能上下文读取失败仍保留直接任务证据并明示部分失败", async () => {
    api.object.mockRejectedValueOnce(new Error("关联查询失败"));
    const result=await loadScreenshotTaskEvidence("root1","same");
    expect(result.rows).toHaveLength(4);
    expect(result.featureCount).toBeNull();
    expect(result.omissions.join()).toContain("关联查询失败");
    expect(api.quality).not.toHaveBeenCalled();
  });
  it("直接接口越界、错误主体均拒绝，不以关联功能填充", async () => {
    api.direct.mockResolvedValueOnce({ ...direct(), workspaceProjectId:"root2" });
    await expect(loadScreenshotTaskEvidence("root1","same")).rejects.toThrow("任务直接证据范围不一致");
    api.direct.mockResolvedValueOnce({ ...direct(), rows:[row("wrong","collab","bug")] });
    await expect(loadScreenshotTaskEvidence("root1","same")).rejects.toThrow("任务直接证据主体不一致");
    expect(api.quality).not.toHaveBeenCalled();
  });
  it("直接证据分页有限，翻页请求精确任务并不创建新弹窗", async () => {
    api.direct.mockResolvedValueOnce({ ...direct(), nextOffset:20 });
    api.direct.mockResolvedValueOnce({ ...direct(), rows:[row("page2","collab","task")],artifactRuns:[] });
    render(<ScreenshotTaskEvidenceButton workspaceProjectId="root1" taskId="same" />);
    fireEvent.click(screen.getByRole("button", { name:"查看执行证据" }));
    fireEvent.click(await screen.findByRole("button", { name:"下一页" }));
    expect(await screen.findByRole("button", { name:"协作证据 · page2" })).toBeTruthy();
    expect(api.direct).toHaveBeenLastCalledWith({workspaceProjectId:"root1",taskId:"same",offset:20,limit:20});
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("原始主体为当前 task 才呈现人工验收原始结果", async () => {
    api.original.mockResolvedValue({ workspaceProjectId: "root1", id: "accept-task", kind: "acceptance",
      record: { subject_kind: "task", subject_id: "same", verdict: "fail", summary: "复测失败" },
      title: "人工记录", available: true });
    render(<LifecycleEvidenceDetail workspaceProjectId="root1" expectedTaskId="same"
      evidence={{ kind: "acceptance", id: "accept-task" }} sourceLabel="任务执行证据" onClose={vi.fn()} />);
    expect(await screen.findByText("人工结论：失败")).toBeTruthy();
    expect(screen.getByText("摘要：复测失败")).toBeTruthy();
  });
});
