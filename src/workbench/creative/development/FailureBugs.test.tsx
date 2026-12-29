// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRef } from "../../../lib/developmentLifecycle";
import type { ArtifactTestRun } from "./artifactTestApi";
import type { LinkedBug } from "./failureBugApi";
import { FailureBugs } from "./FailureBugs";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage } from "./lifecycle/lifecycleFixtures.testHelpers";

const { invoke, query } = vi.hoisted(() => ({ invoke: vi.fn(), query: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
vi.mock("../../../lib/errors", async (original) => ({
  ...await original<typeof import("../../../lib/errors")>(), invokeCommand: query,
}));
vi.mock("./lifecycle/LifecycleIssueDialog", () => ({ LifecycleIssueDialog: () => null }));
vi.mock("./FailureBugDetail", () => ({
  FailureBugDetail: ({ target, readOnly, onClose }: { target: EntityRef; readOnly: boolean; onClose: () => void }) =>
    <button type="button" aria-label="关闭详情" onClick={onClose}>{JSON.stringify({ target, readOnly })}</button>,
}));

const failure = { workspaceProjectId: "root-a", runId: "run-a", assertionName: "导入" };
const target = { workspaceProjectId: failure.workspaceProjectId, devProjectId: "client", buildId: "desktop",
  ledgerDigest: "1".repeat(64), artifactName: "client.exe" };
const run: ArtifactTestRun = {
  operationId: failure.runId, receivedAt: FIXTURE_TIME, targetBinding: "operator_declared", provenance: "operator_imported_report",
  snapshot: { target, current: { commit: "a".repeat(40), artifact: { name: target.artifactName, bytes: 123, sha256: "2".repeat(64) } },
    report: { sourceName: "vitest", reportFile: "result.json", command: "vitest run", exitCode: 1, channel: "automated",
      observedAt: FIXTURE_TIME, manifestSha256: "3".repeat(64), reportSha256: "4".repeat(64),
      passed: 0, failed: 1, skipped: 0, total: 1, verdict: "fail", assertions: [{ name: failure.assertionName, status: "failed" }] } },
};
const props = { run, assertionName: failure.assertionName, readOnly: false, onClose: vi.fn(), onLinked: vi.fn() };
const item = { ...lifecycleItem("issue", "bug-a", "导入空文件崩溃"), displayKind: "bug" };
const page = lifecyclePage([item]);
const history = { failure, readOnly: false, bugs: [], truncated: false };
const receipt = { failure, bugId: item.ref.id, planningProjectId: "plan-a", linkedAt: FIXTURE_TIME };
const bug: LinkedBug = { ...receipt, title: item.title, revision: 4, status: "verified", priority: "P1",
  resolution: "增加空文件检查", verification: { evidenceId: "check", title: "空文件回归通过", verifiedAt: FIXTURE_TIME } };
const button = (name: string) => screen.getByRole("button", { name });
const choose = "关联已有 Bug";

beforeEach(() => {
  invoke.mockResolvedValue(history);
  query.mockResolvedValue(page);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

async function startSelection() {
  const view = render(<FailureBugs {...props} />);
  await waitFor(() => expect(button(choose).hasAttribute("disabled")).toBe(false));
  fireEvent.click(button(choose));
  return view;
}

describe("失败用例关联 Bug", () => {
  it.each(["项目", "关联记录", "工作项"])("%s只读仍可查看验证记录和对应 Bug 详情，关闭后重读", async source => {
    invoke.mockResolvedValue({ ...history, bugs: [bug], readOnly: source === "关联记录" });
    query.mockResolvedValue({ ...page, readOnly: source === "工作项" });
    render(<FailureBugs {...props} readOnly={source === "项目"} />);
    const list = await screen.findByRole("list", { name: "已关联 Bug" });
    expect(list.textContent).toContain("已验证 · P1");
    expect(list.textContent).toContain(bug.resolution);
    expect(list.textContent).toContain("空文件回归通过");
    expect(screen.getByText(/本次用例结果仍为失败/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /关联已有 Bug|新建 Bug/ })).toBeNull();
    fireEvent.click(button("查看详情"));
    invoke.mockResolvedValue(history);
    const detail = button("关闭详情");
    expect(JSON.parse(detail.textContent!)).toEqual({ target: item.ref, readOnly: true });
    fireEvent.click(detail);
    await screen.findByText("此用例尚未关联 Bug。");
    expect(invoke).toHaveBeenLastCalledWith("development_failure_bugs", { failure });
  });

  it("排除已归档和非 Bug，已关联条目不能重复选择，按计划和关键词查找后取消不写入", async () => {
    const user = userEvent.setup();
    const other = { ...lifecycleItem("issue", "bug-b", "导入乱码"), displayKind: "bug" };
    invoke.mockResolvedValue({ ...history, bugs: [bug] });
    query.mockResolvedValueOnce(lifecyclePage([item, lifecycleItem(), { ...other, archived: true }]))
      .mockResolvedValue(lifecyclePage([other]));
    await startSelection();
    expect(button("已关联").hasAttribute("disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "关联" })).toBeNull();
    screen.getByRole("combobox", { name: "计划范围" }).focus();
    await user.keyboard("{Enter}{End}{Enter}");
    await screen.findByText(other.title);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: " 乱码 " } });
    fireEvent.click(button("搜索"));
    fireEvent.click(await screen.findByRole("button", { name: "关联" }));
    expect(query).toHaveBeenLastCalledWith("development_lifecycle_items", { request: expect.objectContaining({
      workspaceProjectId: "root-a", planScope: "project", planningProjectId: "plan-a", typeFilter: "bug", query: "乱码",
    }) });
    expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "确认关联 Bug" }).textContent).toContain(other.title);
    fireEvent.click(button("取消"));
    expect(invoke.mock.calls).toEqual([["development_failure_bugs", { failure }]]);
  });

  it("确认连点只写一次，回执不匹配时重放相同请求，成功后重读关联并通知上层", async () => {
    await startSelection();
    fireEvent.click(button("关联"));
    expect(invoke).toHaveBeenCalledTimes(1);
    let resolve!: (value: typeof receipt) => void;
    invoke.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const confirm = button("确认关联");
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(invoke).toHaveBeenCalledTimes(2);
    const request = invoke.mock.calls[1][1].request;
    expect(request).toEqual({ failure, planningProjectId: "plan-a", bugId: "bug-a", expectedRevision: 3,
      operationId: expect.stringMatching(/.+/), confirmed: true });
    await act(async () => resolve({ ...receipt, bugId: "wrong" }));
    expect(screen.getByRole("alert").textContent).toContain("关联结果待核实");
    expect(props.onLinked).not.toHaveBeenCalled();
    invoke.mockResolvedValueOnce(receipt).mockResolvedValueOnce({ ...history, bugs: [bug] });
    fireEvent.click(button("重试关联"));
    await screen.findByText(/已关联 Bug #bug-a 导入空文件崩溃/);
    expect(invoke.mock.calls.slice(1)).toEqual([
      ["development_failure_bug_link", { request }], ["development_failure_bug_link", { request }],
      ["development_failure_bugs", { failure }],
    ]);
    expect(props.onLinked).toHaveBeenCalledTimes(1);
    expect(props.onLinked).toHaveBeenCalledWith("bug-a");
  });

  it("版本冲突关闭确认并重读两侧，其他人已关联的 Bug 不可再提交", async () => {
    await startSelection();
    fireEvent.click(button("关联"));
    invoke.mockRejectedValueOnce({ code: "CONFLICT", message: "版本已变化" }).mockResolvedValueOnce({ ...history, bugs: [bug] });
    fireEvent.click(button("确认关联"));
    expect((await screen.findByRole("button", { name: "已关联" })).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("alert").textContent).toContain("版本已变化");
    expect(screen.queryByRole("button", { name: /重试关联|确认关联/ })).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
    expect(props.onLinked).not.toHaveBeenCalled();
  });

  it("读取失败和返回其他执行记录均禁止写入，重试成功后恢复", async () => {
    invoke.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce({
      ...history, failure: { ...failure, runId: "run-b" }, bugs: [bug],
    });
    render(<FailureBugs {...props} />);
    const retry = await screen.findByRole("button", { name: "重试读取关联" });
    expect(button(choose).hasAttribute("disabled")).toBe(true);
    fireEvent.click(retry);
    await screen.findByText(/返回的失败用例与当前记录不一致/);
    expect(screen.queryByText(bug.title)).toBeNull();
    fireEvent.click(button("重试读取关联"));
    await screen.findByText("此用例尚未关联 Bug。");
    expect(button(choose).hasAttribute("disabled")).toBe(false);
  });

  it.each(["执行", "项目"])("切换%s后忽略迟到的关联回执", async scope => {
    const view = await startSelection();
    fireEvent.click(button("关联"));
    let resolve!: (value: typeof receipt) => void;
    invoke.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    fireEvent.click(button("确认关联"));
    const next = scope === "执行" ? { ...failure, runId: "run-b" } : { ...failure, workspaceProjectId: "root-b" };
    invoke.mockResolvedValue({ ...history, failure: next });
    query.mockResolvedValue({ ...lifecyclePage([]), workspaceProjectId: next.workspaceProjectId });
    view.rerender(<FailureBugs {...props} run={{ ...run, operationId: next.runId, snapshot: {
      ...run.snapshot, target: { ...target, workspaceProjectId: next.workspaceProjectId },
    } }} />);
    await screen.findByText("此用例尚未关联 Bug。");
    await act(async () => resolve(receipt));
    expect(invoke).toHaveBeenLastCalledWith("development_failure_bugs", { failure: next });
    expect(props.onLinked).not.toHaveBeenCalled();
    expect(screen.queryByText(/已关联 Bug #/)).toBeNull();
  });
});
