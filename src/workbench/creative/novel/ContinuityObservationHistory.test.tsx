/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContinuityObservationHistory } from "./ContinuityObservationHistory";
import { finding } from "./continuityCliFixtures";
import { latestObservation, observation, observationPage } from "./continuityObservationFixtures";
import type { NovelContinuityObservationPage } from "./continuity";

const list = vi.hoisted(() => vi.fn());
vi.mock("./continuityIpc", () => ({ novelContinuityObservationsList: list }));
afterEach(cleanup);
beforeEach(() => { list.mockReset(); list.mockResolvedValue(observationPage([observation()])); });

function expand(label = "查看历次检查与旧证据") {
  const details = screen.getByText(label).closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

it("首屏只展示复查摘要，展开后才读取当次证据、范围和历史版本", async () => {
  render(<ContinuityObservationHistory finding={finding({ status: "fixed", latestObservation })} />);
  expect(screen.getByText("再次发现已处理的问题")).toBeTruthy();
  expect(screen.getByText(/当前人工状态：已修复/)).toBeTruthy();
  expect(list).not.toHaveBeenCalled();
  expand();
  await screen.findByText(/第 2 次/);
  expect(list).toHaveBeenCalledWith({ projectId: "p1", findingId: "f1" });
  expand(screen.getByText(/第 2 次/).textContent!);
  expect(screen.getByText("旧证据：人物仍在城外")).toBeTruthy();
  expect(screen.getByText("检查范围：章节 · ch-old")).toBeTruthy();
  expect(screen.getByText(/当时修订号 7/)).toBeTruthy();
  expect(screen.getByText(/不代表当前正文/)).toBeTruthy();
});

it.each(["matched", "not_matched"] as const)("复查历史保留旧合并摘录，并区分实际复查版本：%s", async outcome => {
  const ruleId = "timeline.interval_end_before_start";
  const evidence = { ...finding().evidence[0], refType: "timeline_event", refId: "ev1", label: "旧事件名称",
    role: "target", excerpt: "第五日 → 口述校对 → 第三日" };
  const original = observation({ outcome, baseline: { ...observation().baseline,
    rules: [{ id: ruleId, version: outcome === "matched" ? 1 : 2 }] }, snapshot: { ...observation().snapshot, ruleId, ruleVersion: 1,
    targetType: evidence.refType, targetId: evidence.refId, evidence: [evidence] } });
  list.mockResolvedValue(observationPage([original]));
  render(<ContinuityObservationHistory finding={finding({ ruleId, ruleVersion: 2 })} />);
  expand();
  expand((await screen.findByText(/第 2 次/)).textContent!);
  const card = within(screen.getByRole("article", { name: "证据 旧事件名称" }));
  expect(card.getByText(evidence.excerpt)).toBeTruthy();
  expect(Boolean(screen.queryByText(/本轮按 v2 检查，未再检出/))).toBe(outcome === "not_matched");
  expect(card.queryByText("开始时间")).toBeNull();
  expect(card.queryByText("结束时间")).toBeNull();
  expect(card.queryByRole("button", { name: "打开时间线事件" })).toBeNull();
});

it("更早记录读取失败保留已加载证据，并使用同一偏移重试", async () => {
  list.mockResolvedValueOnce(observationPage([observation()], { total: 2, hasMore: true }));
  list.mockRejectedValueOnce(new Error("临时读取失败"));
  list.mockResolvedValueOnce(observationPage([observation({ id: "older", sequence: 1, outcome: "not_matched", repeatedAfterResolution: false })], { offset: 1, total: 2 }));
  render(<ContinuityObservationHistory finding={finding()} />);
  expand();
  fireEvent.click(await screen.findByRole("button", { name: "加载更早记录" }));
  await screen.findByRole("alert");
  expect(screen.getByText(/第 2 次/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重试读取记录" }));
  await screen.findByText(/第 1 次 · 未再发现/);
  expect(list.mock.calls.slice(1).map(([args]) => args.offset)).toEqual([1, 1]);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("切换问题时，延迟返回的旧分页不会覆盖当前问题", async () => {
  let finish!: (page: NovelContinuityObservationPage) => void;
  list.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const view = render(<ContinuityObservationHistory finding={finding()} />);
  expand();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  list.mockResolvedValueOnce(observationPage([observation({ id: "new-observation", findingId: "f2", sequence: 3 })]));
  view.rerender(<ContinuityObservationHistory finding={finding({ id: "f2" })} />);
  await screen.findByText(/第 3 次/);
  await act(async () => finish(observationPage([observation()])));
  expect(screen.queryByText(/第 2 次/)).toBeNull();
  expect(screen.getByText(/第 3 次/)).toBeTruthy();
});

it("首屏失败可重试，旧数据无分次记录与 AI 建议均有准确说明", async () => {
  list.mockRejectedValueOnce(new Error("没有读到历史"));
  list.mockResolvedValueOnce(observationPage([]));
  const view = render(<ContinuityObservationHistory finding={finding()} />);
  expect(screen.getByText(/尚无分次检查记录/)).toBeTruthy();
  expand();
  fireEvent.click(await screen.findByRole("button", { name: "重试读取记录" }));
  await screen.findByText(/还没有保存分次记录/);
  view.rerender(<ContinuityObservationHistory finding={finding({ source: "ai_suggestion", latestObservation: { ...latestObservation, coverage: "ai_suggestion", repeatedAfterResolution: false } })} />);
  expect(screen.getByText(/AI 建议，需人工核实/)).toBeTruthy();
  expect(screen.queryByText("再次发现已处理的问题")).toBeNull();
});

it.each([
  { version: 2, role: "to_event", complete: true },
  { version: 1, role: "to_event", complete: false },
  { version: 2, role: "unknown", complete: false },
  { version: 2, role: "", complete: false },
])("硬性顺序历史只按当次版本和完整角色展示方向，保留原值 v$version / $role", async ({ version, role, complete }) => {
  const ruleId = "timeline.hard_order_violation";
  const event = { ...finding().evidence[0], refType: "timeline_event", label: "当时的事件" };
  const evidence = [
    { ...event, id: "rel", refType: "timeline_relation", refId: "rel1", label: "硬约束关系", role: "relation", excerpt: "after" },
    { ...event, id: "from", refId: "ev1", role: "from_event", excerpt: "2025-12" },
    ...(role ? [{ ...event, id: "to", refId: "ev2", role, excerpt: "2026-01" }] : []),
  ];
  list.mockResolvedValue(observationPage([observation({ snapshot: { ...observation().snapshot, ruleId, ruleVersion: version,
    targetType: event.refType, targetId: "ev2", evidence } })]));
  render(<ContinuityObservationHistory finding={finding({ ruleId, ruleVersion: 2 })} />);
  expand();
  expand((await screen.findByText(/第 2 次/)).textContent!);
  const card = within(screen.getByRole("article", { name: "硬性顺序证据" }));
  expect(Boolean(card.queryByText("起点事件必须晚于终点事件"))).toBe(complete);
  expect(card.getByText("2025-12")).toBeTruthy();
  expect(Boolean(card.queryByText("2026-01"))).toBe(Boolean(role));
  if (!complete) {
    expect(card.getByText("after")).toBeTruthy();
    expect(card.queryByText("开始时间")).toBeNull();
  }
  expect(card.queryByRole("button")).toBeNull();
});
