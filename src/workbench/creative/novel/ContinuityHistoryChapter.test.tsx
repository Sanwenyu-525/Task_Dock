/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ContinuityObservationHistory } from "./ContinuityObservationHistory";
import { finding } from "./continuityCliFixtures";
import { latestObservation, observation, observationPage } from "./continuityObservationFixtures";
import { reviewChapter } from "./continuityReviewFixtures";

const { list, get } = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("./continuityIpc", () => ({ novelContinuityObservationsList: list, novelContinuityObservationGet: get }));
afterEach(cleanup);

const chapter = { ...reviewChapter, id: "ch-old", title: "风雪归途".repeat(40) };

async function expandHistory() {
  const history = screen.getByText("查看历次检查与旧证据").closest("details")!;
  history.open = true;
  fireEvent(history, new Event("toggle"));
  const summary = await screen.findByText(/第 1 次/);
  fireEvent.click(summary);
  return within(within(summary.closest("details")!).getByRole("list", { name: "检查时的正文版本" }));
}

it("从更早的全书检查打开同名长标题章节，传递该章和当次观察的标识", async () => {
  const baseline = { ...observation().baseline, scopeKind: "book" as const, scopeId: null, chapters: [
    ...observation().baseline.chapters, { chapterId: "ch2", available: false, revision: null, contentSha256: null },
  ] };
  list.mockResolvedValue(observationPage([observation(), observation({ id: "older", sequence: 1, baseline })]));
  const open = vi.fn();
  render(<ContinuityObservationHistory finding={finding({ latestObservation })}
    chapters={[chapter, { ...chapter, id: "ch2" }]} onOpenCurrentChapter={open} />);
  const versions = await expandHistory();
  const rows = versions.getAllByRole("listitem");
  expect(rows[0].textContent).toContain(`${chapter.title}（同名 1/2） · 当时修订号 7`);
  expect(rows[1].textContent).toContain(`${chapter.title}（同名 2/2） · 检查时章节已不可用`);
  fireEvent.click(within(rows[1]).getByRole("button", { name: "打开当前正文" }));
  expect(open.mock.calls).toEqual([["ch2", "older"]]);
});

it("当前目录未加载、章节缺失、仅跨项目同 ID、仅同名或没有回调时只展示证据", async () => {
  list.mockResolvedValue(observationPage([observation({ id: "older", sequence: 1, runScopeName: "原章名" })]));
  const props = { finding: finding(), onOpenCurrentChapter: vi.fn() };
  const view = render(<ContinuityObservationHistory {...props} />);
  const versions = await expandHistory();
  expect(versions.queryByRole("button")).toBeNull();
  for (const chapters of [[], [{ ...chapter, projectId: "other" }], [{ ...chapter, id: "different", title: "原章名" }]]) {
    view.rerender(<ContinuityObservationHistory {...props} chapters={chapters} />);
    expect(versions.queryByRole("button")).toBeNull();
  }
  view.rerender(<ContinuityObservationHistory finding={props.finding} chapters={[chapter]} />);
  expect(versions.getByText("原章名 · 当时修订号 7")).toBeTruthy();
  expect(versions.queryByRole("button")).toBeNull();
});

it("从正文返回深页旧证据，按原标识展开；仍可切换回完整列表", async () => {
  const older = observation({ id: "old", sequence: 1, runScopeName: "检查时的章名" });
  get.mockResolvedValue(older);
  list.mockResolvedValue(observationPage([observation()]));
  const props = { finding: finding({ latestObservation }), chapters: [chapter] };
  const view = render(<ContinuityObservationHistory {...props} revealObservationId="old" />);
  view.rerender(<ContinuityObservationHistory {...props} />);
  const summary = await screen.findByText(/第 1 次.*检查时的章名/);
  expect(get).toHaveBeenCalledWith("p1", "old");
  expect(summary.closest("details")?.open).toBe(true);
  expect(document.activeElement).toBe(summary);
  fireEvent.click(screen.getByRole("button", { name: "查看全部检查记录" }));
  expect(await screen.findByText(/第 2 次/)).toBeTruthy();
  expect(screen.queryByText(/第 1 次/)).toBeNull();
});

it.each([{ projectId: "p2" }, { findingId: "f2" }, { id: "different" }])("拒绝不匹配的返回记录 %o，可重试", async mismatch => {
  get.mockResolvedValueOnce(observation({ id: "old", ...mismatch })).mockResolvedValueOnce(observation({ id: "old", sequence: 1 }));
  render(<ContinuityObservationHistory finding={finding()} revealObservationId="old" />);
  await screen.findByRole("alert");
  expect(screen.queryByText(/第 2 次/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试读取记录" }));
  expect(await screen.findByText(/第 1 次/)).toBeTruthy();
});
