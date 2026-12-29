// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FIXTURE_TIME, lifecycleItem, lifecycleQuality } from "./lifecycleFixtures.testHelpers";
import { AppError } from "../../../../lib/errors";

const api = vi.hoisted(() => ({ readDevelopmentEvidence: vi.fn(), queryLifecycleQuality: vi.fn(), collabIssueGet: vi.fn(),
  queryLifecycleObject: vi.fn(), writeLifecycleIssue: vi.fn(), acceptLifecycleFeature: vi.fn() }));
vi.mock("../../../../lib/developmentEvidence", () => ({ readDevelopmentEvidence: api.readDevelopmentEvidence }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleQuality: api.queryLifecycleQuality,
  acceptLifecycleFeature: api.acceptLifecycleFeature,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), writeLifecycleIssue: api.writeLifecycleIssue,
  queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
import LifecycleEvidenceDetail from "./LifecycleEvidenceDetail";
import LifecycleQualityPanel from "./LifecycleQualityPanel";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";

const record = (kind = "acceptance", id = "record-a") => ({ workspaceProjectId: "root-a", kind, id,
  title: "原始证据", available: true, unavailableReason: null, mime: "text/plain", text: "操作步骤\n实际结果：保留选择",
  record: { verdict: "pass", actor: "人工核对者", snapshot: "commit-old" } });

beforeEach(() => { vi.resetAllMocks(); api.readDevelopmentEvidence.mockImplementation(async ({ kind, id }) => record(kind, id)); });
afterEach(cleanup);

describe("证据详情与来源上下文", () => {
  it("按项目与精确引用读取，正文安全显示，关闭恢复原入口焦点", async () => {
    const user = userEvent.setup(); api.readDevelopmentEvidence.mockResolvedValue({ ...record(), text: "<script>不执行</script>\n实际结果" });
    function Source() {
      const [open, setOpen] = useState(false);
      return <><button type="button" onClick={() => setOpen(true)}>回看当前验收</button>{open && <LifecycleEvidenceDetail
        workspaceProjectId="root-a" evidence={{ kind: "acceptance", id: "record-a" }} sourceLabel="功能质量与验收" onClose={() => setOpen(false)} />}</>;
    }
    render(<Source />); const trigger = screen.getByRole("button", { name: "回看当前验收" });
    await user.click(trigger); const dialog = await screen.findByRole("dialog", { name: "证据详情" });
    expect(await within(dialog).findByText(/<script>不执行<\/script>/)).toHaveProperty("textContent", "<script>不执行</script>\n实际结果");
    expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "acceptance", id: "record-a" });
    expect(dialog.querySelector("script")).toBeNull();
    await user.click(within(dialog).getByText("原始记录"));
    expect(within(dialog).getByText(/commit-old/)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: "返回功能质量与验收" }));
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(screen.queryByRole("dialog", { name: "证据详情" })).toBeNull();
  });

  it("失效引用展示不可用原因和保留记录，重试仍读取同一证据", async () => {
    const user = userEvent.setup(); api.readDevelopmentEvidence.mockResolvedValue({ ...record(), available: false,
      text: null, unavailableReason: "原始证据文件已删除" });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "acceptance", id: "record-a" }} sourceLabel="Bug 详情" onClose={vi.fn()} />);
    expect(await screen.findByText(/原始证据文件已删除/)).toBeTruthy();
    expect(screen.getByText(/commit-old/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "重试读取证据" }));
    await waitFor(() => expect(api.readDevelopmentEvidence).toHaveBeenCalledTimes(2));
    expect(api.readDevelopmentEvidence.mock.calls[1][0]).toEqual(api.readDevelopmentEvidence.mock.calls[0][0]);
  });

  it("图片证据只展示后端校验后的预览内容", async () => {
    api.readDevelopmentEvidence.mockResolvedValue({ ...record("collab", "image-a"), text: null, mime: "image/png",
      previewDataUrl: "data:image/png;base64,aW1hZ2U=" });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "collab", id: "image-a" }} sourceLabel="Bug 详情" onClose={vi.fn()} />);
    expect(await screen.findByRole("img", { name: "原始证据" })).toHaveProperty("src", "data:image/png;base64,aW1hZ2U=");
    expect(screen.queryByText(/没有文本正文/)).toBeNull();
  });

  it("核对原验收时保存的制品与断言，不向普通证据接口发出执行 ID", async () => {
    const artifact = { buildLinkId: "link", runId: "job-1", digest: "digest", repoName: "桌面仓库", devProjectId: "repo",
      buildId: "build-1", artifactName: "client.zip", artifactSha256: "aa", bytes: 8, commit: "1234567890abcdef",
      sourceName: "smoke", reportFile: "report.json", reportSha256: "bb", observedAt: FIXTURE_TIME, verdict: "pass" };
    api.readDevelopmentEvidence.mockResolvedValue({ ...record("review", "r1"), record: { feature_revision: 7,
      results_json: JSON.stringify([{ criterion: "打开应用", verdict: "pass", note: "", evidenceId: "job-1",
        evidenceKind: "artifact_test", assertionName: "smoke launch", assertionStatus: "passed", artifact }]) } });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "review", id: "r1" }} sourceLabel="历史" onClose={vi.fn()} />);
    const area = within(await screen.findByRole("region", { name: "人工验收原结果" }));
    expect(area.getByText(/登记时功能修订 7/)).toBeTruthy();
    expect(area.getByText("client.zip")).toBeTruthy();
    expect(area.getByText("测试断言 · smoke launch · 通过")).toBeTruthy();
    expect(area.queryByRole("button", { name: /查看引用证据/ })).toBeNull();
    await userEvent.setup().click(area.getByRole("button", { name: "查看完整提交与摘要" }));
    expect(area.getByText(artifact.reportSha256)).toBeTruthy();
    expect(api.readDevelopmentEvidence).toHaveBeenCalledTimes(1);
  });

  it("真实 review 的 results_json 按标准呈现中文结论、备注、引用、快照与验收人", async () => {
    const user = userEvent.setup();
    const source = { id: "review-a", workspace_project_id: "root-a", feature_id: "feature-a", feature_revision: 4,
      criteria_version: "criteria-old", scope_version: "scope-old", code_snapshot: "commit-review", observed_head: "head-review",
      actor: "王验收", created_at: FIXTURE_TIME, results_json: JSON.stringify([
        { criterion: "选择保持", verdict: "pass", note: "重开已核对", evidenceKind: "collab", evidenceId: "source-evidence", evidenceTitle: "保存时的回归正文", evidenceDetail: "桌面实际验证" },
        { criterion: "异常提示", verdict: "fail", note: "提示尚不完整", evidenceKind: "", evidenceId: "" },
        { criterion: "设备测试", verdict: "blocked", note: "等待设备", evidenceKind: "", evidenceId: "" },
        { criterion: "旧平台", verdict: "waived", note: "本次豁免依据", evidenceKind: "", evidenceId: "" },
      ]) };
    api.readDevelopmentEvidence.mockImplementation(async ({ kind, id }) => kind === "review"
      ? { ...record(kind, id), text: JSON.stringify(source, null, 2), record: source } : record(kind, id));
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "review", id: "review-a" }} sourceLabel="人工验收历史" onClose={vi.fn()} />);
    const results = await screen.findByRole("region", { name: "人工验收原结果" });
    expect(within(results).getAllByRole("listitem")).toHaveLength(4);
    for (const line of ["验收者：王验收", "代码快照：commit-review", "选择保持", "人工结论：通过", "备注：重开已核对",
      "人工结论：失败", "备注：提示尚不完整", "人工结论：阻塞", "人工结论：豁免", "证据：协作证据 · source-evidence", "桌面实际验证"]) {
      expect(within(results).getByText(line)).toBeTruthy();
    }
    expect(screen.queryByRole("region", { name: "证据正文" })).toBeNull();
    expect(results.textContent).not.toContain("results_json");
    await user.click(screen.getByText("原始记录"));
    expect(screen.getByText(/"results_json":/)).toBeTruthy();
    await user.click(within(results).getByRole("button", { name: "保存时的回归正文" }));
    await waitFor(() => expect(api.readDevelopmentEvidence).toHaveBeenLastCalledWith({ workspaceProjectId: "root-a", kind: "collab", id: "source-evidence" }));
    expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "人工验收原结果" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "返回人工验收原结果" }));
    expect(screen.getByRole("region", { name: "人工验收原结果" })).toBe(results);
  });

  it.each([["pass", "通过"], ["fail", "失败"]])("普通人工验收 %s 展示原 verdict 和摘要", async (verdict, label) => {
    api.readDevelopmentEvidence.mockResolvedValue({ ...record(), text: "原始验收摘要", record: { id: "record-a", subject_kind: "task",
      subject_id: "task-a", verdict, summary: "原始验收摘要", evidence: "[]", created_at: FIXTURE_TIME } });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "acceptance", id: "record-a" }} sourceLabel="任务详情" onClose={vi.fn()} />);
    const result = await screen.findByRole("region", { name: "人工验收记录结果" });
    expect(within(result).getByText(`人工结论：${label}`)).toBeTruthy();
    expect(within(result).getByText("摘要：原始验收摘要")).toBeTruthy();
    expect(screen.getByText(new RegExp(`"verdict": "${verdict}"`))).toBeTruthy();
  });

  it.each(["不是 JSON", "{}", "[]", '[{"criterion":"旧格式","verdict":"pass"}]'])("review 畸形或旧格式 %s 回退原正文", async (resultsJson) => {
    api.readDevelopmentEvidence.mockResolvedValue({ ...record("review", "review-old"), text: "保留的旧格式验收正文",
      record: { results_json: resultsJson, actor: "旧记录" } });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "review", id: "review-old" }} sourceLabel="人工验收历史" onClose={vi.fn()} />);
    expect(await screen.findByRole("region", { name: "证据正文" })).toHaveProperty("textContent", expect.stringContaining("保留的旧格式验收正文"));
    expect(screen.queryByRole("region", { name: "人工验收原结果" })).toBeNull();
  });

  it("返回其他项目或其他记录时不展示其正文", async () => {
    api.readDevelopmentEvidence.mockResolvedValue({ ...record(), workspaceProjectId: "foreign", text: "其他项目正文" });
    render(<LifecycleEvidenceDetail workspaceProjectId="root-a" evidence={{ kind: "acceptance", id: "record-a" }} sourceLabel="功能详情" onClose={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("与所选记录不一致"));
    expect(screen.queryByText("其他项目正文")).toBeNull();
  });

  it("切换引用后拒绝迟到正文，保留当前记录", async () => {
    let finish!: (value: ReturnType<typeof record>) => void;
    api.readDevelopmentEvidence.mockImplementation(({ id }) => id === "old" ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(record("acceptance", id)));
    const props = { workspaceProjectId: "root-a", sourceLabel: "功能详情", onClose: vi.fn() };
    const view = render(<LifecycleEvidenceDetail {...props} evidence={{ kind: "acceptance", id: "old" }} />);
    view.rerender(<LifecycleEvidenceDetail {...props} evidence={{ kind: "acceptance", id: "new" }} />);
    await screen.findByText(/实际结果：保留选择/);
    finish({ ...record("acceptance", "old"), text: "迟到的旧正文" });
    await waitFor(() => expect(screen.queryByText("迟到的旧正文")).toBeNull());
    expect(screen.getByText(/实际结果：保留选择/)).toBeTruthy();
  });

  it("质量页按行回看精确证据，返回后保留登记草稿，全局交接明确区分", async () => {
    const user = userEvent.setup(); api.queryLifecycleQuality.mockResolvedValue(lifecycleQuality()); const onEvidence = vi.fn();
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={onEvidence} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    fireEvent.change(screen.getByRole("textbox", { name: "适用代码或构建快照" }), { target: { value: "未提交快照" } });
    await user.click(screen.getByText("人工回归记录 · 可读取"));
    await user.click(screen.getByRole("button", { name: "查看证据正文与结果" }));
    await screen.findByText(/实际结果：保留选择/);
    expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "acceptance", id: "record-a" });
    expect(onEvidence).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "返回功能质量与验收" }));
    expect(screen.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "未提交快照");
    await user.click(screen.getByRole("button", { name: "查看项目全部交接" })); expect(onEvidence).toHaveBeenCalledOnce();
  });

  it("历史引用不在当前证据窗口时仍用保存的 kind/id 打开，也能查看整次原结果", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality();
    quality.history = [{ id: "review-old", featureRevision: 2, criteriaVersion: "old", codeSnapshot: "old-code", actor: "人工", at: FIXTURE_TIME,
      current: false, results: [{ criterion: "旧标准", verdict: "pass", evidenceKind: "collab", evidenceId: "outside-current-window",
        evidenceTitle: "保存时的证据标题", note: "当时结果" }] }];
    api.queryLifecycleQuality.mockResolvedValue(quality);
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={true}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    const history = await screen.findByRole("region", { name: "人工验收历史" });
    await user.click(within(history).getByText(/历史快照，当前范围需重新核对/));
    await user.click(within(history).getByRole("button", { name: "保存时的证据标题" }));
    await waitFor(() => expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "collab", id: "outside-current-window" }));
    await user.click(screen.getByRole("button", { name: "返回功能质量与验收" }));
    await user.click(within(history).getByRole("button", { name: "查看本次人工验收原结果" }));
    await waitFor(() => expect(api.readDevelopmentEvidence).toHaveBeenLastCalledWith({ workspaceProjectId: "root-a", kind: "review", id: "review-old" }));
  });

  it("Bug 证据标题打开正文，不把证据用途 kind 当作存储来源，返回仍在 Bug 详情", async () => {
    const user = userEvent.setup(); const item = { ...lifecycleItem(), displayKind: "bug" }; const onClose = vi.fn();
    api.collabIssueGet.mockResolvedValue({ issue: { id: "issue-a", projectId: "plan-a", reproSteps: [] },
      evidence: [{ id: "evidence-bug", kind: "regression", title: "Bug 回归原始记录" }] });
    render(<LifecycleObjectDetail detail={{ item, description: "", relations: [], relationsTruncated: false }} readOnly={false}
      onClose={onClose} onSelect={vi.fn()} onChanged={vi.fn()} />);
    const trigger = await screen.findByRole("button", { name: "Bug 回归原始记录" }); await user.click(trigger);
    await waitFor(() => expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "collab", id: "evidence-bug" }));
    await user.click(screen.getByRole("button", { name: "返回Bug 详情" }));
    expect(screen.getByRole("dialog", { name: item.title })).toBeTruthy(); expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("原始工作项保留可打开的重复来源，详情不显示内部关系码", async () => {
    const item = lifecycleItem();
    const ref = { ...item.ref, id: "duplicate-bug" };
    const select = vi.fn();
    api.collabIssueGet.mockResolvedValue({ issue: { id: item.ref.id, projectId: item.ref.planningProjectId,
      reproSteps: [], relatedFiles: [] }, evidence: [] });
    render(<LifecycleObjectDetail detail={{ item, description: "", relationsTruncated: false,
      relations: [{ ref, relation: "reverse:duplicate", title: "重复登记的 Bug" }] }}
      readOnly onClose={vi.fn()} onSelect={select} onChanged={vi.fn()} />);
    expect(await screen.findByText("重复来源")).toBeTruthy();
    expect(screen.queryByText("reverse:duplicate")).toBeNull();
    fireEvent.click(screen.getByText("重复登记的 Bug"));
    expect(select.mock.calls[0][0]).toEqual(ref);
  });

  it("重开后历史验收仍可查阅，只有历史证据时提示补充本轮结果", async () => {
    const item = { ...lifecycleItem(), displayKind: "bug", actions: [{ id: "verify", enabled: true }] };
    api.collabIssueGet.mockResolvedValue({ issue: { id: "issue-a", projectId: "plan-a", status: "resolved", reproSteps: [],
      impact: "所有中文路径", relatedFiles: ["src/data,old.ts"] }, supersededEvidenceIds: ["old"],
      evidence: [{ id: "old", title: "第一轮验证" }] });
    render(<LifecycleObjectDetail detail={{ item, description: "", relations: [], relationsTruncated: false }} readOnly={false}
      onClose={vi.fn()} onSelect={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByText(/上轮验收已失效/)).toBeTruthy();
    expect(screen.getByText("所有中文路径")).toBeTruthy();
    expect(screen.getByText("src/data,old.ts")).toBeTruthy();
    expect(screen.getByRole("button", { name: "第一轮验证" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "人工验证" })).toBeNull();
  });

  it("编辑需求可以改派负责人和清空影响范围，不重写未修改的文件和步骤", async () => {
    const item = { ...lifecycleItem(), actions: [{ id: "edit", enabled: true }] };
    api.collabIssueGet.mockResolvedValue({ issue: { id: "issue-a", projectId: "plan-a", kind: "feature", title: "数据导出",
      description: "", priority: "P1", acceptance: "", assignee: "小周", impact: "导出模块", reproSteps: ["1. 原步骤"],
      relatedFiles: ["src/data,old.ts"] }, evidence: [] });
    render(<LifecycleObjectDetail detail={{ item, description: "", relations: [], relationsTruncated: false }} readOnly={false}
      onClose={vi.fn()} onSelect={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("dialog", { name: "编辑" }));
    fireEvent.change(editor.getByLabelText("负责人"), { target: { value: "小李" } });
    fireEvent.change(editor.getByRole("textbox", { name: "影响范围" }), { target: { value: "" } });
    fireEvent.click(editor.getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenCalledOnce());
    const patch = api.writeLifecycleIssue.mock.calls[0][2].patch;
    expect(patch).toMatchObject({ assignee: "小李", impact: "" });
    expect(patch).not.toHaveProperty("relatedFiles");
    expect(patch).not.toHaveProperty("reproSteps");
  });

  it("同一需求并发修改时逐项确认冲突，自动保留未触碰字段的最新值", async () => {
    const item = { ...lifecycleItem(), actions: [{ id: "edit", enabled: true }] };
    const issue = { id: "issue-a", projectId: "plan-a", kind: "feature", title: "导出文件",
      description: "", priority: "P1", acceptance: "可读", assignee: "甲", impact: "国内", reproSteps: [], relatedFiles: [] };
    api.collabIssueGet.mockResolvedValueOnce({ issue, evidence: [] }).mockResolvedValueOnce({
      issue: { ...issue, assignee: "乙", impact: "海外", acceptance: "中文文件可读", revision: 4 }, evidence: [],
    }).mockResolvedValue({
      issue: { ...issue, assignee: "乙", impact: "全部", acceptance: "中文文件可读", revision: 5 }, evidence: [],
    });
    api.queryLifecycleObject.mockResolvedValue({ item: { ...item, nativeRevision: 4 } });
    api.writeLifecycleIssue.mockRejectedValueOnce(new AppError("冲突", { code: "CONFLICT" })).mockResolvedValueOnce({});
    render(<LifecycleObjectDetail detail={{ item, description: "", relations: [], relationsTruncated: false }} readOnly={false}
      onClose={vi.fn()} onSelect={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "编辑" }));
    const editor = within(screen.getByRole("dialog", { name: "编辑" }));
    fireEvent.change(editor.getByLabelText("负责人"), { target: { value: "丙" } });
    fireEvent.change(editor.getByRole("textbox", { name: "影响范围" }), { target: { value: "全部" } });
    const save = editor.getByRole("button", { name: "确认" });
    fireEvent.click(save);
    fireEvent.click(await editor.findByText("读取最新版本并保留输入"));
    const owner = within(await editor.findByRole("group", { name: "负责人" }));
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(owner.getByText("采用最新内容"));
    expect(save).toHaveProperty("disabled", true);
    fireEvent.click(editor.getByText("保留我的输入"));
    expect(editor.getByRole("textbox", { name: "验收要求" })).toHaveProperty("value", "中文文件可读");
    fireEvent.click(save);
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenLastCalledWith(item.ref, 4, {
      kind: "edit", patch: expect.objectContaining({ assignee: "乙", impact: "全部", acceptance: "中文文件可读" }),
    }));
    expect(await screen.findByText("全部")).toBeTruthy();
    expect(api.collabIssueGet).toHaveBeenCalledTimes(3);
  });

  it("Bug 人工验证选中证据后原地回看，返回保留选择且不提交结论", async () => {
    const user = userEvent.setup(); const item = { ...lifecycleItem(), displayKind: "bug", actions: [{ id: "verify", enabled: true }] };
    const onChanged = vi.fn();
    api.collabIssueGet.mockResolvedValue({ issue: { id: "issue-a", projectId: "plan-a", reproSteps: [], relatedFiles: [] },
      supersededEvidenceIds: ["old"], evidence: [{ id: "old", title: "已失效的验收" },
        { id: "evidence-bug", kind: "regression", title: "供人工核对的回归证据" }] });
    render(<LifecycleObjectDetail detail={{ item, description: "", relations: [], relationsTruncated: false }} readOnly={false}
      onClose={vi.fn()} onSelect={vi.fn()} onChanged={onChanged} />);
    await user.click(await screen.findByRole("button", { name: "人工验证" }));
    const verification = screen.getByRole("dialog", { name: "人工验证" });
    expect(within(verification).queryByRole("button", { name: "查看所选回归证据" })).toBeNull();
    await user.click(within(verification).getByRole("combobox", { name: "回归证据" }));
    expect(screen.queryByRole("option", { name: "已失效的验收" })).toBeNull();
    await user.click(screen.getByRole("option", { name: "供人工核对的回归证据" }));
    const trigger = within(verification).getByRole("button", { name: "查看所选回归证据" }); await user.click(trigger);
    await screen.findByText(/实际结果：保留选择/);
    expect(screen.getByRole("dialog")).toBe(verification);
    expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "返回上一步" })).toBeDefined();
    expect(api.readDevelopmentEvidence).toHaveBeenCalledWith({ workspaceProjectId: "root-a", kind: "collab", id: "evidence-bug" });
    await user.click(screen.getByRole("button", { name: "返回Bug 人工验证" }));
    expect(within(verification).getByRole("combobox", { name: "回归证据" }).textContent).toContain("供人工核对的回归证据");
    expect(within(verification).getByRole("button", { name: "确认" })).toHaveProperty("disabled", false);
    expect(onChanged).not.toHaveBeenCalled();
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("逐条验收的每项所选证据可独立回看，返回保留备注、快照、结论与选择", async () => {
    const user = userEvent.setup(); const quality = lifecycleQuality(); quality.criteria = "第一项标准\n第二项标准";
    quality.evidence.push({ ...quality.evidence[0], kind: "handoff", id: "handoff-b", title: "第二项任务交接" });
    api.queryLifecycleQuality.mockResolvedValue(quality);
    render(<LifecycleQualityPanel workspaceProjectId="root-a" featureId="feature-a" readOnly={false}
      onClose={vi.fn()} onFeature={vi.fn()} onEvidence={vi.fn()} onChanged={vi.fn()} />);
    await user.click(await screen.findByRole("button", { name: "登记人工验收" }));
    fireEvent.change(screen.getByRole("textbox", { name: "适用代码或构建快照" }), { target: { value: "保留的代码快照" } });
    const first = screen.getByRole("group", { name: "第一项标准" }); const second = screen.getByRole("group", { name: "第二项标准" });
    expect(within(first).queryByRole("button", { name: "查看第 1 项所选证据" })).toBeNull();
    for (const [index, group, title] of [[1, first, "人工回归记录"], [2, second, "第二项任务交接"]] as const) {
      await user.click(within(group).getByRole("combobox", { name: `第 ${index} 项人工结论` }));
      await user.click(screen.getByRole("option", { name: "失败" }));
      await user.click(within(group).getByRole("combobox", { name: `第 ${index} 项证据` }));
      await user.click(screen.getByRole("option", { name: title }));
      fireEvent.change(within(group).getByRole("textbox", { name: "说明或豁免理由" }), { target: { value: `第${index}项未提交备注` } });
      const trigger = within(group).getByRole("button", { name: `查看第 ${index} 项所选证据` }); await user.click(trigger);
      await screen.findByText(/实际结果：保留选择/);
      expect(api.readDevelopmentEvidence).toHaveBeenLastCalledWith({ workspaceProjectId: "root-a", kind: index === 1 ? "acceptance" : "handoff", id: index === 1 ? "record-a" : "handoff-b" });
      await user.click(screen.getByRole("button", { name: "返回人工验收登记" }));
      expect(within(group).getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", `第${index}项未提交备注`);
      expect(within(group).getByRole("combobox", { name: `第 ${index} 项证据` }).textContent).toContain(title);
      expect(within(group).getByRole("combobox", { name: `第 ${index} 项人工结论` }).textContent).toContain("失败");
      await waitFor(() => expect(document.activeElement).toBe(trigger));
    }
    expect(screen.getByRole("textbox", { name: "适用代码或构建快照" })).toHaveProperty("value", "保留的代码快照");
    expect(within(first).getByRole("textbox", { name: "说明或豁免理由" })).toHaveProperty("value", "第1项未提交备注");
    expect(api.acceptLifecycleFeature).not.toHaveBeenCalled();
  });
});
