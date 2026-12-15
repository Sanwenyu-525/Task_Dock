// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { Issue, IssueInput } from "../../../../lib/collab";
import type { LifecyclePlan, previewLifecycleIssue } from "../../../../lib/developmentLifecycle";

const api = vi.hoisted(() => ({ previewLifecycleIssue: vi.fn(), createLifecycleIssue: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../../lib/developmentLifecycle")>(),
  previewLifecycleIssue: api.previewLifecycleIssue,
  createLifecycleIssue: api.createLifecycleIssue,
}));
import { LifecycleIssueDialog } from "./LifecycleIssueDialog";

type Preview = Awaited<ReturnType<typeof previewLifecycleIssue>>;
type Props = ComponentProps<typeof LifecycleIssueDialog>;
const STAMP = "2026-12-08T08:00:00Z";
const plans: LifecyclePlan[] = [
  { id: "plan-a", title: "当前研发计划", archived: false, active: true },
  { id: "plan-b", title: "下一研发计划", archived: false, active: false },
];

function candidate(overrides: Partial<Preview["candidates"][number]> = {}): Preview["candidates"][number] {
  return { id: "existing-a", revision: 7, title: "已有 CSV 导出需求", kind: "feature", status: "in_progress",
    priority: "P1", score: 0.92, reason: "标题相似", ...overrides };
}

function preview(candidates: Preview["candidates"] = [], overrides: Partial<Preview> = {}): Preview {
  return { workspaceProjectId: "root-a", planningProjectId: "plan-a", inputDigest: "input-v1",
    candidateDigest: "candidates-v1", previewToken: "preview-a", previewedAt: STAMP, expiresAt: "2099-12-08T08:10:00Z",
    candidates, scope: { samePlanningProject: true, kind: "feature", includeArchived: false,
      total: candidates.length, scanned: candidates.length, scanLimit: 40, candidateLimit: 8, truncated: false }, ...overrides };
}

function issue(): Issue {
  return { id: "created-a", projectId: "plan-a", kind: "feature", title: "导出 CSV", description: "保留 UTF-8 文件名",
    impact: "", priority: "P2", status: "open", acceptance: "", reproSteps: [], expectedResult: null, actualResult: null,
    environment: null, relatedFiles: [], resolution: "", assignee: "", dedupeKey: "", sourceAgent: "", sourceSession: "",
    source: "human", revision: 1, createdBy: "human", updatedBy: "human", createdAt: STAMP, updatedAt: STAMP };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function renderDialog(overrides: Partial<Props> = {}) {
  const props: Props = { workspaceProjectId: "root-a", plans, bug: false,
    onClose: vi.fn(), onCreated: vi.fn(), onOpenExisting: vi.fn(), ...overrides };
  return { ...render(<LifecycleIssueDialog {...props} />), props };
}

function fill(title = "导出 CSV") {
  fireEvent.change(screen.getByRole("textbox", { name: "标题" }), { target: { value: title } });
  fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "保留 UTF-8 文件名" } });
}

async function check() {
  fireEvent.click(screen.getByRole("button", { name: /^检查相似/ }));
  return screen.findByRole("button", { name: /^(?:确认|仍然)创建(?:新需求| Bug)$/ });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.previewLifecycleIssue.mockImplementation(async (_root: string, planId: string, input: IssueInput) =>
    preview([], { planningProjectId: planId, scope: { ...preview().scope, kind: input.kind } }));
  api.createLifecycleIssue.mockResolvedValue({ issue: issue(), duplicateCandidates: [], idempotentReplay: false });
});
afterEach(cleanup);

describe("开发空间工作项先查重再明确创建", () => {
  it("标题为空或尚未预览时不能创建，填写表单也不会自动发送写请求", () => {
    renderDialog();
    const inspect = screen.getByRole("button", { name: /^检查相似/ }) as HTMLButtonElement;
    expect(inspect.disabled).toBe(true);
    fireEvent.click(inspect);
    fill();
    expect(inspect.disabled).toBe(false);
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    expect(api.previewLifecycleIssue).not.toHaveBeenCalled();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("trim 后只有一个 Unicode 字符的标题禁止查重，两个字符才允许继续", () => {
    renderDialog();
    const inspect = screen.getByRole("button", { name: "检查相似需求" }) as HTMLButtonElement;
    for (const title of ["  导  ", "  😀  "]) {
      fill(title);
      expect(inspect.disabled).toBe(true);
      expect(screen.getByText(/标题至少.*(?:2|两).*字符/)).toBeTruthy();
      fireEvent.click(inspect);
    }
    fill("  😀界  ");
    expect(inspect.disabled).toBe(false);
    expect(api.previewLifecycleIssue).not.toHaveBeenCalled();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("同名计划在下拉和检查范围中使用同一编号", async () => {
    const user = userEvent.setup();
    renderDialog({ plans: plans.map(plan => ({ ...plan, title: "同名计划" })) });
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    expect(screen.getByRole("option", { name: "#plan-a · 当前 · 同名计划" })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "#plan-b · 同名计划" }));
    fill();
    await check();
    expect(screen.getByText(/检查范围：#plan-b · 同名计划/)).toBeTruthy();
    expect(api.previewLifecycleIssue).toHaveBeenCalledWith("root-a", "plan-b", expect.any(Object));
  });

  it("指定计划后仍可识别同名计划，但不扩大可写范围", async () => {
    const user = userEvent.setup();
    const allPlans = plans.map(plan => ({ ...plan, title: "研发计划" }));
    renderDialog({ plans: [allPlans[1]], allPlans });
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    expect(screen.getAllByRole("option")).toHaveLength(1);
    await user.click(screen.getByRole("option", { name: "#plan-b · 研发计划" }));
    fill();
    await check();
    expect(screen.getByText(/检查范围：#plan-b · 研发计划/)).toBeTruthy();
    expect(api.previewLifecycleIssue).toHaveBeenCalledWith("root-a", "plan-b", expect.any(Object));
  });

  it("新建 Bug 的检查入口、短标题、命中提示和预览失效均使用 Bug", async () => {
    api.previewLifecycleIssue.mockResolvedValue(preview([candidate({ kind: "bug" })], { scope: { ...preview().scope, kind: "bug" } }));
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "CONFLICT", message: "预览失效" });
    renderDialog({ bug: true });
    expect(screen.getByText(/标题至少.*检查相似 Bug/)).toBeTruthy();
    fill();
    fireEvent.click(screen.getByRole("button", { name: "检查相似 Bug" }));
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建 Bug" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("重新检查相似 Bug"));
  });

  it("无候选也必须停留在查重结果等待明确确认", async () => {
    renderDialog();
    fill();
    expect((await check() as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("dialog", { name: "检查相似需求" })).toBeTruthy();
    expect(screen.getByText(/未发现相似/)).toBeTruthy();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("单候选展示已有工作项与查看入口，预览不会先创建再提示重复", async () => {
    api.previewLifecycleIssue.mockResolvedValue(preview([candidate()]));
    renderDialog();
    fill();
    await check();
    expect(screen.getByRole("button", { name: "查看已有需求：已有 CSV 导出需求" })).toBeTruthy();
    expect(screen.getByText("已有 CSV 导出需求")).toBeTruthy();
    expect(screen.getByRole("button", { name: "仍然创建新需求" })).toBeTruthy();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("多候选全部可查看，查重结果仍不产生任何写入", async () => {
    api.previewLifecycleIssue.mockResolvedValue(preview([candidate(), candidate({ id: "existing-b", title: "支持导出报表", revision: 2 })]));
    renderDialog();
    fill();
    await check();
    expect(screen.getByRole("button", { name: "查看已有需求：已有 CSV 导出需求" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看已有需求：支持导出报表" })).toBeTruthy();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("查看已有候选传递精确项目和计划引用，不关闭录入或新建对象", async () => {
    api.previewLifecycleIssue.mockResolvedValue(preview([candidate()]));
    const { props } = renderDialog();
    fill();
    await check();
    const open = screen.getByRole("button", { name: "查看已有需求：已有 CSV 导出需求" });
    fireEvent.click(open);
    expect(props.onOpenExisting).toHaveBeenCalledWith({ workspaceProjectId: "root-a", planningProjectId: "plan-a",
      kind: "issue", id: "existing-a" }, open);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onCreated).not.toHaveBeenCalled();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("返回继续编辑保留 Bug 的标题、描述、验收与复现信息", async () => {
    renderDialog({ bug: true });
    const values = { "标题": "中文文件名乱码", "描述": "导出后无法读取", "验收要求": "导出内容正确",
      "复现步骤（每行一步）": "1. 选择中文文件\n2. 导出", "预期结果": "中文正常", "实际结果": "乱码",
      "环境": "Windows 11", "关联文件（逗号或换行分隔）": "export.ts, report.ts" };
    for (const [name, value] of Object.entries(values)) {
      fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
    }
    await check();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    for (const [name, value] of Object.entries(values)) {
      expect(screen.getByRole("textbox", { name })).toHaveProperty("value", value);
    }
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("修改输入后旧预览不能提交，重新查重使用修改后的输入", async () => {
    renderDialog();
    fill();
    await check();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "新增列标题" } });
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    await check();
    expect(api.previewLifecycleIssue).toHaveBeenLastCalledWith("root-a", "plan-a",
      expect.objectContaining({ description: "新增列标题" }));
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(api.previewLifecycleIssue.mock.calls[1][2].clientRequestId).not.toBe(api.previewLifecycleIssue.mock.calls[0][2].clientRequestId);
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("改变所属计划必须重新查重，不能把旧计划预览用于新计划", async () => {
    const user = userEvent.setup();
    renderDialog();
    fill();
    await check();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    await user.click(screen.getByRole("option", { name: "下一研发计划" }));
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    await check();
    expect(api.previewLifecycleIssue).toHaveBeenLastCalledWith("root-a", "plan-b", expect.any(Object));
    expect(api.previewLifecycleIssue.mock.calls[1][2].clientRequestId).not.toBe(api.previewLifecycleIssue.mock.calls[0][2].clientRequestId);
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("查重失败保留输入且不能创建，用户可重试查重", async () => {
    api.previewLifecycleIssue.mockRejectedValueOnce(new Error("查重服务暂不可用"));
    renderDialog();
    fill();
    fireEvent.click(screen.getByRole("button", { name: /^检查相似/ }));
    const failure = await screen.findByRole("alert");
    expect(failure).toHaveProperty("textContent", expect.stringContaining("查重服务暂不可用"));
    await waitFor(() => expect(document.activeElement).toBe(failure));
    expect(failure.compareDocumentPosition(screen.getByRole("textbox", { name: "标题" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "导出 CSV");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveProperty("value", "保留 UTF-8 文件名");
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    const description = screen.getByRole("textbox", { name: "描述" });
    description.focus();
    fireEvent.change(description, { target: { value: "保留 UTF-8 文件名和列顺序" } });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(description);
    await check();
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("查重在途连点只发送一次请求", async () => {
    const pending = deferred<Preview>();
    api.previewLifecycleIssue.mockReturnValue(pending.promise);
    renderDialog();
    fill();
    const inspect = screen.getByRole("button", { name: /^检查相似/ });
    fireEvent.click(inspect);
    fireEvent.click(inspect);
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(preview()); await pending.promise; });
    expect(await screen.findByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeTruthy();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it.each([false, true])("需求/Bug（bug=%s）仅明确点击创建才携带预览确认写入", async (bug) => {
    const { props } = renderDialog({ bug });
    fill();
    const confirm = await check();
    expect(screen.getByRole("button", { name: bug ? "确认创建 Bug" : "确认创建新需求" })).toBe(confirm);
    if (bug) expect(screen.getByText(/未发现相似 Bug/)).toBeTruthy();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledTimes(1));
    const inspected = api.previewLifecycleIssue.mock.calls[0][2];
    expect(inspected).toEqual(expect.objectContaining({ title: "导出 CSV", kind: bug ? "bug" : "feature",
      clientRequestId: expect.any(String) }));
    expect(api.createLifecycleIssue).toHaveBeenCalledWith("root-a", "plan-a", inspected,
      { previewToken: "preview-a", confirmed: true });
    await waitFor(() => expect(props.onCreated).toHaveBeenCalledWith({ workspaceProjectId: "root-a",
      planningProjectId: "plan-a", kind: "issue", id: "created-a" }, 0));
  });

  it("创建在途连点确认只发送一次写请求", async () => {
    const pending = deferred<{ issue: Issue; duplicateCandidates: []; idempotentReplay: false }>();
    api.createLifecycleIssue.mockReturnValue(pending.promise);
    const { props } = renderDialog();
    fill();
    const confirm = await check();
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.createLifecycleIssue).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve({ issue: issue(), duplicateCandidates: [], idempotentReplay: false }); await pending.promise; });
    expect(props.onCreated).toHaveBeenCalledTimes(1);
  });

  it("创建失败保留查重结果和原输入，返回编辑仍可修改", async () => {
    api.createLifecycleIssue.mockRejectedValue(new Error("创建服务暂不可用"));
    const { props } = renderDialog();
    fill();
    fireEvent.click(await check());
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("创建服务暂不可用"));
    expect(screen.getByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeTruthy();
    expect(props.onCreated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "导出 CSV");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveProperty("value", "保留 UTF-8 文件名");
  });

  it.each(["CONFLICT", "PERMISSION_DENIED"])("预览失效（%s）必须重新查重，不能重用旧确认直接再次创建", async (code) => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code, message: "预览已失效，请重新检查相似需求" });
    renderDialog();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "标题" }));
    fill();
    fireEvent.change(screen.getByRole("textbox", { name: "验收要求" }), { target: { value: "中文列名正确显示" } });
    const confirm = await check();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "导出 CSV" }));
    fireEvent.click(confirm);
    const failure = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(failure));
    expect(failure.compareDocumentPosition(screen.getByRole("textbox", { name: "标题" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "导出 CSV");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveProperty("value", "保留 UTF-8 文件名");
    expect(screen.getByRole("textbox", { name: "验收要求" })).toHaveProperty("value", "中文列名正确显示");
    api.previewLifecycleIssue.mockResolvedValue(preview([], { previewToken: "preview-refreshed" }));
    const refreshed = await check();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "导出 CSV" }));
    expect(api.previewLifecycleIssue.mock.calls[1][2]).toEqual(api.previewLifecycleIssue.mock.calls[0][2]);
    fireEvent.click(refreshed);
    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledTimes(2));
    expect(api.createLifecycleIssue.mock.calls[1][3]).toEqual({ previewToken: "preview-refreshed", confirmed: true });
  });

  it("创建失败重试复用预览前生成的 clientRequestId，不生成第二次业务请求", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce(new Error("请求超时"));
    renderDialog();
    fill();
    fireEvent.click(await check());
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: /^(?:确认|仍然)创建新需求$/ }));
    await waitFor(() => expect(api.createLifecycleIssue).toHaveBeenCalledTimes(2));
    const inspectedId = api.previewLifecycleIssue.mock.calls[0][2].clientRequestId;
    expect(inspectedId).toEqual(expect.any(String));
    expect(inspectedId.length).toBeGreaterThan(0);
    expect(api.createLifecycleIssue.mock.calls.map((call) => call[2].clientRequestId)).toEqual([inspectedId, inspectedId]);
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(1);
  });

  it("只有归档计划时不能查重或创建", () => {
    renderDialog({ plans: plans.map((plan) => ({ ...plan, archived: true })) });
    fill();
    const inspect = screen.getByRole("button", { name: /^检查相似/ }) as HTMLButtonElement;
    expect(inspect.disabled).toBe(true);
    fireEvent.click(inspect);
    expect(api.previewLifecycleIssue).not.toHaveBeenCalled();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("计划在预览后归档时禁止创建，恢复可写也必须重新查重", async () => {
    const { props, rerender } = renderDialog();
    fill();
    await check();
    rerender(<LifecycleIssueDialog {...props} plans={plans.map((plan) => ({ ...plan, archived: true }))} />);
    const confirm = screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ }) as HTMLButtonElement | null;
    if (confirm) {
      expect(confirm.disabled).toBe(true);
      fireEvent.click(confirm);
    }
    rerender(<LifecycleIssueDialog {...props} />);
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "导出 CSV");
    expect((screen.getByRole("button", { name: /^检查相似/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(api.previewLifecycleIssue).toHaveBeenCalledTimes(1);
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("项目转为只读再恢复也不沿用旧预览，完整草稿仍保留", async () => {
    const { props, rerender } = renderDialog();
    fill();
    await check();
    rerender(<LifecycleIssueDialog {...props} readOnly />);
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    expect((screen.getByRole("button", { name: /^检查相似/ }) as HTMLButtonElement).disabled).toBe(true);
    rerender(<LifecycleIssueDialog {...props} readOnly={false} />);
    expect(screen.queryByRole("button", { name: /^(?:确认|仍然)创建新需求$/ })).toBeNull();
    expect(screen.getByRole("textbox", { name: "标题" })).toHaveProperty("value", "导出 CSV");
    expect(screen.getByRole("textbox", { name: "描述" })).toHaveProperty("value", "保留 UTF-8 文件名");
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("编辑框按 Enter 不会绕过查重与确认，结果页打开也不会隐式创建", async () => {
    const user = userEvent.setup();
    renderDialog();
    fill();
    screen.getByRole("textbox", { name: "标题" }).focus();
    await user.keyboard("{Enter}");
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    await check();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });
});

const PLAN_A = { id: "plan-a", title: "第一计划", active: true, archived: false };
const PLAN_B = { id: "plan-b", title: "第二计划", active: false, archived: false };
const existing = {
  id: "existing", title: "候选需求", kind: "feature", status: "open",
  priority: "P1", score: 0.82, reason: "标题相似", revision: 4,
};
const sample = (planningProjectId = PLAN_A.id) => preview([existing], {
  previewToken: "preview-" + planningProjectId, planningProjectId,
});
const created = (projectId = PLAN_A.id) => ({ issue: { id: "new-issue", projectId }, duplicateCandidates: [], idempotentReplay: false });
const inspect = () => screen.getByRole("button", { name: "检查相似需求" });
const confirm = () => screen.getByRole("button", { name: "仍然创建新需求" });
const title = () => screen.getByRole("textbox", { name: "标题" }) as HTMLInputElement;
const enter = () => fireEvent.change(title(), { target: { value: "现有草稿" } });

function setup() {
  const events = { onClose: vi.fn(), onCreated: vi.fn(), onOpenExisting: vi.fn() };
  render(<LifecycleIssueDialog workspaceProjectId="root-a" plans={[PLAN_A, PLAN_B]}
    bug={false} {...events} />);
  return events;
}

describe("开发工作项创建前的重复检查", () => {
  beforeEach(() => {
    api.previewLifecycleIssue.mockImplementation(async (_workspace, plan) => sample(plan));
    api.createLifecycleIssue.mockImplementation(async (_workspace, plan) => created(plan));
  });

  it("预览从不写入；候选可查看，必须另行确认才创建", async () => {
    const events = setup();
    enter();
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(inspect());
    await screen.findByRole("heading", { name: "现有草稿" });
    expect(screen.getByText(/优先级：P1/)).toBeTruthy();
    expect(screen.getByText(/命中原因：标题相似/)).toBeTruthy();
    expect(screen.getByText(/相似度 82%/).getAttribute("data-tip")).toBe("匹配分数：0.82");
    expect(screen.getByText("版本：4")).toBeTruthy();
    expect(screen.getByText(/检查时间：/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看已有需求：候选需求" }));
    expect(events.onOpenExisting).toHaveBeenCalledWith({
      id: existing.id, kind: "issue", workspaceProjectId: "root-a", planningProjectId: PLAN_A.id,
    }, expect.any(HTMLElement));
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    const submit = confirm();
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(submit).toHaveProperty("disabled", true);
    fireEvent.click(submit);
    expect(api.createLifecycleIssue).toHaveBeenCalledExactlyOnceWith(
      "root-a", PLAN_A.id, expect.objectContaining({ title: "现有草稿", clientRequestId: expect.any(String) }),
      { previewToken: "preview-plan-a", confirmed: true },
    );
  });

  it("多个候选都可见，返回继续编辑保留草稿，取消不创建", async () => {
    api.previewLifecycleIssue.mockResolvedValueOnce({ ...sample(), scope: { ...sample().scope, truncated: true },
      candidates: [existing, { ...existing, id: "second", title: "第二个候选", revision: 1, status: "future_status" }] });
    const events = setup();
    enter();
    fireEvent.click(inspect());
    expect(await screen.findByText("第二个候选")).toBeTruthy();
    expect(screen.getByText("候选需求")).toBeTruthy();
    expect(screen.getByText(/状态：待处理/)).toBeTruthy();
    expect(screen.getByText(/状态：future_status/)).toBeTruthy();
    expect(screen.getByText(/当前结果未覆盖完整范围/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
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
    expect((inspect() as HTMLButtonElement).disabled).toBe(true);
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
    const submit = await screen.findByRole("button", { name: "仍然创建 Bug" });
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
    fireEvent.click(inspect());
    fireEvent.change(title(), { target: { value: "刚修改的草稿" } });
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    await user.click(await screen.findByRole("option", { name: PLAN_B.title }));
    await act(async () => { resolve(sample()); });
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(title().value).toBe("刚修改的草稿");
    fireEvent.click(inspect());
    await screen.findByText("刚修改的草稿");
    expect(api.previewLifecycleIssue).toHaveBeenLastCalledWith("root-a", PLAN_B.id,
      expect.objectContaining({ title: "刚修改的草稿" }));
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("只切换计划：旧预览迟到不能覆盖新候选，确认只用新计划预览", async () => {
    const user = userEvent.setup();
    let resolveOld!: (reply: ReturnType<typeof sample>) => void;
    api.previewLifecycleIssue.mockReturnValueOnce(
      new Promise<ReturnType<typeof sample>>((resolve) => { resolveOld = resolve; }),
    );
    api.previewLifecycleIssue.mockResolvedValueOnce({
      ...sample(PLAN_B.id),
      candidates: [{ ...existing, id: "new-candidate", title: "新计划候选" }],
    });
    const events = setup();
    enter();
    fireEvent.click(inspect());
    await user.click(screen.getByRole("combobox", { name: "所属计划" }));
    await user.click(await screen.findByRole("option", { name: PLAN_B.title }));
    expect(title().value).toBe("现有草稿");
    fireEvent.click(inspect());
    const newCandidate = "查看已有需求：新计划候选";
    await screen.findByRole("button", { name: newCandidate });

    await act(async () => { resolveOld(sample()); });
    fireEvent.click(screen.getByRole("button", { name: newCandidate }));
    expect(events.onOpenExisting).toHaveBeenCalledExactlyOnceWith({
      id: "new-candidate", kind: "issue", workspaceProjectId: "root-a", planningProjectId: PLAN_B.id,
    }, expect.any(HTMLElement));
    expect(screen.queryByRole("button", { name: "查看已有需求：候选需求" })).toBeNull();
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    fireEvent.click(confirm());
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue).toHaveBeenCalledExactlyOnceWith(
      "root-a", PLAN_B.id, expect.objectContaining({ title: "现有草稿", clientRequestId: expect.any(String) }),
      { previewToken: "preview-plan-b", confirmed: true },
    );
  });

  it("检查失败时提示重试，保留原草稿且不出现创建按钮", async () => {
    api.previewLifecycleIssue.mockRejectedValueOnce({ code: "TIMEOUT", message: "检查超时" });
    setup();
    enter();
    fireEvent.click(inspect());
    await screen.findByRole("alert");
    expect(title().value).toBe("现有草稿");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(inspect());
    await screen.findByRole("button", { name: "仍然创建新需求" });
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
  });

  it("失败后仍有草稿，结果未知时无改动重试复用请求 ID", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "TIMEOUT", message: "响应超时" });
    const events = setup();
    enter();
    fireEvent.click(inspect());
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建新需求" }));
    await screen.findByRole("alert");
    expect(screen.getByText("现有草稿")).toBeTruthy();
    fireEvent.click(confirm());
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue.mock.calls[0][2].clientRequestId)
      .toBe(api.createLifecycleIssue.mock.calls[1][2].clientRequestId);
  });

  it("创建回执超时后返回继续编辑且不改草稿：新预览确认复用原请求 ID", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "TIMEOUT", message: "响应超时" });
    api.previewLifecycleIssue.mockResolvedValueOnce(sample()).mockResolvedValueOnce({
      ...sample(), previewToken: "preview-after-timeout",
    });
    const events = setup();
    enter();
    fireEvent.click(inspect());
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建新需求" }));
    expect((await screen.findByRole("alert")).textContent).toContain("响应超时");
    const original = api.createLifecycleIssue.mock.calls[0][3];
    const initialId = api.createLifecycleIssue.mock.calls[0][2].clientRequestId;
    expect(initialId).toEqual(expect.any(String));
    expect(original).toMatchObject({ previewToken: "preview-plan-a", confirmed: true });

    fireEvent.click(screen.getByRole("button", { name: "返回继续编辑" }));
    expect(title().value).toBe("现有草稿");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    fireEvent.click(inspect());
    const submit = await screen.findByRole("button", { name: "仍然创建新需求" });
    expect(api.createLifecycleIssue).toHaveBeenCalledTimes(1);
    fireEvent.click(submit);
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(api.createLifecycleIssue).toHaveBeenLastCalledWith(
      "root-a", PLAN_A.id, expect.objectContaining({ title: "现有草稿", clientRequestId: initialId }),
      { previewToken: "preview-after-timeout", confirmed: true },
    );
  });

  it("无候选预览过期后保留草稿，重新查重并确认才提交", async () => {
    api.previewLifecycleIssue
      .mockResolvedValueOnce({ ...sample(), previewToken: "preview-expired", candidates: [] })
      .mockResolvedValueOnce({ ...sample(), previewToken: "preview-fresh", candidates: [] });
    api.createLifecycleIssue.mockRejectedValueOnce({
      code: "CONFLICT", message: "查重预览已失效、已使用或候选已变化，请重新查重后确认",
    });
    const events = setup();
    enter();
    fireEvent.change(screen.getByRole("textbox", { name: "描述" }), { target: { value: "原来的需求描述" } });
    fireEvent.click(inspect());
    await screen.findByText("未发现相似需求。你仍需确认后才会创建新记录。");
    expect(api.createLifecycleIssue).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认创建新需求" }));

    expect((await screen.findByRole("alert")).textContent).toContain("请重新检查相似需求");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(title().value).toBe("现有草稿");
    expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "描述" }).value).toBe("原来的需求描述");
    const first = api.createLifecycleIssue.mock.calls[0][3];
    const initialId = api.createLifecycleIssue.mock.calls[0][2].clientRequestId;
    expect(initialId).toEqual(expect.any(String));
    expect(first).toMatchObject({ previewToken: "preview-expired", confirmed: true });

    fireEvent.click(inspect());
    await screen.findByText("未发现相似需求。你仍需确认后才会创建新记录。");
    expect(api.createLifecycleIssue).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "确认创建新需求" }));
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue).toHaveBeenCalledTimes(2);
    expect(api.createLifecycleIssue).toHaveBeenLastCalledWith(
      "root-a", PLAN_A.id, expect.objectContaining({ title: "现有草稿", description: "原来的需求描述", clientRequestId: initialId }),
      { previewToken: "preview-fresh", confirmed: true },
    );
  });

  it("冲突退回原草稿，编辑后使用新的预览和请求 ID", async () => {
    api.createLifecycleIssue.mockRejectedValueOnce({ code: "CONFLICT", message: "候选已变化" });
    const events = setup();
    enter();
    fireEvent.click(inspect());
    fireEvent.click(await screen.findByRole("button", { name: "仍然创建新需求" }));
    expect((await screen.findByRole("alert")).textContent).toContain("请重新检查相似需求");
    expect(screen.queryByRole("button", { name: "仍然创建新需求" })).toBeNull();
    expect(title().value).toBe("现有草稿");
    api.previewLifecycleIssue.mockResolvedValueOnce({
      ...sample(PLAN_A.id), previewToken: "fresh-preview", candidates: [],
    });
    fireEvent.change(title(), { target: { value: "修订草稿" } });
    fireEvent.click(inspect());
    await screen.findByText("未发现相似需求。你仍需确认后才会创建新记录。");
    fireEvent.click(screen.getByRole("button", { name: "确认创建新需求" }));
    await waitFor(() => expect(events.onCreated).toHaveBeenCalledTimes(1));
    expect(api.createLifecycleIssue.mock.calls[1][3]).toMatchObject({ previewToken: "fresh-preview", confirmed: true });
    expect(api.createLifecycleIssue.mock.calls[0][2].clientRequestId)
      .not.toBe(api.createLifecycleIssue.mock.calls[1][2].clientRequestId);
  });
});
