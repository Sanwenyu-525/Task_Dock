// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ConfirmGitReview, GitReviewPage, GitReviewPreview, GitReviewReceipt, GitReviewSelection, GitReviewTarget,
} from "../../../lib/developmentGitReview";
import { AppError } from "../../../lib/errors";
import { GitReviewButton } from "./GitReviewButton";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/errors", async original => ({
  ...await original<typeof import("../../../lib/errors")>(), invokeCommand: ipc,
}));

const task = { workspaceProjectId: "project-a", taskId: "task-1" };
const report = { ...task, handoffId: "handoff-a", reportId: "report-1" };
const props = { taskTitle: "修复中文导出", disabled: false, readOnly: false, onSaved: vi.fn() };
const summary = "已更新导出路径";
const taskEntry = "核对代码变更：" + props.taskTitle;
const reportEntry = "核对此报告的代码：" + summary + " · " + report.reportId;
const repo = { devProjectId: "dev-a", name: "工具", rootPath: "D:/work/export-a" };
const otherRepo = { ...repo, devProjectId: "dev-b", rootPath: "D:/work/export-b" };
const change = {
  integrationTaskId: "integration-101", module: "导出", owner: "worker-a",
  fromCommit: "acbd1234".repeat(5), toCommit: "efab4567".repeat(5), ledgerDigest: "d".repeat(64),
};
const otherChange = { ...change, integrationTaskId: "integration-102", toCommit: "efab4568".repeat(5) };
const path = "src/导出/中文文件名.ts";
const selection = { target: task, devProjectId: repo.devProjectId, integrationTaskId: change.integrationTaskId };
function page(overrides: Partial<GitReviewPage> = {}): GitReviewPage {
  return {
    target: task, readOnly: false, repositories: [repo], selectedDevProjectId: repo.devProjectId,
    candidates: [change, otherChange], candidatesSkipped: 0, candidatesUnavailable: null,
    candidatesTruncated: false, history: [], historyTruncated: false, ...overrides,
  };
}
function verified(target: GitReviewTarget = task): GitReviewPreview {
  return {
    previewToken: "verified-range-1", expiresAt: "2099-01-01T00:00:00Z",
    snapshot: {
      target, taskTitle: props.taskTitle, taskRevision: "2026-12-10T12:00:00Z",
      reportSummary: target.reportId ? summary : null, repository: repo, candidate: change,
      files: [{ status: "M", path }, { status: "A", path: "test/export.ts" }], filesTruncated: false,
    },
  };
}
function receipt(preview: GitReviewPreview, operationId: string): GitReviewReceipt {
  return { operationId, confirmedAt: "2026-12-12T06:00:00Z", snapshot: preview.snapshot };
}

const read = vi.fn<(request: { target: GitReviewTarget; devProjectId?: string }) => Promise<GitReviewPage>>();
const preview = vi.fn<(request: GitReviewSelection) => Promise<GitReviewPreview>>();
const save = vi.fn<(request: ConfirmGitReview) => Promise<GitReviewReceipt>>();
const unexpected = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue(page());
  preview.mockResolvedValue(verified());
  save.mockImplementation(async request => receipt(verified(request.selection.target), request.operationId));
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "development_lifecycle_git_reviews": return read(args.request);
      case "development_lifecycle_preview_git_review": return preview(args.selection);
      case "development_lifecycle_confirm_git_review": return save(args.request);
      default: unexpected(command); throw new Error(command);
    }
  });
});
afterEach(() => {
  cleanup();
  expect(unexpected).not.toHaveBeenCalled();
});

const button = (name: string | RegExp) => screen.findByRole("button", { name });
async function click(name: string | RegExp) {
  await userEvent.click(await button(name));
}
async function open(name = taskEntry) {
  await click(name);
  return screen.findByRole("dialog", { name: "代码变更核对" });
}
async function choose(name: string, option: RegExp) {
  await userEvent.click(await screen.findByRole("combobox", { name }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}
async function verify() {
  await choose("选择集成任务", /integration-101/);
  await click("核验变更");
}
const confirm = "确认并保存记录";
function expectCannotSave() {
  const submit = screen.queryByRole("button", { name: confirm });
  expect(submit === null || submit.hasAttribute("disabled")).toBe(true);
}

describe("代码变更核对", () => {
  it("台账截断时可用完整编号精确核验，切回列表后不能保存先前的预览", async () => {
    read.mockResolvedValueOnce(page({ candidatesTruncated: true }));
    const result = verified();
    result.snapshot.candidate = { ...change, integrationTaskId: "later-303" };
    preview.mockResolvedValueOnce(result);
    render(<GitReviewButton {...props} target={task} />);
    await open();
    await click("按编号核验");
    const id = screen.getByRole("textbox", { name: "完整集成任务编号" });
    fireEvent.change(id, { target: { value: "../invalid" } });
    expect((await button("核验变更")).hasAttribute("disabled")).toBe(true);
    fireEvent.change(id, { target: { value: "later-303" } });
    await click("核验变更");
    await button(confirm);
    expect(preview).toHaveBeenCalledWith({ ...selection, integrationTaskId: "later-303" });
    await click("返回候选列表");
    expectCannotSave();
    expect(save).not.toHaveBeenCalled();
  });

  it("按需读取单仓任务，手选核验后展示完整提交和截断的文件摘要，明确确认才写入", async () => {
    const result = verified();
    result.snapshot.filesTruncated = true;
    preview.mockResolvedValueOnce(result);
    save.mockImplementationOnce(async request => receipt(result, request.operationId));
    render(<GitReviewButton {...props} target={task} />);
    expect(read).not.toHaveBeenCalled();
    const dialog = await open();
    expect(read.mock.calls).toEqual([[{ target: task }]]);
    await choose("选择集成任务", /integration-101/);
    expectCannotSave();
    expect(preview).not.toHaveBeenCalled();
    await click("核验变更");
    await button(confirm);
    expect(preview.mock.calls).toEqual([[selection]]);
    for (const value of [change.fromCommit, change.toCommit, path, "test/export.ts", repo.rootPath]) {
      expect(dialog.textContent).toContain(value);
    }
    expect(dialog.textContent).toContain("文件列表已截断，仅显示前 2 项");
    const files = within(screen.getByRole("list", { name: "变更文件" }));
    expect(files.getAllByRole("listitem").map(item => item.textContent)).toEqual(["修改" + path, "新增test/export.ts"]);
    expect(save).not.toHaveBeenCalled();
    await click(confirm);
    await screen.findByText(/已保存核对记录/);
    const operationId = save.mock.calls[0][0].operationId;
    expect(operationId).toBeTruthy();
    expect(save.mock.calls).toEqual([[{ selection, previewToken: result.previewToken, operationId, confirmed: true }]]);
    expect(props.onSaved).toHaveBeenCalledWith(receipt(result, operationId));
    expect((await button(/integration-101/)).getAttribute("aria-expanded")).toBe("true");
    expect(dialog.textContent).toContain(path);
  });

  it("报告保留交接和报告编号，按路径选择同名仓库，按编号选择同名集成任务，重开可查历史", async () => {
    const repositories = [repo, otherRepo];
    const initial = page({ target: report, repositories, selectedDevProjectId: null, candidates: [] });
    const result = verified(report);
    result.snapshot.repository = otherRepo;
    result.snapshot.candidate = otherChange;
    read.mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(page({ target: report, repositories, selectedDevProjectId: otherRepo.devProjectId }));
    preview.mockResolvedValueOnce(result);
    save.mockImplementationOnce(async request => receipt(result, request.operationId));
    render(<GitReviewButton {...props} target={report} reportSummary={summary} />);
    await open(reportEntry);
    expectCannotSave();
    await choose("选择仓库", /export-b/);
    await choose("选择集成任务", /integration-102/);
    expect(read.mock.calls).toEqual([[{ target: report }], [{ target: report, devProjectId: otherRepo.devProjectId }]]);
    await click("核验变更");
    const selected = { target: report, devProjectId: otherRepo.devProjectId, integrationTaskId: otherChange.integrationTaskId };
    expect(preview.mock.calls).toEqual([[selected]]);
    await click(confirm);
    await screen.findByText(/已保存核对记录/);
    expect(save.mock.calls[0][0].selection).toEqual(selected);
    await click("关闭");
    read.mockResolvedValueOnce({ ...initial, history: [receipt(result, save.mock.calls[0][0].operationId)] });
    const dialog = await open(reportEntry);
    const history = await button(/integration-102/);
    expect(history.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(history);
    expect(history.getAttribute("aria-expanded")).toBe("true");
    const details = await button("任务与台账详情");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("list", { name: "变更文件" }).textContent).toContain(path);
    expect(screen.getByText(otherChange.fromCommit).closest("[hidden]")).toBeNull();
    expect(screen.getByText(otherChange.toCommit).closest("[hidden]")).toBeNull();
    await userEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(report.handoffId).closest("[hidden]")).toBeNull();
    expect(screen.getByText(save.mock.calls[0][0].operationId).closest("[hidden]")).toBeNull();
    for (const value of [report.handoffId, report.reportId, summary, otherRepo.rootPath, otherChange.toCommit, path]) {
      expect(dialog.textContent).toContain(value);
    }
    expect(save).toHaveBeenCalledOnce();
    expect(preview).toHaveBeenCalledOnce();
  });

  it.each([true, false])("前端或后端任一标记只读时仅查看历史，前端只读标识为 %s", async readOnly => {
    read.mockResolvedValueOnce(page({ readOnly: !readOnly, history: [receipt(verified(), "previous")] }));
    render(<GitReviewButton {...props} target={task} readOnly={readOnly} count={1} />);
    const dialog = await open(readOnly ? "查看代码变更：" + props.taskTitle : taskEntry);
    await click(/integration-101/);
    expect(dialog.textContent).toContain(path);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("button", { name: "核验变更" })).toBeNull();
    expectCannotSave();
    expect(preview).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("区分无仓库、无候选和台账不可读，刷新后可继续核验", async () => {
    read.mockResolvedValueOnce(page({ repositories: [], selectedDevProjectId: null, candidates: [] }))
      .mockResolvedValueOnce(page({ candidates: [] }))
      .mockResolvedValueOnce(page({ candidates: [], candidatesUnavailable: "目录不可读" }));
    render(<GitReviewButton {...props} target={task} />);
    await open();
    for (const reason of [/当前项目没有关联仓库/, /此仓库暂无可核验的集成任务/, /目录不可读/]) {
      await screen.findByText(reason);
      expectCannotSave();
      await click("刷新记录");
    }
    await verify();
    await button(confirm);
    expect(read).toHaveBeenCalledTimes(4);
    expect(save).not.toHaveBeenCalled();
  });

  it("核验失败可重新读取，两端无净文件变化时禁止保存", async () => {
    const empty = verified();
    empty.snapshot.files = [];
    preview.mockRejectedValueOnce(new Error("仓库无法读取")).mockResolvedValueOnce(empty);
    render(<GitReviewButton {...props} target={task} />);
    await open();
    await verify();
    await screen.findByText(/核验失败/);
    expectCannotSave();
    await click("重新读取");
    await verify();
    await screen.findByText(/没有净文件变化/);
    expectCannotSave();
    expect(save).not.toHaveBeenCalled();
  });

  it("拒绝同交接其他报告的历史，重读后也不能确认范围不符的核验结果", async () => {
    const unrelated = verified({ ...report, reportId: "other-report" });
    read.mockResolvedValueOnce(page({ target: report, history: [receipt(unrelated, "unrelated")] }))
      .mockResolvedValueOnce(page({ target: report }));
    const stale = verified(report);
    stale.snapshot.candidate = { ...change, toCommit: otherChange.toCommit };
    preview.mockResolvedValueOnce(stale);
    render(<GitReviewButton {...props} target={report} reportSummary={summary} />);
    await open(reportEntry);
    expect((await screen.findByRole("alert")).textContent).toContain("不一致");
    expect(screen.queryByText(path)).toBeNull();
    await click("重新读取");
    await verify();
    expect((await screen.findByRole("alert")).textContent).toContain("不一致");
    expect(screen.queryByText(path)).toBeNull();
    expectCannotSave();
    expect(save).not.toHaveBeenCalled();
  });

  it("改选后清除预览，确认冲突必须重新读取和核验，不能沿用旧令牌或重放", async () => {
    save.mockRejectedValueOnce(new AppError("台账已变化", { code: "CONFLICT" }));
    render(<GitReviewButton {...props} target={task} />);
    await open();
    await verify();
    await button(confirm);
    await choose("选择集成任务", /integration-102/);
    expect(screen.queryByText(path)).toBeNull();
    expectCannotSave();
    await verify();
    await click(confirm);
    await button("重新读取");
    expectCannotSave();
    expect(screen.queryByRole("button", { name: "重试原请求" })).toBeNull();
    await click("重新读取");
    expectCannotSave();
    preview.mockResolvedValueOnce({ ...verified(), previewToken: "verified-range-2" });
    await verify();
    await click(confirm);
    await screen.findByText(/已保存核对记录/);
    expect(read).toHaveBeenCalledTimes(2);
    expect(save.mock.calls.map(([request]) => request.previewToken)).toEqual(["verified-range-1", "verified-range-2"]);
    expect(save.mock.calls[1][0].operationId).not.toEqual(save.mock.calls[0][0].operationId);
  });

  it("确认中防连点，响应超时后仅重放同一份请求，成功只通知一次", async () => {
    let fail!: (error: Error) => void;
    save.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
    render(<GitReviewButton {...props} target={task} />);
    await open();
    await verify();
    const submit = await button(confirm);
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(save).toHaveBeenCalledOnce();
    const original = structuredClone(save.mock.calls[0][0]);
    await act(async () => { fail(new AppError("确认响应丢失", { code: "TIMEOUT" })); });
    await button("重试原请求");
    expectCannotSave();
    expect(props.onSaved).not.toHaveBeenCalled();
    await click("关闭");
    await open();
    expect(read).toHaveBeenCalledOnce();
    expect(screen.getByRole("combobox", { name: "选择集成任务" }).hasAttribute("disabled")).toBe(true);
    await click("重试原请求");
    await screen.findByText(/已保存核对记录/);
    expect(save.mock.calls).toEqual([[original], [original]]);
    expect(preview).toHaveBeenCalledOnce();
    expect(props.onSaved).toHaveBeenCalledOnce();
  });

  it("切换项目后忽略同任务编号的旧核验结果", async () => {
    let finish!: (value: GitReviewPreview) => void;
    preview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(<GitReviewButton {...props} target={task} />);
    await open();
    await verify();
    expect(preview).toHaveBeenCalledOnce();
    const next = { ...task, workspaceProjectId: "project-b" };
    read.mockResolvedValueOnce(page({ target: next }));
    view.rerender(<GitReviewButton {...props} target={next} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await open();
    await act(async () => { finish(verified()); });
    expect(read).toHaveBeenLastCalledWith({ target: next });
    expect(screen.queryByText(path)).toBeNull();
    expectCannotSave();
    expect(save).not.toHaveBeenCalled();
  });

  it("同一交接切换报告后，迟到的保存回执不写入新报告的历史或回调", async () => {
    let finish!: (value: GitReviewReceipt) => void;
    const next = { ...report, reportId: "report-2" };
    read.mockResolvedValueOnce(page({ target: report })).mockResolvedValueOnce(page({ target: next }));
    preview.mockResolvedValueOnce(verified(report));
    save.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(<GitReviewButton {...props} target={report} reportSummary={summary} />);
    await open(reportEntry);
    await verify();
    await click(confirm);
    expect(save).toHaveBeenCalledOnce();
    view.rerender(<GitReviewButton {...props} target={next} reportSummary={summary} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    const dialog = await open("核对此报告的代码：" + summary + " · " + next.reportId);
    await act(async () => { finish(receipt(verified(report), save.mock.calls[0][0].operationId)); });
    expect(dialog.textContent).toContain("还没有核对记录");
    expect(dialog.textContent).not.toContain(path);
    expect(props.onSaved).not.toHaveBeenCalled();
    expectCannotSave();
  });
});

// 直接覆盖核对记录中的评审步骤，不以文件清单代替差异。
describe("人工代码评审", () => {
  it.each(["approve", "changes_requested"])("检查差异并提交 %s，回读最新决定", async verdict => {
    const { CodeReviewPanel } = await import("./CodeReviewPanel");
    const key = { target: report, receiptId: "checked" };
    const detail = { current: true, patch: "diff --git a/export b/export", digest: "digest",
      decision: null, correction: { toCommit: change.fromCommit, note: "检查空文件" } };
    const saved = { verdict, actor: "本机", at: "2026-12-27T00:00:00Z", note: "已检查空文件" };
    ipc.mockResolvedValueOnce(detail).mockResolvedValueOnce(saved).mockResolvedValueOnce({ ...detail, decision: saved });
    render(<CodeReviewPanel reviewKey={key} readOnly={false} />);
    await click("查看差异与评审");
    expect(await screen.findByText(/diff --git/)).toBeTruthy();
    expect(screen.getByText(/上次退回/)).toBeTruthy();
    expect((await button("通过代码评审")).hasAttribute("disabled")).toBe(true);
    expect((await button("退回整改")).hasAttribute("disabled")).toBe(true);
    fireEvent.change(screen.getByLabelText(/评审意见/), { target: { value: saved.note } });
    if (verdict === "approve") fireEvent.click(screen.getByRole("checkbox"));
    await click(verdict === "approve" ? "通过代码评审" : "退回整改");
    expect(await screen.findByText(saved.note)).toBeTruthy();
    expect(ipc).toHaveBeenCalledWith("development_code_decide", { input: expect.objectContaining({
      key, expectedDigest: "digest", note: saved.note, verdict,
    }) });
    expect(screen.queryByText("通过代码评审")).toBeNull();
  });

  it("旧提交和不可核验的差异不提供审批按钮", async () => {
    const { CodeReviewPanel } = await import("./CodeReviewPanel");
    ipc.mockResolvedValueOnce({ current: false, reason: "提交已变化", patch: null, digest: null });
    render(<CodeReviewPanel reviewKey={{ target: task, receiptId: "old" }} readOnly={false} />);
    await click("查看差异与评审");
    expect(await screen.findByText("提交已变化")).toBeTruthy();
    expect(screen.queryByText("通过代码评审")).toBeNull();
  });
});

it("用最后一条核对记录继续加载历史，保留当前记录", async () => {
  read.mockResolvedValueOnce(page({ history: [receipt(verified(), "new")], historyTruncated: true }))
    .mockResolvedValueOnce(page({ history: [receipt(verified(), "old")] }));
  render(<GitReviewButton {...props} target={task} />);
  await open();
  await click("加载更早的核对记录");
  expect(await screen.findByText(/本任务的核对记录 · 2/)).toBeTruthy();
  expect(ipc).toHaveBeenCalledWith("development_lifecycle_git_reviews", {
    request: { target: task, devProjectId: repo.devProjectId }, beforeId: "new",
  });
  expect(screen.queryByText("加载更早的核对记录")).toBeNull();
});
