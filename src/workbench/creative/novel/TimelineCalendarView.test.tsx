/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TimelineBoard } from "./TimelineBoard";
import { emptyEventDraft, type NovelTimelineEvent } from "./timelineScene";

vi.mock("./ipc", () => ({
  novelCharacterList: async () => ({ characters: [], truncated: false }),
  novelWorldviewList: async () => ({ entries: [], truncated: false }),
}));
afterEach(cleanup);

function event(title: string, overrides: Partial<NovelTimelineEvent> = {}): NovelTimelineEvent {
  return {
    ...emptyEventDraft(), id: title, title, projectId: "p",
    createdAt: "2035-01-01", updatedAt: "2035-01-01", ...overrides,
  };
}

const day = { timeKind: "absolute", timePrecision: "day" } as const;
const uncertain = Array.from({ length: 55 }, (_, i) => event(`未定事件 ${i}`));
const story = [
  ...uncertain,
  event("清晨关门", { ...day, startValue: "2024-02-29" }),
  event("傍晚归航", { ...day, startValue: "2024-02-29" }),
  event("跨月封港", { timeKind: "interval", timePrecision: "day", startValue: "2024-02-29", endValue: "2024-03-02" }),
  event("二月商会", { timeKind: "absolute", timePrecision: "month", startValue: "2024年2月" }),
  event("年度修缮", { timeKind: "absolute", timePrecision: "year", startValue: "2024" }),
  event("远年新港", { ...day, startValue: "2188-09-08" }),
];

function board(selectedId: string, navigationRequestId?: string, onSelect = vi.fn(), events = story) {
  return <TimelineBoard projectId="p" snapshot={{ events, eventLinks: [], presentations: [], relations: [] }}
    selectedId={selectedId} onSelect={onSelect} onCreate={vi.fn()} navigationRequestId={navigationRequestId}
    chapters={[]} characters={[]} worldviews={[]} plotlines={[]} characterTruncated={false} worldviewTruncated={false}
    refErrors={{ chapters: null, characters: null, worldviews: null, storyPlanning: null, scenePlanning: null }} archived />;
}

function openCalendar() {
  fireEvent.click(screen.getByRole("tab", { name: "故事日历" }));
}
function button(name: string | RegExp) {
  return screen.getByRole("button", { name });
}

it("归档日历包含列表第 50 条以后的事件，按年、月、日逐层核对区间与精度", () => {
  const onSelect = vi.fn();
  render(board("清晨关门", undefined, onSelect));
  openCalendar();
  const switcher = screen.getByRole("tablist", { name: "时间线视图" });
  const calendar = screen.getByRole("tabpanel", { name: "故事日历" });
  const scale = within(calendar).getByRole("tablist", { name: "故事日历刻度" });
  for (const localControl of [switcher, scale]) {
    expect(localControl.getAttribute("data-tab-appearance")).toBe("segmented");
    expect(localControl.classList.contains("ui-horizontal-tabs")).toBe(false);
  }
  const year = within(scale).getByRole("tab", { selected: true });
  const yearPanel = document.getElementById(year.getAttribute("aria-controls")!);
  expect(yearPanel?.getAttribute("aria-labelledby")).toBe(year.id);
  expect(calendar.contains(yearPanel)).toBe(true);
  expect((button("新建事件") as HTMLButtonElement).disabled).toBe(true);
  expect(within(screen.getByRole("group", { name: "各月事件分布" })).getAllByRole("button")).toHaveLength(12);
  expect(screen.queryByRole("navigation", { name: "时间线事件分页" })).toBeNull();
  expect(button("2024年3月，1 个事件")).toBeTruthy();
  fireEvent.click(button("2024年2月，4 个事件"));
  expect(screen.getByRole("heading", { name: "2024年2月" })).toBe(document.activeElement);
  expect(within(screen.getByRole("group", { name: "每日事件分布" })).getAllByRole("button")).toHaveLength(29);
  expect(button("2024年2月28日，0 个事件")).toBeTruthy();
  const coarse = screen.getByRole("list", { name: "具体日期未定" });
  expect(within(coarse).getAllByRole("button")).toHaveLength(2);
  fireEvent.click(button("2024年2月29日，3 个事件"));
  expect(within(screen.getByRole("list", { name: "当日事件" })).getAllByRole("button")).toHaveLength(3);
  expect(button(/跨月封港.*2024-02-29 → 2024-03-02/)).toBeTruthy();
  fireEvent.click(button(/傍晚归航/));
  expect(onSelect).toHaveBeenCalledWith("傍晚归航");
  fireEvent.click(button("下一日"));
  expect(screen.getByRole("heading", { name: "2024年3月1日" })).toBeTruthy();
  expect(within(screen.getByRole("list", { name: "当日事件" })).getAllByRole("button")).toHaveLength(1);
});

it("空窗口可直达首个筛选结果，手动翻到远年不会被旧选中项拉回", () => {
  render(board("远年新港"));
  openCalendar();
  fireEvent.change(screen.getByLabelText("搜索时间线事件"), { target: { value: "关门" } });
  expect(screen.getByRole("heading", { name: "2188年" })).toBeTruthy();
  fireEvent.click(button("查看首个匹配日期"));
  expect(screen.getByRole("heading", { name: "2024年" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /傍晚归航/ })).toBeNull();
  expect(button(/清晨关门/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("跳转年份"), { target: { value: "9999" } });
  fireEvent.click(button("跳转到输入年份"));
  expect(screen.getByRole("heading", { name: "9999年" })).toBeTruthy();
  expect((button("下一年") as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByLabelText("搜索时间线事件") as HTMLInputElement).value).toBe("关门");
});

it("定位未定事件自动展开并找回所在页和焦点，外部定位可重回同一故事日期", () => {
  const view = render(board("未定事件 54"));
  openCalendar();
  expect(button(/^未定位事件/).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button("定位原事件"));
  expect(button(/^未定位事件/).getAttribute("aria-expanded")).toBe("true");
  expect(button(/未定事件 54/)).toBe(document.activeElement);
  view.rerender(board("远年新港", "request-1"));
  expect(screen.getByRole("heading", { name: "2188年9月8日" })).toBeTruthy();
  fireEvent.click(button("下一日"));
  expect(screen.getByRole("heading", { name: "2188年9月9日" })).toBeTruthy();
  view.rerender(board("远年新港", "request-2"));
  expect(screen.getByRole("heading", { name: "2188年9月8日" })).toBeTruthy();
});

it("只有相对、模糊、自定义和未知时间时展示原文，没有默认公历窗口", () => {
  const onSelect = vi.fn();
  const events = [
    event("风暴"),
    event("归队", { timeKind: "relative", timePrecision: "day", relativeAnchorEventId: "风暴", relativeOffset: "三天后" }),
    event("大雪", { ...day, startValue: "冬初" }),
    event("庆典", { ...day, startValue: "0200-01-01", calendarRef: "星月历" }),
  ];
  render(board("风暴", undefined, onSelect, events));
  openCalendar();
  expect(screen.queryByRole("tablist", { name: "故事日历刻度" })).toBeNull();
  expect(button(/归队.*三天后.*相对「风暴」/)).toBeTruthy();
  expect(button(/大雪.*冬初/)).toBeTruthy();
  fireEvent.click(button(/庆典.*0200-01-01.*星月历/));
  expect(onSelect).toHaveBeenCalledWith("庆典");
});
