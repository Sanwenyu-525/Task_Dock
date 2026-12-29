// @vitest-environment jsdom
// The real version-detail/retrospective caller with a mock transport boundary.
// This does not pretend to be Rust/IPC. The simulated service models the exact
// release CAS and operation ledger observed in releases::write_transaction.
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "../../../../lib/errors";
import type { LifecycleRelease, LifecycleReleaseAction } from "../../../../lib/developmentLifecycleDelivery";
import { lifecycleRelease, releaseCandidateFixture } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({
  queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn(),
  queryLifecycleReleaseFeedbackReceipt: vi.fn(),
}));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), ...api,
}));
import LifecycleReleasesView from "./LifecycleReleasesView";

type Feedback = Extract<LifecycleReleaseAction, { kind: "feedback" }>;
type Mode = "commitThenLost" | "notCommittedThenLost" | "definiteConflict" | "normal";
class Fixture {
  readonly root: string;
  readonly planId: string;
  release: LifecycleRelease;
  archived = false;
  readonly ledger = new Map<string, { request: Feedback; issueId: string }>();
  readonly calls: Feedback[] = [];
  readonly onChanged = vi.fn();
  constructor(name: string, readonly mode: Mode) {
    this.root = "root-r21-" + name;
    this.planId = "plan-r21-" + name;
    // Deliberately the same release id in different root fixtures.
    this.release = { ...lifecycleRelease(), status: "published", retros: [] };
  }
  props() {
    return { root: this.root, candidateBaseline: releaseCandidateFixture(),
      plans: [{ id: this.planId, title: "实际反馈计划", active: true, archived: this.archived }],
      active: true, revision: 0, readOnly: this.archived, onSelect: vi.fn(), onChanged: this.onChanged,
      targetReleaseId: this.release.id };
  }
  snapshot() {
    return { releases: [this.release], deliverables: [], builds: [], truncated: false, readOnly: this.archived, nextBeforeId: null };
  }
  async write(original: Feedback) {
    this.calls.push({ ...original });
    if (this.archived) throw new AppError("归档项目只读", { code: "PERMISSION_DENIED" });
    const old = this.ledger.get(original.operationId);
    if (old) {
      expect(original).toEqual(old.request);
      return old.issueId;
    }
    expect(original.releaseId).toBe(this.release.id);
    expect(original.planningProjectId).toBe(this.planId);
    if (this.mode === "definiteConflict" && this.calls.length === 1) {
      // An unrelated valid write advanced this release before the first
      // request entered the transaction. No receipt or issue was produced.
      this.release = { ...this.release, revision: this.release.revision + 1 };
    }
    if (original.expectedRevision !== this.release.revision) throw new AppError("版本记录已更新，请刷新", { code: "CONFLICT" });
    if (this.mode === "notCommittedThenLost" && this.calls.length === 1)
      throw new AppError("写入响应丢失", { code: "TIMEOUT" });
    const issueId = `${this.root}-feedback-${this.ledger.size + 1}`;
    this.ledger.set(original.operationId, { request: { ...original }, issueId });
    this.release = { ...this.release, revision: this.release.revision + 1, retros: [
      { problem: original.problem, cause: original.cause, action: original.action,
        issueId, planningProjectId: original.planningProjectId, at: "2026-12-26T10:00:00Z" }, ...this.release.retros,
    ] };
    if (this.mode === "commitThenLost" && this.calls.length === 1)
      throw new AppError("写入响应丢失", { code: "TIMEOUT" });
    return issueId;
  }
  receipt(original: Feedback) {
    const saved = this.ledger.get(original.operationId);
    if (!saved) return { state: "notObserved" };
    if (Object.keys(saved.request).some(key => saved.request[key as keyof Feedback] !== original[key as keyof Feedback]))
      throw new AppError("操作标识已用于不同请求", { code: "CONFLICT" });
    return { state: "committed", historicalReceipt: { issueId: saved.issueId } };
  }
}
function transport(...rows: Fixture[]) {
  const roots = new Map(rows.map(row => [row.root, row]));
  const get = (root: string) => {
    const fixture = roots.get(root);
    if (!fixture) throw new Error("fixture root mismatch");
    return fixture;
  };
  api.queryLifecycleReleases.mockImplementation(async (root: string) => get(root).snapshot());
  api.writeLifecycleRelease.mockImplementation((root: string, original: Feedback) => get(root).write(original));
  api.queryLifecycleReleaseFeedbackReceipt.mockImplementation(async (root: string, original: Feedback) => get(root).receipt(original));
}
const user = () => userEvent.setup();
async function openFeedback(u: ReturnType<typeof user>) {
  await u.click(await screen.findByRole("button", { name: /复盘并回流需求|核对未确认复盘|核对未确认反馈/ }));
  return within(await screen.findByRole("dialog", { name: /复盘并回流需求|核对.*反馈/ }));
}
async function fill(u: ReturnType<typeof user>, dlg: ReturnType<typeof within>) {
  await u.type(dlg.getByRole("textbox", { name: "问题" }), "交付说明遗漏");
  await u.type(dlg.getByRole("textbox", { name: "原因" }), "核对流程不完整");
  await u.type(dlg.getByRole("textbox", { name: "改进行动" }), "补充交付核对清单");
}
async function start(f: Fixture, u: ReturnType<typeof user>) {
  const dialog = await openFeedback(u);
  await fill(u, dialog);
  await u.click(dialog.getByRole("button", { name: "确认登记并建立反馈" }));
  await waitFor(() => expect(f.calls).toHaveLength(1));
  if (f.mode !== "normal") await dialog.findByRole("alert");
  return dialog;
}
const refreshName = /读取最新版本并保留复盘草稿|核对本次.*回执|核对原.*回执/;
const retryName = /确认登记并建立反馈|重试同一次.*反馈|重试本次.*反馈|重试同一请求/;
async function refresh(u: ReturnType<typeof user>, dlg: ReturnType<typeof within>) {
  const previousReads = api.queryLifecycleReleases.mock.calls.length + api.queryLifecycleReleaseFeedbackReceipt.mock.calls.length;
  await u.click(dlg.getByRole("button", { name: refreshName }));
  await waitFor(() => expect(api.queryLifecycleReleases.mock.calls.length + api.queryLifecycleReleaseFeedbackReceipt.mock.calls.length)
    .toBeGreaterThan(previousReads));
}
function currentDialog() {
  const element = screen.queryByRole("dialog", { name: /复盘并回流需求|核对.*反馈/ });
  return element ? within(element) : null;
}
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

describe("版本复盘原请求的结果核对（真实调用入口）", () => {
  it("已提交但丢失响应：刷新不得把原请求转换为新修订的新反馈", async () => {
    const f = new Fixture("committed", "commitThenLost"); transport(f);
    const u = user();
    render(<LifecycleReleasesView {...f.props()} />);
    const dlg = await start(f, u);
    expect(f.ledger.size).toBe(1);
    await refresh(u, dlg);
    // Exercise the OLD real UI's available second submit. The old refresh
    // reassigns operation ID and revision, so the service legitimately creates
    // an extra issue. The fixed caller must observe the original receipt.
    await waitFor(() => {
      const second = currentDialog()?.queryByRole("button", { name: retryName });
      expect(!second || !second.hasAttribute("disabled") || api.queryLifecycleReleaseFeedbackReceipt.mock.calls.length > 0).toBe(true);
    });
    const second = currentDialog()?.queryByRole("button", { name: retryName });
    if (second && !second.hasAttribute("disabled") && !api.queryLifecycleReleaseFeedbackReceipt.mock.calls.length) {
      await u.click(second);
      await waitFor(() => expect(f.calls).toHaveLength(2));
    }
    expect(f.ledger.size).toBe(1);
    expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledWith(f.root, f.calls[0]);
  });

  it("未观察到提交：读取不能清除原 operationId，精确重试才创建一份反馈", async () => {
    const f = new Fixture("unseen", "notCommittedThenLost"); transport(f);
    const u = user(); render(<LifecycleReleasesView {...f.props()} />);
    const dlg = await start(f, u);
    expect(f.ledger.size).toBe(0);
    await refresh(u, dlg);
    const retry = await screen.findByRole("button", { name: retryName });
    await waitFor(() => expect(retry.hasAttribute("disabled")).toBe(false));
    await u.click(retry);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toEqual(f.calls[0]);
    expect(f.ledger.size).toBe(1);
  });

  it("第一次就是明确 CAS 冲突：核对最新修订后允许用户明确新提交（正控）", async () => {
    const f = new Fixture("known-conflict", "definiteConflict"); transport(f);
    const u = user(); render(<LifecycleReleasesView {...f.props()} />);
    const dlg = await start(f, u);
    expect(f.ledger.size).toBe(0);
    await refresh(u, dlg);
    const submit = await screen.findByRole("button", { name: "确认登记并建立反馈" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    await u.click(submit);
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1].operationId).not.toBe(f.calls[0].operationId);
    expect(f.calls[1].expectedRevision).toBe(f.calls[0].expectedRevision + 1);
    expect(f.ledger.size).toBe(1);
  });

  it("未知反馈写入后归档：保留原请求，只读核对且不重试写入", async () => {
    const f = new Fixture("archive", "commitThenLost"); transport(f);
    const u = user(); const view = render(<LifecycleReleasesView {...f.props()} />);
    await start(f, u);
    f.archived = true;
    view.rerender(<LifecycleReleasesView {...f.props()} revision={1} />);
    await waitFor(() => expect(api.queryLifecycleReleases.mock.calls.length).toBeGreaterThan(1));
    // The old editable gate unmounts the only dialog and hides recovery.
    const dlg = currentDialog() ?? await openFeedback(u);
    await refresh(u, dlg);
    await waitFor(() => expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledWith(f.root, f.calls[0]));
    expect(f.calls).toHaveLength(1);
    expect(f.ledger.size).toBe(1);
  });

  it("项目按根 ID 卸载再打开：相同版本 ID 不得串用原请求或失去历史核对", async () => {
    const a = new Fixture("root-a", "commitThenLost");
    const b = new Fixture("root-b", "normal");
    transport(a, b);
    const u = user();
    const view = render(<LifecycleReleasesView key={a.root} {...a.props()} />);
    await start(a, u);
    view.rerender(<LifecycleReleasesView key={b.root} {...b.props()} />);
    await start(b, u);
    expect(b.calls[0].operationId).not.toBe(a.calls[0].operationId);
    expect(b.ledger.size).toBe(1);
    view.rerender(<LifecycleReleasesView key={a.root} {...a.props()} />);
    const dlg = await openFeedback(u);
    const check = dlg.queryByRole("button", { name: refreshName });
    if (check) {
      await u.click(check);
      await waitFor(() => expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledWith(a.root, a.calls[0]));
    } else {
      // The old new blank dialog lost its original unknown write. Repeat the
      // same legitimate-looking feedback after reopening and expose duplicate.
      await fill(u, dlg);
      await u.click(dlg.getByRole("button", { name: "确认登记并建立反馈" }));
      await waitFor(() => expect(a.calls).toHaveLength(2));
    }
    expect(a.ledger.size).toBe(1);
    expect(b.ledger.size).toBe(1);
  });

  it("正常写入收到回执：一个明确反馈只创建一个需求（正控）", async () => {
    const f = new Fixture("normal", "normal"); transport(f);
    const u = user(); render(<LifecycleReleasesView {...f.props()} />);
    await start(f, u);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "复盘并回流需求" })).toBeNull());
    expect(f.ledger.size).toBe(1);
    expect(f.calls).toHaveLength(1);
    expect(f.onChanged).toHaveBeenCalledTimes(1);
  });

  it("未知提交的精确重试确遇CAS冲突：两次原回执核对之间核实新修订，再由用户明确新提交", async () => {
    const f = new Fixture("unknown-conflict", "notCommittedThenLost"); transport(f);
    const u = user(); render(<LifecycleReleasesView {...f.props()} />);
    const dlg = await start(f, u);
    const original = f.calls[0];
    f.release = { ...f.release, revision: f.release.revision + 1 };
    await u.click(dlg.getByRole("button", { name: "重试同一次反馈" }));
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toEqual(original);
    await dlg.findByRole("alert");
    await u.click(dlg.getByRole("button", { name: "核对本次反馈回执" }));
    await waitFor(() => expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledTimes(2));
    for (const args of api.queryLifecycleReleaseFeedbackReceipt.mock.calls) expect(args).toEqual([f.root, original]);
    const receipts = api.queryLifecycleReleaseFeedbackReceipt.mock.invocationCallOrder;
    expect(api.queryLifecycleReleases.mock.invocationCallOrder.some(order => order > receipts[0] && order < receipts[1])).toBe(true);
    // Proof unlocks the old draft only, never automatically creates a new op.
    expect(f.calls).toHaveLength(2);
    expect(f.ledger.size).toBe(0);
    const submit = await dlg.findByRole("button", { name: "确认登记并建立反馈" });
    await waitFor(() => expect(submit.hasAttribute("disabled")).toBe(false));
    expect(dlg.getByRole("textbox", { name: "问题" })).toHaveProperty("value", original.problem);
    await u.click(submit);
    await waitFor(() => expect(f.calls).toHaveLength(3));
    expect(f.calls[2].operationId).not.toBe(original.operationId);
    expect(f.calls[2].expectedRevision).toBe(original.expectedRevision + 1);
    expect(f.ledger.size).toBe(1);
  });

  it("回执读取失败和计划变更不能改原请求，已归档计划只允许核对", async () => {
    const f = new Fixture("read-failed", "commitThenLost"); transport(f);
    const u = user(); const view = render(<LifecycleReleasesView {...f.props()} />);
    const dlg = await start(f, u);
    api.queryLifecycleReleaseFeedbackReceipt.mockRejectedValueOnce(new AppError("回执读取失败", { code: "IPC_ERROR" }));
    await u.click(dlg.getByRole("button", { name: "核对本次反馈回执" }));
    await waitFor(() => expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledTimes(1));
    await dlg.findByRole("alert");
    const planChanges = [{ id: f.planId, title: "已归档原计划", archived: true, active: false },
      { id: f.planId + "-new", title: "新活动计划", archived: false, active: true }];
    view.rerender(<LifecycleReleasesView {...f.props()} plans={planChanges} />);
    expect(dlg.getByRole("button", { name: "重试同一次反馈" })).toHaveProperty("disabled", true);
    expect(dlg.getByRole("textbox", { name: "问题" })).toHaveProperty("disabled", true);
    await u.click(dlg.getByRole("button", { name: "核对本次反馈回执" }));
    await waitFor(() => expect(api.queryLifecycleReleaseFeedbackReceipt).toHaveBeenCalledTimes(2));
    expect(api.queryLifecycleReleaseFeedbackReceipt.mock.calls).toEqual([[f.root, f.calls[0]], [f.root, f.calls[0]]]);
    expect(f.calls).toHaveLength(1);
    expect(f.ledger.size).toBe(1);
  });
});
