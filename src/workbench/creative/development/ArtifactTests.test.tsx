// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactTests } from "./ArtifactTests";
import { LifecycleIssueDialog } from "./lifecycle/LifecycleIssueDialog";
import BuildTracePanel from "./BuildTracePanel";
import type { ArtifactTestPage, ArtifactTestPreview, ArtifactTestRun, ConfirmArtifactTest } from "./artifactTestApi";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
afterEach(() => { cleanup(); invoke.mockReset(); });

const target = { workspaceProjectId: "workspace", devProjectId: "client", buildId: "desktop-02",
  ledgerDigest: "1".repeat(64), artifactName: "client.exe" };
const props = { target, repoName: "客户端", readOnly: false, onClose: vi.fn() };
const current = { commit: "a".repeat(40), artifact: { name: target.artifactName, bytes: 123, sha256: "2".repeat(64) } };
const sourceName = "run-02";
const page: ArtifactTestPage = {
  target, current, readOnly: false, unavailableReason: null, sources: [sourceName],
  sourcesTruncated: false, sourcesError: null, history: [], historyTruncated: false,
};
const preview: ArtifactTestPreview = {
  previewToken: "preview-token", expiresAt: "2026-12-12T12:15:00Z",
  snapshot: { target, current, report: {
    sourceName, reportFile: "results.json", command: "vitest run", exitCode: 1, channel: "automated",
    observedAt: "2026-12-12T12:00:00Z", manifestSha256: "3".repeat(64), reportSha256: "4".repeat(64),
    passed: 1, failed: 1, skipped: 1, total: 20, verdict: "fail",
    assertions: [{ name: "打开", status: "passed" }, { name: "导入", status: "failed" }, { name: "导出", status: "skipped" }],
  } },
};
const run: ArtifactTestRun = {
  operationId: "old", snapshot: preview.snapshot, receivedAt: "2026-12-12T12:02:00Z",
  targetBinding: "operator_declared", provenance: "operator_imported_report",
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const confirm = "确认关联测试记录";
const selection = { target, sourceName };

describe("制品失败用例", () => {
  const failure = { workspaceProjectId: target.workspaceProjectId, runId: run.operationId, assertionName: "导入" };
  const plan = { id: "plan", title: "当前计划", archived: false, active: true };
  const intake = { workspaceProjectId: target.workspaceProjectId, plans: [plan], bug: true,
    failureSource: { failure, run }, onClose: vi.fn(), onCreated: vi.fn() };
  const checked = { workspaceProjectId: target.workspaceProjectId, planningProjectId: plan.id, previewToken: "signed",
    previewedAt: run.receivedAt, scope: { kind: "bug", total: 0, scanned: 0 }, candidates: [] };

  it("仅已保存的失败用例显示关联入口，并按执行和完整名称回显统计", async () => {
    invoke.mockResolvedValueOnce({ ...page, history: [run], failureBugCounts: [
      { runId: "other", assertionName: "导入", count: 7 },
      { runId: run.operationId, assertionName: "导入", count: 2 },
    ] });
    render(<ArtifactTests {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: /与当前文件一致/ }));
    expect(screen.getAllByRole("button", { name: /关联 Bug/ })).toEqual([button("已关联 Bug · 2 · 导入")]);
  });

  it("从制品历史进入失败关联再逐步返回，保留展开记录并只显示一个弹窗", async () => {
    const user = userEvent.setup();
    invoke.mockResolvedValueOnce({ ...page, history: [run] })
      .mockResolvedValue({ failure, readOnly: false, bugs: [], truncated: false });
    render(<ArtifactTests {...props} />);
    const panel = screen.getByRole("dialog");
    await user.click(await screen.findByRole("button", { name: /与当前文件一致/ }));
    const link = button("关联 Bug · 导入");
    await user.click(link);
    await screen.findByText("此用例尚未关联 Bug。");
    expect(screen.getByRole("dialog", { name: "失败用例关联的 Bug" })).toBe(panel);
    expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog", { name: "制品测试记录" })).toBe(panel);
    expect(document.activeElement).toBe(link);
  });

  it("从失败断言登记时仅在查重确认后调用绑定接口，回执未知时重试同一请求", async () => {
    invoke.mockResolvedValueOnce(checked).mockRejectedValueOnce(new Error("回执未送达"))
      .mockResolvedValueOnce({ issue: { id: "new", kind: "bug", projectId: plan.id }, duplicateCandidates: [], idempotentReplay: true });
    render(<LifecycleIssueDialog {...intake} />);
    expect((screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement).value).toBe("导入");
    expect(screen.getByText("报告 run-02/results.json")).toBeTruthy();
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(button("检查相似 Bug"));
    const submit = await screen.findByRole("button", { name: "确认创建并关联 Bug" });
    const input = invoke.mock.calls[0][1].input;
    expect(invoke.mock.calls).toEqual([["development_failure_bug_preview", { failure, planningProjectId: plan.id, input }]]);
    expect(input.clientRequestId).toBeTruthy();
    expect(input.kind).toBe("bug");
    expect(input.description).toBe("");
    expect(input.title).toBe("导入");
    fireEvent.click(submit);
    await screen.findByRole("alert");
    expect(intake.onCreated).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await screen.findByText("未发现相似 Bug。你仍需确认后才会创建新记录。");
    expect(invoke.mock.calls[1]).toEqual(["development_failure_bug_create", { failure, planningProjectId: plan.id, input,
      confirmation: { previewToken: "signed", confirmed: true } }]);
    expect(invoke.mock.calls[2]).toEqual(invoke.mock.calls[1]);
    expect(intake.onCreated).toHaveBeenCalledWith(expect.objectContaining({ id: "new" }), 0);
  });

  it("同名断言切换执行后不能复用原预览", async () => {
    invoke.mockResolvedValueOnce(checked);
    const view = render(<LifecycleIssueDialog {...intake} />);
    fireEvent.click(button("检查相似 Bug"));
    await screen.findByRole("button", { name: "确认创建并关联 Bug" });
    view.rerender(<LifecycleIssueDialog {...intake} failureSource={{
      failure: { ...failure, runId: "next" }, run: { ...run, operationId: "next" } }} />);
    expect(screen.queryByRole("button", { name: "确认创建并关联 Bug" })).toBeNull();
    expect(button("检查相似 Bug")).toBeTruthy();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});

async function prepareConfirm() {
  invoke.mockResolvedValueOnce(page).mockResolvedValueOnce(preview);
  render(<ArtifactTests {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "预览报告" }));
  return screen.findByRole("button", { name: confirm });
}

describe("制品测试记录", () => {
  it("键盘选择来源、预览失败明细和核验摘要，切换来源撤销预览，全程不写入", async () => {
    const user = userEvent.setup();
    invoke.mockResolvedValueOnce({ ...page, sources: ["run-01", sourceName] }).mockResolvedValueOnce(preview);
    render(<ArtifactTests {...props} />);
    expect(screen.getByRole("dialog", { name: "制品测试记录" })).toBeTruthy();
    const select = await screen.findByRole("combobox", { name: "报告来源" });
    expect(button("预览报告").hasAttribute("disabled")).toBe(true);
    select.focus();
    await user.keyboard("{Enter}{End}{Enter}");
    button("预览报告").focus();
    await user.keyboard("{Enter}");
    await screen.findByText("所选测试失败 · 通过 1 · 失败 1 · 跳过 1");
    expect(screen.getByText(/指定的 3 项，整份报告共 20 项/)).toBeTruthy();
    expect(screen.getByRole("list", { name: "所选测试结果" }).textContent).toContain("失败导入");
    expect(screen.queryByRole("button", { name: /关联 Bug/ })).toBeNull();
    expect(screen.getByText(/退出码 1/)).toBeTruthy();
    expect(screen.getByText(/无法证明运行器实际使用了此制品/)).toBeTruthy();
    const details = button("查看核验详情");
    details.focus();
    await user.keyboard("{Enter}");
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(preview.snapshot.report.reportSha256)).toBeTruthy();
    expect(button(confirm)).toBeTruthy();
    select.focus();
    await user.keyboard("{Enter}{Home}{Enter}");
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
    expect(invoke.mock.calls).toEqual([
      ["development_artifact_tests", { target }], ["development_artifact_test_preview", { selection }],
    ]);
  });

  it("连点只确认一次，结果未知时锁定来源，重放相同请求后重新读取并展开失败记录", async () => {
    const save = await prepareConfirm();
    let reject!: (reason: Error) => void;
    invoke.mockReturnValueOnce(new Promise((_, fail) => { reject = fail; }));
    fireEvent.click(save);
    fireEvent.click(save);
    expect(invoke).toHaveBeenCalledTimes(3);
    const request: ConfirmArtifactTest = invoke.mock.calls[2][1].request;
    expect(request).toEqual({ operationId: expect.stringMatching(/.+/), selection,
      previewToken: preview.previewToken, acknowledgeOperatorBinding: true });
    await act(async () => reject(new Error("回执超时")));
    expect(screen.getByRole("alert").textContent).toContain("保存结果未知");
    expect(screen.getByRole("combobox").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "重新读取" })).toBeNull();
    const receipt = { ...run, operationId: request.operationId };
    invoke.mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...page, history: [receipt] });
    fireEvent.click(button("重试原请求"));
    await screen.findByText("历史记录 · 1 条");
    expect(invoke.mock.calls.slice(2)).toEqual([
      ["development_artifact_test_confirm", { request }], ["development_artifact_test_confirm", { request }],
      ["development_artifact_tests", { target }],
    ]);
    expect(screen.getByRole("status").textContent).toContain("已关联测试记录");
    expect(button(/与当前文件一致.*run-02.*所选测试失败/).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("list", { name: "所选测试结果" }).textContent).toContain("失败导入");
  });

  it("明确冲突后丢弃令牌，只允许重新读取再预览", async () => {
    const save = await prepareConfirm();
    invoke.mockRejectedValueOnce({ code: "CONFLICT", message: "清单已变化" }).mockResolvedValueOnce(page);
    fireEvent.click(save);
    expect((await screen.findByRole("alert")).textContent).toContain("请重新读取并预览");
    expect(screen.queryByRole("button", { name: /重试原请求|确认关联测试记录/ })).toBeNull();
    fireEvent.click(button("重新读取"));
    await screen.findByRole("button", { name: "预览报告" });
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
  });

  it.each([true, false])("项目或后端只读时允许查阅旧记录，同名制品替换后仅标历史（项目只读 %s）", async readOnly => {
    invoke.mockResolvedValueOnce({ ...page, readOnly: !readOnly, history: [run],
      current: { ...current, artifact: { ...current.artifact, sha256: "5".repeat(64) } } });
    render(<ArtifactTests {...props} readOnly={readOnly} />);
    fireEvent.click(await screen.findByRole("button", { name: /仅历史.*run-02/ }));
    expect(screen.getByText(/台账、提交或文件已变化/)).toBeTruthy();
    expect(screen.getByRole("list", { name: "所选测试结果" })).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: /预览报告|确认关联测试记录|与当前文件一致/ })).toBeNull();
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("区分读取失败、报告为空和当前制品无法核验，保留可查的历史", async () => {
    invoke.mockRejectedValueOnce(new Error("读取超时")).mockResolvedValueOnce({ ...page, sources: [] })
      .mockResolvedValueOnce({ ...page, current: null, unavailableReason: "文件不存在", history: [run] });
    render(<ArtifactTests {...props} />);
    expect((await screen.findByRole("alert")).textContent).toContain("读取失败");
    fireEvent.click(button("重新读取"));
    await screen.findByText("未发现测试报告。");
    expect(screen.getByText(/builds\/desktop-02\/test-reports\/.*manifest.json/)).toBeTruthy();
    expect(screen.getByText(/还没有关联测试记录/)).toBeTruthy();
    fireEvent.click(button("重新读取"));
    expect((await screen.findByRole("alert")).textContent).toContain("文件不存在");
    expect(button(/仅历史/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "预览报告" })).toBeNull();
  });

  it("同号构建切换仓库后忽略迟到的旧预览", async () => {
    let resolve!: (value: ArtifactTestPreview) => void;
    const other = { ...target, devProjectId: "core" };
    invoke.mockResolvedValueOnce(page).mockReturnValueOnce(new Promise(done => { resolve = done; }))
      .mockResolvedValueOnce({ ...page, target: other, sources: [] });
    const view = render(<ArtifactTests {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "预览报告" }));
    view.rerender(<ArtifactTests {...props} target={other} repoName="公共库" />);
    await screen.findByText("未发现测试报告。");
    await act(async () => resolve(preview));
    expect(invoke).toHaveBeenLastCalledWith("development_artifact_tests", { target: other });
    expect(screen.queryByRole("button", { name: confirm })).toBeNull();
    expect(screen.queryByText(/所选测试失败/)).toBeNull();
  });

  it("截断且没有目录可列时仍可精确输入，附带的空白清单不会虚构执行结果", async () => {
    invoke.mockResolvedValueOnce({ ...page, sources: [], sourcesTruncated: true }).mockResolvedValueOnce(preview);
    render(<ArtifactTests {...props} />);
    await screen.findByText(/扫描已截断/);
    expect(screen.queryByText("未发现测试报告。")).toBeNull();
    fireEvent.click(button("如何添加报告"));
    const template = JSON.parse(screen.getByText(/taskdock-artifact-test\/v1/).textContent!);
    expect(template).toMatchObject({ artifact: current.artifact, buildId: target.buildId, exitCode: null, artifactAssertions: [] });
    fireEvent.change(screen.getByLabelText("报告来源"), { target: { value: sourceName } });
    fireEvent.click(button("预览报告"));
    await screen.findByRole("button", { name: confirm });
    expect(invoke).toHaveBeenLastCalledWith("development_artifact_test_preview", { selection });
  });

  it("构建详情按需核验选中文件，目录不开放导入，关闭后焦点回到原文件", async () => {
    const user = userEvent.setup();
    const repo = { devProjectId: target.devProjectId, repoRoot: "D:/work", repoName: props.repoName, available: true };
    const build = { ...repo, id: target.buildId, ledgerDigest: target.ledgerDigest, status: "succeeded",
      snapshot: "snap-1", commit: current.commit, dirty: false, exitCode: 0, tasks: [], artifacts: [
        { ...current.artifact, kind: "file", files: null },
        { ...current.artifact, name: "second.zip", kind: "file", files: null },
        { name: "dist", kind: "dir", files: 1, bytes: 100, sha256: null },
      ] };
    invoke.mockImplementation(async (command: string, args: Record<string, unknown>) => {
      if (command === "dws_build_trace") return { trace: { ledgerAvailable: true, sources: [repo], builds: [build], tasks: [],
        snapshots: [], links: [], acceptanceRecords: [], acceptanceTasksTotal: 0, acceptanceTasksCovered: 0 } };
      if (command === "dws_development_summary") return { summary: { projectId: target.workspaceProjectId, tasks: [] } };
      if (command === "dws_build_commit") return { ...args, verification: { state: "unavailable", reason: "不可用",
        declaredCommit: current.commit, snapshotId: "snap-1", gitCommit: null, snapshotCommit: null, observedAt: run.receivedAt } };
      if (command === "development_artifact_tests") return page;
      throw new Error(command);
    });
    render(<BuildTracePanel projectId={target.workspaceProjectId} projectName="桌面应用" kind="development"
      archived={false} rootPath={null} rootExists={false} devProjectId={null} onNotice={vi.fn()} switchModule={vi.fn()} />);
    const entry = await screen.findByRole("button", { name: "测试记录：client.exe" });
    expect(screen.getAllByRole("button", { name: /^测试记录：/ })).toHaveLength(2);
    expect(screen.getByText("仅支持文件测试")).toBeTruthy();
    expect(invoke.mock.calls.some(([cmd]) => cmd === "development_artifact_tests")).toBe(false);
    await user.click(entry);
    await screen.findByRole("button", { name: "预览报告" });
    expect(invoke).toHaveBeenCalledWith("development_artifact_tests", { target });
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(entry);
  });
});

describe("本机制品自动化", () => {
  it("运行后回读失败断言，复测绑定上一次执行且不重复启动", async () => {
    const local = { ...run, provenance: "local_vitest", targetBinding: "runner_argument" };
    invoke.mockResolvedValueOnce(page)
      .mockImplementationOnce(async (_command, args) => ({ ...local, operationId: args.input.operationId }))
      .mockImplementationOnce(async () => {
        const operationId = invoke.mock.calls[1][1].input.operationId;
        return { ...page, latestLocalId: operationId, history: [{ ...local, operationId }] };
      })
      .mockRejectedValueOnce(new Error("已取消测试"));
    render(<ArtifactTests {...props} />);
    const launch = await screen.findByRole("button", { name: "运行制品测试" });
    fireEvent.click(launch);
    fireEvent.click(launch);
    expect(await screen.findByText(/本机测试失败/)).toBeTruthy();
    const next = await screen.findByRole("button", { name: "重新测试制品" });
    expect(invoke.mock.calls[1][0]).toBe("development_artifact_test_run");
    expect(invoke.mock.calls[1][1].input.previousId).toBeNull();
    fireEvent.click(next);
    expect(await screen.findByText(/已取消测试/)).toBeTruthy();
    expect(invoke.mock.calls[3][1].input.previousId).toBe(invoke.mock.calls[1][1].input.operationId);
  });
  it("归档制品不允许从历史执行复测", async () => {
    invoke.mockResolvedValueOnce({ ...page, readOnly: true, latestLocalId: "previous" });
    render(<ArtifactTests {...props} />);
    await screen.findByText(/已核验文件与提交/);
    expect(screen.queryByText("重新测试制品")).toBeNull();
    expect(screen.queryByText("运行制品测试")).toBeNull();
  });
});
