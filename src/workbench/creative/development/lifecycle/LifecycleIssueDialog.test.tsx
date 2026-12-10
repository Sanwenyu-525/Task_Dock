// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LifecycleIssueDialog } from "./LifecycleIssueDialog";

const api = vi.hoisted(() => ({ previewLifecycleIssue: vi.fn(), createLifecycleIssue: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", () => api);

const PLAN_A = { id: "plan-a", title: "第一计划", active: true, archived: false };
const PLAN_B = { id: "plan-b", title: "第二计划", active: false, archived: false };
const existing = {
  id: "existing", title: "候选需求", kind: "feature", status: "open",
  priority: "P1", score: 0.82, reason: "标题相似", revision: 4,
};
const sample = (planningProjectId = PLAN_A.id, title = "现有草稿") => ({
  previewId: "preview-" + planningProjectId,
  workspaceProjectId: "root-a", planningProjectId,
  inputSummary: { kind: "feature", title, priority: "P2" },
  duplicateCandidates: [existing], previewedAt: "2026-12-10T00:00:00Z", truncated: false,
});
const created = (projectId = PLAN_A.id) => ({ issue: { id: "new-issue", projectId }, duplicateCandidates: [], idempotentReplay: false });
const check = () => screen.getByRole("button", { name: "检查相似需求" });
const confirm = () => screen.getByRole("button", { name: "仍然创建新需求" });
const title = () => screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement;
const enter = () => fireEvent.change(title(), { target: { value: "现有草稿" } });

function setup() {
  const events = { onClose: vi.fn(), onCreated: vi.fn(), onOpenCandidate: vi.fn() };
  render(<LifecycleIssueDialog workspaceProjectId="root-a" plans={[PLAN_A, PLAN_B]}
    bug={false} {...events} />);
  return events;
}

beforeEach(() => {
  vi.resetAllMocks();
  api.previewLifecycleIssue.mockImplementation(async (_workspace, plan, input) => sample(plan, input.title));
  api.createLifecycleIssue.mockImplementation(async (_workspace, plan) => created(plan));
});
afterEach(cleanup);

describe("开发工作项创建前的重复检查", () => {
  it("预览从不写入；候选可查看，必须另行确认才创建", async () => {
    const events = setup();
    enter();
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(check());
    await screen.findByRole("heading", { name: "检查重复并确认创建" });
    expect(screen.getByText(/优先级：P1/)).toBeTruthy();
    expect(screen.getByText(/命中原因：标题相似/)).toBeTruthy();
    expect(screen.getByText(/匹配分数：0.82/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看候选详情：候选需求" }));
    expect(events.onOpenCandidate).toHaveBeenCalledWith({
      id: existing.id, kind: "issue", workspaceProjectId: "root-a", planningProjectId: PLAN_A.id,
    });
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    const submit = confirm();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue).toHaveBeenCalledExactlyOnceWith(
      "root-a", PLAN_A.id, expect.objectContaining({ title: "现有草稿" }),
      { clientRequestId: expect.any(String), previewId: "preview-plan-a", confirmed: true },
    );
  });

  it("多个候选都可见，返回编辑保留草稿，取消不创建", async () => {
    api.previewLifecycleIssue.mockResolvedValueOnce({ ...sample(), truncated: true,
      duplicateCandidates: [existing, { ...existing, id: "second", title: "第二个候选", revision: 1 }] });
    const events = setup();
    enter();
    fireEvent.click(check());
    expect(await screen.findByText("第二个候选")).toBeTruthy();
    expect(screen.getByText("候选需求")).toBeTruthy();
    expect(screen.getByText(/只展示部分候选/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回编辑" }));
    expect(title().value).toBe("现有草稿");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(events.onClose).toHaveBeenCalledTimes(1);
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("已归档计划不允许预览或确认创建", () => {
    render(<LifecycleIssueDialog workspaceProjectId="root-a" plans={[{ ...PLAN_A, archived: true }]}
      bug={false} onClose={vi.fn()} onCreated={vi.fn()} />);
    enter();
    expect((check() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(api.previewLifecycleIssue).not.toHaveBeenCalled();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("Bug 使用自己的检查、确认入口，传递原始复现字段", async () => {
    render(<LifecycleIssueDialog workspaceProjectId="root-a" plans={[PLAN_A]} bug
      onClose={vi.fn()} onCreated={vi.fn()} />);
    enter();
    fireEvent.change(screen.getByRole("textbox", { name: /复现步骤/ }), { target: { value: "切换项目\n重开窗口" } });
    fireEvent.click(screen.getByRole("button", { name: "检查相似 Bug" }));
    const submit = await screen.findByRole("button", { name: "仍然创建新 Bug" });
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    fireEvent.click(submit);
    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledExactlyOnceWith(
      "root-a", PLAN_A.id, expect.objectContaining({ kind: "bug", reproSteps: ["切换项目", "重开窗口"] }),
      expect.objectContaining({ confirmed: true }),
    ));
  });

  it("输入或计划切换后不应用迟到的预览，且须重新检查", async () => {
    const user = userEvent.setup();
    let resolve!: (reply: ReturnType<typeof sample>) => void;
    api.previewLifecycleIssue.mockReturnValueOnce(new Promise<ReturnType<typeof sample>>(done => { resolve = done; }));
    setup();
    enter();
    fireEvent.click(check());
    fireEvent.change(title(), { target: { value: "刚修改的草稿" } });
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    await user.click(await screen.findByRole("option", { name: PLAN_B.title }));
    await act(async () => { resolve(sample()); });
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(title().value).toBe("刚修改的草稿");
    fireEvent.click(check());
    await screen.findByText("标题：刚修改的草稿");
    expect(api.previewLifecycleIssue).toHaveBeenLastCalledWith("root-a", PLAN_B.id,
      expect.objectContaining({ title: "刚修改的草稿" }));
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("检查失败时提示重试，保留原草稿且不出现创建按钮", async () => {
    api.previewLifecycleIssue.mockRejectedValueOnce({ code: "TIMEOUT", message: "检查超时" });
    setup();
    enter();
    fireEvent.click(check());
    await screen.findByRole("alert");
    expect(title().value).toBe("现有草稿");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(check());
    await screen.findByRole("button", { name: "仍然创建新需求" });
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("失败后仍有草稿，结果未知时无改动重试复用请求 ID", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "TIMEOUT", message: "响应超时" });
    const events = setup();
    enter();
    fireEvent.click(check());
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建新需求" }));
    await screen.findByRole("alert");
    expect(screen.getByText("标题：现有草稿")).toBeTruthy();
    fireEvent.click(confirm());
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue.mock.calls[0][3].clientRequestId)
      .toBe(api.createLifecycleIssue.mock.calls[1][3].clientRequestId);
  });

  it("冲突退回原草稿，编辑后使用新的预览和请求 ID", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "CONFLICT", message: "候选已变化" });
    const events = setup();
    enter();
    fireEvent.click(check());
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建新需求" }));
    expect((await screen.findByRole("alert")).textContent).toContain("请重新预览");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(title().value).toBe("现有草稿");
    api.previewLifecycleIssue.mockResolvedValueOnce({
      ...sample(PLAN_A.id, "修订草稿"), previewId: "fresh-preview", duplicateCandidates: [],
    });
    fireEvent.change(title(), { target: { value: "修订草稿" } });
    fireEvent.click(check());
    await screen.findByText("未找到可能重复的工作项。");
    fireEvent.click(confirm());
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue.mock.calls[1][3]).toMatchObject({ previewId: "fresh-preview", confirmed: true });
    expect(api.createLifecycleIssue.mock.calls[0][3].clientRequestId)
      .not.toBe(api.createLifecycleIssue.mock.calls[1][3].clientRequestId);
  });
});
