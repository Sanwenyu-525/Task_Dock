/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeNavigationRequest } from "../types";
import { issue, props, round, snapshotOf } from "./reviewCliFixtures";
import { reviewRiskTargets } from "./reviewRiskTargets";
import type { NovelReviewSnapshot } from "./revisionsReview";

const api = vi.hoisted(() => ({
  novelReviewSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(), novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueSave: vi.fn(), novelReviewRoundSave: vi.fn(), novelReviewDeletePreview: vi.fn(),
  novelReviewIssueDelete: vi.fn(), novelReviewRoundDelete: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge/novel", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/bridge/novel")>();
  return {
    ...actual,
    novelReviewIssueMobileDrafts: vi.fn(async () => []),
    novelMobileReviewResolve: vi.fn(async () => ({
      issueId: "",
      status: "fixed" as const,
      pushedAt: 0,
      changes: [],
    })),
  };
});

import { ReviewPanel } from "./ReviewPanel";
import { ReviewRiskSummary } from "./ReviewRiskSummary";

function request(issueId = "issue-2", createdAt = Date.now()): CreativeNavigationRequest {
  return { id: "review-nav-1", createdAt, target: { moduleId: "review", issueId } };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelReviewSnapshot.mockResolvedValue(snapshotOf(
    [round, { ...round, id: "round-2", name: "第二轮校对", roundNo: 2 }],
    [issue(), issue({ id: "issue-2", roundId: "round-2", title: "第二轮已修复问题", status: "fixed", description: "目标问题详情" })],
  ));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelManuscriptRevisionList.mockImplementation(async (_, id) => ({ chapter: { id }, revisions: [] }));
});
afterEach(cleanup);

describe("审校问题一次性定位", () => {
  it.each([false, true])("从详情返回原问题行，保留筛选与阅读位置（归档 %s）", async archived => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [
      issue(), issue({ id: "other", title: "灯的颜色不一致", severity: "medium" }),
    ]));
    render(<ReviewPanel {...props({ archived })} />);
    const search = await screen.findByLabelText<HTMLInputElement>("搜索问题标题、描述或证据");
    fireEvent.change(search, { target: { value: "灯的颜色" } });
    const rows = screen.getAllByRole("button", { name: "审校问题 灯的颜色不一致" });
    fireEvent.click(rows[1]);
    const list = document.querySelector<HTMLElement>(".novel-rv-list-body")!;
    const column = document.querySelector<HTMLElement>(".novel-rv-issue-column")!;
    for (const area of [list, column]) {
      area.style.overflowY = "auto";
      Object.defineProperties(area, { clientHeight: { value: 200 }, scrollHeight: { value: 900 } });
    }
    column.scrollTop = 400;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 300, 200));
    vi.spyOn(list, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 100 - column.scrollTop, 300, 200));
    vi.spyOn(rows[1], "getBoundingClientRect").mockImplementation(() =>
      new DOMRect(0, 600 - column.scrollTop - list.scrollTop, 300, 60));
    const detail = document.querySelector<HTMLElement>(".novel-rv-detail-body")!;
    detail.scrollTop = 123;
    const back = screen.getByRole("button", { name: "返回问题列表" });
    back.focus();
    fireEvent.click(back);
    expect(document.activeElement).toBe(rows[1]);
    expect(list.scrollTop).toBe(360);
    expect(column.scrollTop).toBe(140);
    expect(rows[1].getAttribute("aria-current")).toBe("true");
    expect(search.value).toBe("灯的颜色");
    expect(detail.scrollTop).toBe(123);
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
    if (!archived) {
      fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
      expect(screen.queryByRole("button", { name: "返回问题列表" })).toBeNull();
    }
  });

  it("关闭中间项后按原下一条的身份继续，遇到插队、草稿或目标消失不误跳", () => {
    const second = { ...round, id: "r2", roundNo: 2 };
    const first = issue({ id: "first", severity: "critical" });
    const current = issue({ id: "current" });
    const next = issue({ id: "next", roundId: second.id, severity: "low", title: "校对地名" });
    const inserted = issue({ id: "inserted", severity: "medium" });
    const closed = { ...current, status: "fixed" as const };
    const locate = vi.fn();
    function Panel({ items, blocked = false }: { items: typeof first[]; blocked?: boolean }) {
      const [selected, select] = useState(first.id);
      return <ReviewRiskSummary snapshot={snapshotOf([round, second], items)} projectId="p1"
        selectedIssueId={selected} blocked={blocked}
        onLocate={(item, parent) => { select(item.id); locate(item, parent); }} />;
    }
    const original = [first, current, next];
    const view = render(<Panel items={original} />);
    fireEvent.click(screen.getByRole("button", { name: "查看未关闭问题" }));
    fireEvent.click(screen.getByRole("button", { name: "下一条未关闭问题" }));
    const saved = [first, closed, inserted, next];
    view.rerender(<Panel items={saved} blocked />);
    const resume = () => screen.getByRole<HTMLButtonElement>("button", { name: "继续处理下一条" });
    expect(resume().disabled).toBe(true);
    expect(locate).toHaveBeenCalledTimes(2);
    view.rerender(<Panel items={saved} />);
    expect(resume().getAttribute("data-tip")).toContain(next.title);
    fireEvent.click(resume());
    expect(locate).toHaveBeenLastCalledWith(next, second);
    fireEvent.click(screen.getByRole("button", { name: "上一条未关闭问题" }));
    view.rerender(<Panel items={[first, closed, { ...inserted, status: "false_positive" }]} />);
    expect(screen.queryByRole("button", { name: "继续处理下一条" })).toBeNull();
    expect(screen.getByRole("button", { name: "查看未关闭问题" })).toBeTruthy();
  });

  it("跨轮次逐项查看未关闭问题，按严重程度覆盖普通和低风险，跳过已关闭项", async () => {
    const second = { ...round, id: "r2", roundNo: 2, name: "第二轮" };
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round, second], [
      issue({ id: "low", severity: "low", title: "段落空格" }),
      issue({ id: "fixed", status: "fixed", severity: "critical" }),
      issue({ id: "medium", severity: "medium", title: "港区标识", status: "accepted" }),
      issue({ id: "urgent", severity: "critical", roundId: second.id, title: "潮汐时间", locationState: "stale" }),
      issue({ id: "ignored", status: "wont_fix" }), issue({ id: "false", status: "false_positive" }),
    ]));
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("heading", { name: "港区标识" });
    fireEvent.click(screen.getByRole("button", { name: "查看未关闭问题" }));
    expect(screen.getByText("未关闭问题 1 / 3 · 第 2 轮")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "潮汐时间" }));
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "下一条未关闭问题" });
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "港区标识" }));
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "段落空格" }));
    expect(next.disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "上一条未关闭问题" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(next.disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("问题标题").value).toBe("港区标识");
  });

  it("高风险按未关闭、严重程度排序，同级沿用轮次顺序，排除其他项目与缺失轮次", () => {
    const second = { ...round, id: "r2", roundNo: 2 };
    const snapshot = snapshotOf([round, second, { ...round, id: "foreign", projectId: "p2" }], [
      issue({ id: "later", roundId: second.id }),
      issue({ id: "ignored", status: "wont_fix", severity: "critical" }),
      issue({ id: "earlier" }), issue({ id: "urgent", roundId: second.id, severity: "critical" }),
      issue({ id: "false", status: "false_positive" }), issue({ id: "other", projectId: "p2" }),
      issue({ id: "missing", roundId: "deleted" }), issue({ id: "wrong", roundId: "foreign" }),
    ]);
    const { high, highOpenCount } = reviewRiskTargets(snapshot, "p1");
    expect(high.map(target => target.issue.id)).toEqual(["urgent", "earlier", "later", "ignored", "false"]);
    expect(highOpenCount).toBe(3);
  });

  it("从空搜索跨轮次查看高风险，重叠的失效问题可切换导航，草稿期间锁定", async () => {
    const second = { ...round, id: "r2", roundNo: 2, name: "第二轮" };
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round, second], [
      issue({ severity: "medium" }),
      issue({ id: "fixed", title: "已校对", severity: "critical", status: "fixed", locationState: "stale" }),
      issue({ id: "high", title: "人物动机" }),
      issue({ id: "urgent", title: "时间矛盾", roundId: second.id, severity: "critical", locationState: "stale" }),
    ]));
    render(<ReviewPanel {...props()} />);
    const jump = await screen.findByRole("button", { name: "查看高风险问题" });
    fireEvent.click(screen.getByRole("button", { name: `审校轮次 ${round.name}` }));
    const search = screen.getByLabelText<HTMLInputElement>("搜索问题标题、描述或证据");
    fireEvent.change(search, { target: { value: "不匹配" } });
    fireEvent.click(jump);
    expect(search.value).toBe("");
    expect(screen.getByText(/高\/严重问题 3 条（未关闭 2 条）/)).toBeTruthy();
    expect(screen.getByText("高风险问题 1 / 3 · 第 2 轮")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "时间矛盾" }));
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "下一条高风险问题" });
    fireEvent.click(next);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "人物动机" }));
    fireEvent.click(next);
    expect(next.disabled).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "已校对" }));
    fireEvent.click(screen.getByRole("button", { name: "查看失效定位" }));
    expect(screen.getByText("失效定位 1 / 2 · 第 1 轮")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "查看高风险问题" }).disabled).toBe(true);
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  });

  it("按轮次跨越状态与搜索筛选定位失效项，聚焦原问题并保留已修复状态", async () => {
    const second = { ...round, id: "r2", roundNo: 2, name: "第二次校对" };
    const third = { ...round, id: "r3", roundNo: 3, name: "第三次校对" };
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round, second, third], [
      issue(), issue({ id: "b", roundId: third.id, title: "同名问题", status: "fixed", locationState: "stale" }),
      issue({ id: "a", roundId: second.id, title: "同名问题", locationState: "stale" }),
    ]));
    render(<ReviewPanel {...props({ archived: true })} />);
    const jump = await screen.findByRole("button", { name: "查看失效定位" });
    const search = await screen.findByLabelText<HTMLInputElement>("搜索问题标题、描述或证据");
    fireEvent.change(search, { target: { value: "不匹配" } });
    fireEvent.click(jump);
    expect(search.value).toBe("");
    expect(screen.getByText("失效定位 1 / 2 · 第 2 轮")).toBeTruthy();
    const previous = screen.getByRole<HTMLButtonElement>("button", { name: "上一条失效定位" });
    const next = screen.getByRole<HTMLButtonElement>("button", { name: "下一条失效定位" });
    expect(previous.disabled).toBe(true);
    fireEvent.click(next);
    expect(screen.getByRole("button", { name: "审校轮次 第三次校对" }).getAttribute("aria-current")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "同名问题" }));
    expect(next.disabled).toBe(true);
    fireEvent.click(previous);
    expect(screen.getByRole("button", { name: "审校轮次 第二次校对" }).getAttribute("aria-current")).toBe("true");
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  });

  it("只有一条定位失效时仍能聚焦，编辑草稿期间不能跳转", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ locationState: "stale" })]));
    render(<ReviewPanel {...props()} />);
    const jump = await screen.findByRole<HTMLButtonElement>("button", { name: "查看失效定位" });
    await screen.findByRole("heading", { name: "灯的颜色不一致" });
    fireEvent.click(jump);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "灯的颜色不一致" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(jump.disabled).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>("问题标题").value).toBe("灯的颜色不一致");
  });

  it("等待快照后选中指定轮次的问题，并显示默认筛选隐藏的已修复问题", async () => {
    let resolve!: (value: NovelReviewSnapshot) => void;
    const snapshot = await api.novelReviewSnapshot();
    api.novelReviewSnapshot.mockReturnValueOnce(new Promise<NovelReviewSnapshot>((done) => { resolve = done; }));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    const view = render(<ReviewPanel {...p} />);
    expect(p.onNavigationConsumed).not.toHaveBeenCalled();
    await act(async () => resolve(snapshot));
    expect(await screen.findByText("目标问题详情")).toBeTruthy();
    expect(screen.getByRole("button", { name: "审校问题 第二轮已修复问题" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "编辑问题" })).toBeNull();
    expect(p.onNavigationConsumed).toHaveBeenCalledWith("review-nav-1");
    view.rerender(<ReviewPanel {...p} />);
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("成功深链提交目标详情后只滚内部主列，并将同一问题标题对焦一次", async () => {
    const p = props({ onNavigationConsumed: vi.fn() });
    const view = render(<div data-testid="outer"><ReviewPanel {...p} /></div>);
    await screen.findByRole("heading", { name: "灯的颜色不一致" });
    const column = document.querySelector<HTMLElement>(".novel-rv-issue-column")!;
    const header = document.querySelector<HTMLElement>(".novel-rv-detail > .workspace-panel__head")!;
    const body = document.querySelector<HTMLElement>(".novel-rv-detail-body")!;
    const outer = screen.getByTestId("outer");
    for (const scroller of [column, outer]) {
      scroller.style.overflowY = "auto";
      Object.defineProperties(scroller, { clientHeight: { value: 300 }, scrollHeight: { value: 1500 } });
    }
    column.scrollTop = 17; outer.scrollTop = 55; body.scrollTop = 135;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue({ top: 100, bottom: 400 } as DOMRect);
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(() => ({ top: 900 - column.scrollTop } as DOMRect));
    const heading = screen.getByRole("heading", { name: "灯的颜色不一致" });
    const focus = vi.spyOn(heading, "focus");
    const windowScroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    const target = request();
    view.rerender(<div data-testid="outer"><ReviewPanel {...p} navigationRequest={target} /></div>);
    await screen.findByRole("heading", { name: "第二轮已修复问题" });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "第二轮已修复问题" }));
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    expect(column.scrollTop).toBe(800);
    expect(body.scrollTop).toBe(0);
    expect(outer.scrollTop).toBe(55);
    expect(windowScroll).not.toHaveBeenCalled();
    column.scrollTop = 12;
    view.rerender(<div data-testid="outer"><ReviewPanel {...p} navigationRequest={target} /></div>);
    expect(column.scrollTop).toBe(12);
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it.each([390, 650])("点击问题后标题从 %i 开始，被主列部分或完全裁切时只滚动内部", async (top) => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [
      issue(), issue({ id: "other", title: "港区标识", severity: "medium" }),
    ]));
    render(<div data-testid="outer"><ReviewPanel {...props()} /></div>);
    const heading = await screen.findByRole("heading", { name: "灯的颜色不一致" });
    const row = screen.getByRole("button", { name: "审校问题 港区标识" });
    const column = document.querySelector<HTMLElement>(".novel-rv-issue-column")!;
    const header = document.querySelector<HTMLElement>(".novel-rv-detail > .workspace-panel__head")!;
    const outer = screen.getByTestId("outer");
    for (const scroller of [column, outer]) {
      scroller.style.overflowY = "auto";
      Object.defineProperties(scroller, { clientHeight: { value: 300 }, scrollHeight: { value: 1200 } });
    }
    outer.scrollTop = 40;
    vi.spyOn(column, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 500, 300));
    vi.spyOn(header, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top - 80 - column.scrollTop, 500, 60));
    vi.spyOn(heading, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, top - column.scrollTop, 300, 24));
    row.focus();
    fireEvent.click(row);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "港区标识" }));
    expect(heading.getBoundingClientRect().bottom).toBeLessThanOrEqual(400);
    expect(outer.scrollTop).toBe(40);
  });

  it("切换问题从头阅读，重复点击同一项时不抢焦点也不重置阅读位置", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [
      issue(), issue({ id: "other", title: "港区标识", severity: "medium" }),
    ]));
    render(<ReviewPanel {...props()} />);
    const row = await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" });
    const column = document.querySelector<HTMLElement>(".novel-rv-issue-column")!;
    const body = document.querySelector<HTMLElement>(".novel-rv-detail-body")!;
    column.scrollTop = 70; body.scrollTop = 135;
    row.focus();
    fireEvent.click(row);
    expect(document.activeElement).toBe(row);
    expect(column.scrollTop).toBe(70);
    expect(body.scrollTop).toBe(135);
    const other = screen.getByRole("button", { name: "审校问题 港区标识" });
    other.focus();
    fireEvent.click(other);
    expect(document.activeElement).toBe(other);
    expect(column.scrollTop).toBe(70);
    expect(body.scrollTop).toBe(0);
  });

  it("目标被删除时提示并消费请求，不按标题或首条猜测目标", async () => {
    const p = props({ navigationRequest: request("deleted"), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("目标问题详情")).toBeNull();
  });

  it("问题存在但所属轮次缺失时不定位", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ id: "issue-2", roundId: "deleted-round" })]));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("过期请求在读取尚未完成时直接丢弃", async () => {
    api.novelReviewSnapshot.mockReturnValue(new Promise(() => {}));
    const p = props({ navigationRequest: request("issue-2", Date.now() - 20_000), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已过期")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("目标问题详情")).toBeNull();
  });

  it("其他项目的同 ID 问题不能成为定位目标", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ id: "issue-2", projectId: "p2" })]));
    const p = props({ navigationRequest: request(), onNavigationConsumed: vi.fn() });
    render(<ReviewPanel {...p} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("已不存在")));
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });

  it("新定位请求不关闭或覆盖已打开的审校草稿", async () => {
    const p = props({ onNavigationConsumed: vi.fn() });
    const view = render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    fireEvent.change(screen.getByLabelText("问题标题"), { target: { value: "正在编辑的草稿" } });
    screen.getByLabelText("问题标题").focus();
    view.rerender(<ReviewPanel {...p} navigationRequest={request()} />);
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("草稿已保留")));
    expect((screen.getByLabelText("问题标题") as HTMLInputElement).value).toBe("正在编辑的草稿");
    expect(document.activeElement).toBe(screen.getByLabelText("问题标题"));
    expect(screen.queryByText("目标问题详情")).toBeNull();
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
  });
});

describe("审校问题修稿链路", () => {
  beforeEach(() => {
    api.novelChapterList.mockResolvedValue({ chapters: [{ id: "ch1", projectId: "p1", title: "B 第一章", volumeId: null }] });
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ status: "in_progress" })]));
  });

  it("从已保存的问题打开对应章节并携带原问题 ID，不自动修改正文或关闭问题", async () => {
    const p = props({ navigateTo: vi.fn() });
    render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开关联正文" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "ch1", returnTo: { moduleId: "review", issueId: "issue-1" } });
    expect(p.switchModule).not.toHaveBeenCalled();
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  });

  it("只关联场景时使用已读取场景所属章，不根据标题猜测章节", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ chapterId: null, sceneId: "scene-1" })]));
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "scene-1", chapterId: "ch1", title: "灯下" }], links: [] });
    const p = props({ navigateTo: vi.fn() });
    render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开关联正文" }));
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "ch1", returnTo: { moduleId: "review", issueId: "issue-1" } });
  });

  it("关联章已删除时禁用精确正文入口，保留证据和说明", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const p = props({ navigateTo: vi.fn() });
    render(<ReviewPanel {...p} />);
    const open = await screen.findByRole<HTMLButtonElement>("button", { name: "打开关联正文" });
    expect(open.disabled).toBe(true);
    expect(screen.getByText("未找到可用的关联章节，无法打开对应正文。")).toBeTruthy();
    expect(screen.getByText("第二段")).toBeTruthy();
    fireEvent.click(open);
    expect(p.navigateTo).not.toHaveBeenCalled();
  });

  it("历史证据失效时仅打开当前章节，并明确需要重新核对位置", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([round], [issue({ locationState: "stale" })]));
    const p = props({ navigateTo: vi.fn() });
    render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开关联正文" }));
    expect(screen.getByText(/证据来自历史正文/)).toBeTruthy();
    expect(p.navigateTo).toHaveBeenCalledWith({ moduleId: "manuscript", chapterId: "ch1", returnTo: { moduleId: "review", issueId: "issue-1" } });
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
  });

  it("缺少精确导航时仅使用前往正文文案；草稿编辑时不显示离开入口", async () => {
    const p = props();
    render(<ReviewPanel {...p} />);
    fireEvent.click(await screen.findByRole("button", { name: "前往正文" }));
    expect(p.switchModule).toHaveBeenCalledWith("manuscript");
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(screen.queryByRole("button", { name: "前往正文" })).toBeNull();
  });

  it("标记已修复需要填写原因，保存后仍能核对原问题与历史，同时保留搜索条件", async () => {
    const original = issue({ status: "in_progress" });
    const fixed = issue({ status: "fixed", revision: 2 });
    api.novelReviewIssueSave.mockResolvedValue(fixed);
    const p = props({ navigateTo: vi.fn() });
    render(<ReviewPanel {...p} />);
    await screen.findByRole("button", { name: "编辑问题" });
    fireEvent.change(screen.getByLabelText("搜索问题标题、描述或证据"), { target: { value: "灯的颜色" } });
    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    fireEvent.click(screen.getByRole("combobox", { name: "问题状态" }));
    fireEvent.click(screen.getByRole("option", { name: "已修复" }));
    fireEvent.click(screen.getByRole("button", { name: "保存问题" }));
    expect(api.novelReviewIssueSave).not.toHaveBeenCalled();
    const reason = "已核对当前正文，统一为暖黄";
    fireEvent.change(screen.getByLabelText(/^状态变更原因/), { target: { value: reason } });
    api.novelReviewSnapshot.mockResolvedValue({
      ...snapshotOf([round], [fixed]),
      history: [{ id: "history-fixed", issueId: fixed.id, fromStatus: original.status, toStatus: "fixed", reason, changedAt: fixed.updatedAt }],
    });
    fireEvent.click(screen.getByRole("button", { name: "保存问题" }));
    await waitFor(() => expect(p.onNotice).toHaveBeenCalledWith("ok", expect.stringContaining(fixed.title)));
    expect(screen.queryByRole("button", { name: "查看未关闭问题" })).toBeNull();
    expect(api.novelReviewIssueSave).toHaveBeenCalledWith("p1", expect.objectContaining({ status: "fixed", statusReason: reason }), "issue-1", 1);
    expect(screen.getByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeTruthy();
    expect((screen.getByLabelText("搜索问题标题、描述或证据") as HTMLInputElement).value).toBe("灯的颜色");
    expect(within(screen.getByRole("group", { name: "问题状态筛选" })).getByRole("button", { name: "全部" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(/已核对当前正文，统一为暖黄/)).toBeTruthy();
    expect(screen.getByText(/已修复；正文不会被自动改写/)).toBeTruthy();
  });
});
