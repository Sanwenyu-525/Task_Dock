/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeNavigationRequest } from "../types";
import type { NovelContinuityRun } from "./continuity";
import { props, finding, snapshot } from "./continuityCliFixtures";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
const api = vi.hoisted(() => ({ novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelStoryThreadSnapshot: vi.fn(), novelContinuitySnapshot: vi.fn(), novelContinuityRun: vi.fn(), novelContinuityFindingUpdate: vi.fn(), novelContinuityFindingDelete: vi.fn(), novelContinuityFindingDeletePreview: vi.fn() }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { ContinuityPanel } from "./ContinuityPanel";

function chapter(id: string, title: string) {
  return { id, title, projectId: "p1", volumeId: null, wordCount: 10, sortOrder: 0, createdAt: "", updatedAt: "" };
}
function request(findingId: string): CreativeNavigationRequest {
  return { id: `request-${findingId}`, target: { moduleId: "continuity", findingId }, createdAt: Date.now() };
}
function run(overrides: Partial<NovelContinuityRun> = {}): NovelContinuityRun {
  return { id: "run-1", projectId: "p1", scopeKind: "chapter", scopeId: "ch2", scopeName: "第二章",
    ruleIds: ["thread.resolved_without_actual"], source: "deterministic", status: "completed", findingsTotal: 0,
    newCount: 0, staleCount: 0, error: "", startedAt: "2026-12-06T10:00:00Z", endedAt: "2026-12-06T10:00:01Z", createdAt: "2026-12-06T10:00:00Z", ...overrides };
}
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter("ch1", "第一章"), chapter("ch2", "第二章")] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [], eventLinks: [] });
  api.novelStoryThreadSnapshot.mockResolvedValue({ threads: [], links: [], statusHistory: [], warnings: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()], 7));
  api.novelContinuityRun.mockResolvedValue({ createdCount: 0, refreshedCount: 1, staleCount: 0 });
  api.novelContinuityFindingUpdate.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

it("返回指定已修复 Finding，展开全部、对焦详情并按有效章节重跑", async () => {
  const target = finding({ id: "fixed-2", title: "需返回的原问题", status: "fixed", scopeChapterId: "ch2", scopeChapterTitle: "第二章" });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding(), target], 7));
  const p = props({ navigationRequest: request(target.id), onNavigationConsumed: vi.fn(), navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const heading = await screen.findByRole("heading", { name: target.title });
  await waitFor(() => expect(document.activeElement).toBe(heading));
  expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("combobox", { name: "检查章节" }).textContent).toContain("第二章");
  expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "运行检查" }));
  await waitFor(() => expect(api.novelContinuityRun).toHaveBeenCalledWith("p1", "chapter", "ch2", [target.ruleId], 7));
});

it("连续性栏纵向堆叠时，返回会滚动项目页，但不会滚动工作台外壳", async () => {
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const detailHeader = this.classList.contains("workspace-panel__head") && this.closest(".novel-cnt-detail-panel");
    return new DOMRect(0, detailHeader ? 690 : 70, 760, 560);
  });
  try {
    render(<main className="wb-content" data-testid="workspace-shell">
      <div data-testid="workspace-scroll" style={{ overflowY: "auto" }} ref={(node) => {
        if (node) Object.defineProperties(node, { scrollHeight: { value: 1600 }, clientHeight: { value: 560 } });
      }}>
        <ContinuityPanel {...props({ navigationRequest: request("f1") })} />
      </div>
    </main>);
    const heading = await screen.findByRole("heading", { name: finding().title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.getByTestId("workspace-scroll").scrollTop).toBe(620);
    expect(screen.getByTestId("workspace-shell").scrollTop).toBe(0);
  } finally {
    rect.mockRestore();
  }
});

it("场景按当前所属章打开正文，保留返回同一问题的目标", async () => {
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "sc1", projectId: "p1", chapterId: "ch2", title: "已移动场景" }], links: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ targetType: "scene", targetId: "sc1", scopeValid: false, scopeChapterId: "ch1", scopeChapterTitle: "旧的第一章", evidence: [] })], 7));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const related = await screen.findByRole("region", { name: "关联正文" });
  expect(within(related).queryByRole("button", { name: "打开正文：第一章" })).toBeNull();
  fireEvent.click(within(related).getByRole("button", { name: "打开正文：第二章" }));
  expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "ch2", returnTo: { moduleId: "continuity", findingId: "f1" } });
  expect(screen.getByText(/不作为当前段落锚点/)).toBeTruthy();
});

it.each([true, false])("返回重跑只恢复同范围规则，别章后续运行不扩大勾选（有匹配记录：%s）", async hasMatchingRun => {
  const state = snapshot([finding({ scopeChapterId: "ch2", scopeChapterTitle: "第二章" })], 7);
  state.runs = [run({ id: "other-chapter", scopeId: "ch1", scopeName: "第一章", ruleIds: [finding().ruleId, "thread.no_setup_position"] }),
    ...(hasMatchingRun ? [run()] : [])];
  api.novelContinuitySnapshot.mockResolvedValue(state);
  render(<ContinuityPanel {...props({ navigationRequest: request("f1") })} />);
  await screen.findByRole("combobox", { name: "检查章节" });
  fireEvent.click(screen.getByRole("button", { name: "运行检查" }));
  await waitFor(() => expect(api.novelContinuityRun).toHaveBeenCalledWith("p1", "chapter", "ch2", [finding().ruleId], 7));
});

it("跨章证据各自打开对应正文，失效引用不猜其他章节", async () => {
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "sc2", projectId: "p1", chapterId: "ch2" }], links: [] });
  const base = finding().evidence[0];
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ evidence: [
    { ...base, id: "e1", refType: "chapter", refId: "ch1", label: "旧稿第一章证据" },
    { ...base, id: "e2", refType: "scene", refId: "sc2", label: "第二章场景证据" },
    { ...base, id: "e3", refType: "chapter", refId: "missing", label: "已删除章节" },
  ] })], 7));
  const p = props({ navigateTo: vi.fn() });
  render(<ContinuityPanel {...p} />);
  const first = await screen.findByRole("article", { name: "证据 旧稿第一章证据" });
  fireEvent.click(within(first).getByRole("button", { name: "打开正文：第一章" }));
  fireEvent.click(within(screen.getByRole("article", { name: "证据 第二章场景证据" })).getByRole("button", { name: "打开正文：第二章" }));
  expect(p.navigateTo).toHaveBeenNthCalledWith(1, { moduleId: "manuscript", chapterId: "ch1", returnTo: { moduleId: "continuity", findingId: "f1" } });
  expect(p.navigateTo).toHaveBeenNthCalledWith(2, { moduleId: "manuscript", chapterId: "ch2", returnTo: { moduleId: "continuity", findingId: "f1" } });
  const missing = screen.getByRole("article", { name: "证据 已删除章节" });
  expect(within(missing).queryByRole("button")).toBeNull();
  expect(within(missing).getByText("引用已失效或所属章节不可用。")).toBeTruthy();
});

it("无有效挂章时不显示正文按钮，不把其他章节作为替代", async () => {
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "unbound", projectId: "p1", chapterId: "" }], links: [] });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ targetType: "scene", targetId: "unbound", evidence: [] })], 7));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  await screen.findByText("未找到可用的关联章节，无法打开对应正文。");
  expect(screen.queryByRole("button", { name: /打开正文/ })).toBeNull();
});

it("辅助资料读取失败时保留详情，核实前不使用旧定位打开正文", async () => {
  api.novelScenePlanningSnapshot.mockRejectedValue(new Error("场景读取失败"));
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ scopeChapterId: "ch1", scopeChapterTitle: "第一章" })], 7));
  render(<ContinuityPanel {...props({ navigateTo: vi.fn() })} />);
  await screen.findByText("关联资料读取失败，刷新核实当前章节与场景后再打开正文。");
  expect(screen.queryByRole("button", { name: /打开正文/ })).toBeNull();
  expect(screen.getByRole("heading", { name: finding().title })).toBeTruthy();
});

it("原因草稿阻止新定位，保留原问题与原因", async () => {
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding(), finding({ id: "f2", title: "另一个问题" })], 7));
  const p = props({ onNavigationConsumed: vi.fn() });
  const view = render(<ContinuityPanel {...p} />);
  const reason = await screen.findByLabelText<HTMLTextAreaElement>(/处理原因/);
  fireEvent.change(reason, { target: { value: "尚未提交的判断" } });
  view.rerender(<ContinuityPanel {...p} navigationRequest={request("f2")} />);
  await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("原因已保留")));
  expect(reason.value).toBe("尚未提交的判断");
  expect(screen.queryByRole("heading", { name: "另一个问题" })).toBeNull();
  expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
});

it.each(["expired", "missing"])("%s 定位不选中另一个问题，给出明确反馈", async mode => {
  const incoming = request("missing");
  if (mode === "expired") incoming.createdAt -= 20_001;
  const p = props({ navigationRequest: incoming, onNavigationConsumed: vi.fn() });
  render(<ContinuityPanel {...p} />);
  await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining(mode === "expired" ? "已过期" : "已不存在")));
  expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
});

it("保存为已修复后仍展示同一问题、原因和历史，不被待处理筛选移走", async () => {
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ status: "accepted" })], 7));
  render(<ContinuityPanel {...props()} />);
  fireEvent.change(await screen.findByLabelText(/处理原因/), { target: { value: "已经补齐实际位置" } });
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding({ status: "fixed", statusReason: "已经补齐实际位置", history: [
    { id: "h-fixed", projectId: "p1", findingId: "f1", fromStatus: "accepted", toStatus: "fixed", reason: "已经补齐实际位置", changedAt: "2026-12-06T10:00:00Z" },
  ] })], 8));
  fireEvent.click(screen.getByRole("button", { name: "标记已修复" }));
  await screen.findByText(/已修复状态会保留；再次检出不会自动重开/);
  expect(screen.getByRole("button", { name: "重新打开" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: finding().title })).toBeTruthy();
  expect(screen.getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
  expect(within(screen.getByRole("region", { name: "状态历史" })).getByText(/已经补齐实际位置/)).toBeTruthy();
});

it("空结果只说明最近实际完成的章节与一条规则，排除失败运行", async () => {
  const clean = snapshot();
  clean.runs = [run({ id: "failed", scopeKind: "book", scopeName: "全书", status: "failed", ruleIds: ["a", "b"] }), run()];
  api.novelContinuitySnapshot.mockResolvedValue(clean);
  render(<ContinuityPanel {...props()} />);
  await screen.findByText("本次所选规则未检出问题");
  expect(screen.getByText(/范围：章节 · 第二章；本次运行所选 1 条规则/)).toBeTruthy();
  expect(screen.queryByText(/2 条规则均未发现/)).toBeNull();
});

it("没有真实规则运行记录时不凭汇总时间宣称检查通过", async () => {
  const clean = snapshot(); clean.summary.lastRunAt = "2026-12-06T10:00:00Z"; clean.summary.lastRunScope = "全书";
  api.novelContinuitySnapshot.mockResolvedValue(clean);
  render(<ContinuityPanel {...props()} />);
  await screen.findByText("还没有检查结果");
  expect(screen.queryByText("本次所选规则未检出问题")).toBeNull();
});

it("历史检出问题已全被删除时不把空列表当成未检出", async () => {
  const empty = snapshot(); empty.runs = [run({ findingsTotal: 2 })];
  api.novelContinuitySnapshot.mockResolvedValue(empty);
  render(<ContinuityPanel {...props()} />);
  await screen.findByText("暂无保留的检查问题");
  expect(screen.queryByText("本次所选规则未检出问题")).toBeNull();
});
