/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WritingActivitySnapshot } from "./writingActivityIpc";

const api = vi.hoisted(() => ({
  novelWritingActivityGet: vi.fn(),
  novelWritingActivitySettingsSave: vi.fn(),
  novelWritingActivityClear: vi.fn(),
}));
vi.mock("./writingActivityIpc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: vi.fn() }));
import { WritingActivityCalendar } from "./WritingActivityCalendar";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";

const snapshot: WritingActivitySnapshot = {
  settings: { enabled: true, timezone: "+08:00" },
  today: "2026-12-07", month: "2026-12", streak: 3,
  days: [
    { date: "2026-12-05", netWords: 100, saveCount: 1 },
    { date: "2026-12-06", netWords: 0, saveCount: 2 },
    { date: "2026-12-07", netWords: -25, saveCount: 3 },
  ],
};
const props = { projectId: "p1", archived: false };
const button = (name: string | RegExp) => screen.getByRole("button", { name }) as HTMLButtonElement;
const loaded = () => screen.findByRole("table", { name: "2026 年 12 月写作记录" });
beforeEach(() => {
  vi.clearAllMocks();
  api.novelWritingActivityGet.mockResolvedValue(snapshot);
  api.novelWritingActivitySettingsSave.mockImplementation(async (_projectId, settings) => settings);
  api.novelWritingActivityClear.mockResolvedValue({ deleted: 2 });
});
afterEach(cleanup);

describe("写作日历的真实统计", () => {
  it("显示负净增，区分零增量保存与无记录，计算月净增和写作天数", async () => {
    render(<WritingActivityCalendar {...props} />);
    const table = await loaded();
    expect(screen.getByText("-25 字")).toBeTruthy();
    expect(screen.getByText("+75 字")).toBeTruthy();
    expect(screen.getAllByText("3 天")).toHaveLength(2);
    expect(within(table).getAllByRole("columnheader")).toHaveLength(7);
    fireEvent.click(button("2026-12-06，净增 0 字，保存 2 次"));
    expect(screen.getByText("净增 0 字，成功保存 2 次。当天有保存，净字数未变化。")).toBeTruthy();
    fireEvent.click(button("2026-12-04，无保存记录"));
    expect(screen.getByText("当天没有保存记录。")).toBeTruthy();
    expect(button("删除所选日期记录").disabled).toBe(true);
  });

  it("浏览历史月时单独读取今日统计，月份变化不移动历史归档日", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    api.novelWritingActivityGet.mockImplementation(async (_id, month) => month === "2026-11"
      ? { ...snapshot, month, days: [{ date: "2026-11-30", netWords: 40, saveCount: 1 }] } : snapshot);
    fireEvent.click(button("上个月"));
    await screen.findByRole("table", { name: "2026 年 11 月写作记录" });
    expect(api.novelWritingActivityGet).toHaveBeenCalledWith("p1", "2026-12");
    expect(screen.getByText("-25 字")).toBeTruthy();
    expect(button("2026-11-30，净增 +40 字，保存 1 次")).toBeTruthy();
    fireEvent.click(button("回到本月"));
    await loaded();
  });

  it("今日补查失败时保留历史月；今日不冒充零，刷新后恢复", async () => {
    const past = { ...snapshot, month: "2026-11", days: [{ date: "2026-11-30", netWords: 40, saveCount: 1 }] };
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    api.novelWritingActivityGet.mockResolvedValueOnce(past).mockRejectedValueOnce(new Error("今日库忙"));
    fireEvent.click(button("上个月"));

    const table = await screen.findByRole("table", { name: "2026 年 11 月写作记录" });
    expect(within(table).getByRole("button", { name: "2026-11-30，净增 +40 字，保存 1 次" })).toBeTruthy();
    expect(screen.getByText("+40 字")).toBeTruthy();
    expect(screen.getByText("3 天")).toBeTruthy();
    expect(screen.getByText("今日统计暂无法读取：今日库忙")).toBeTruthy();
    const todayCard = screen.getByText("今日净增（2026-12-07）").parentElement!;
    expect(within(todayCard).getByText("—")).toBeTruthy();
    expect(within(todayCard).queryByText("0 字")).toBeNull();
    expect(within(todayCard).queryByText("今天还没有保存记录")).toBeNull();
    expect(screen.queryByText("写作活动读取失败")).toBeNull();

    api.novelWritingActivityGet.mockResolvedValueOnce(past).mockResolvedValueOnce(snapshot);
    fireEvent.click(button("刷新日历"));
    expect(await within(todayCard).findByText("-25 字")).toBeTruthy();
    expect(within(todayCard).queryByText(/今日统计暂无法读取/)).toBeNull();
  });

  it("历史月的旧今日补查失败不能覆盖同月更新后的今日统计", async () => {
    const past = { ...snapshot, month: "2026-11", days: [{ date: "2026-11-30", netWords: 40, saveCount: 1 }] };
    let failOld!: (error: Error) => void;
    const oldToday = new Promise<WritingActivitySnapshot>((_, reject) => { failOld = reject; });
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    api.novelWritingActivityGet.mockResolvedValueOnce(past).mockReturnValueOnce(oldToday);
    fireEvent.click(button("上个月"));
    await waitFor(() => expect(api.novelWritingActivityGet).toHaveBeenLastCalledWith("p1", "2026-12"));

    api.novelWritingActivityGet.mockResolvedValueOnce(past).mockResolvedValueOnce(snapshot);
    act(() => vi.mocked(useProjectOperationRefresh).mock.lastCall![2]());
    await screen.findByRole("table", { name: "2026 年 11 月写作记录" });
    expect(screen.getByText("-25 字")).toBeTruthy();
    await act(async () => failOld(new Error("过期的今日补查")));
    expect(screen.getByText("-25 字")).toBeTruthy();
    expect(screen.queryByText(/过期的今日补查/)).toBeNull();
  });

  it("首载失败与旧后端不伪装成零产出，允许重试", async () => {
    api.novelWritingActivityGet.mockRejectedValueOnce(new Error("Command novel_writing_activity_get not found"));
    render(<WritingActivityCalendar {...props} />);
    await screen.findByText("当前后端尚不支持写作活动");
    expect(screen.queryByText("0 字")).toBeNull();
    fireEvent.click(button("重试日历"));
    await loaded();
  });

  it("同月刷新失败标记旧数据且禁止写入，重试后恢复", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    api.novelWritingActivityGet.mockRejectedValueOnce(new Error("数据库忙"));
    fireEvent.click(button("刷新日历"));
    await screen.findByText("日历更新失败，正在显示上次数据");
    expect(screen.getByText("+75 字")).toBeTruthy();
    expect(button("记录设置").disabled).toBe(true);
    fireEvent.click(button("重试日历"));
    await waitFor(() => expect(button("记录设置").disabled).toBe(false));
  });

  it("切项目后不接受旧项目迟到响应", async () => {
    let resolveOld!: (value: WritingActivitySnapshot) => void;
    api.novelWritingActivityGet.mockImplementation((id) => id === "p1"
      ? new Promise((resolve) => { resolveOld = resolve; })
      : Promise.resolve({ ...snapshot, days: [] }));
    const view = render(<WritingActivityCalendar {...props} />);
    view.rerender(<WritingActivityCalendar projectId="p2" archived={false} />);
    await loaded();
    await act(async () => resolveOld(snapshot));
    expect(screen.queryByText("+75 字")).toBeNull();
    expect(screen.getByText("今天还没有保存记录")).toBeTruthy();
  });

  it("同月连续重读只接收最新结果，外部更新不会覆盖打开的设置", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    let resolveOld!: (value: WritingActivitySnapshot) => void;
    api.novelWritingActivityGet.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    api.novelWritingActivityGet.mockResolvedValue({ ...snapshot, days: [{ date: "2026-12-07", netWords: 900, saveCount: 4 }] });
    fireEvent.click(button("刷新日历"));
    const refresh = vi.mocked(useProjectOperationRefresh).mock.lastCall![2];
    act(() => refresh());
    await screen.findAllByText("+900 字");
    await act(async () => resolveOld(snapshot));
    expect(screen.queryByText("+75 字")).toBeNull();
    fireEvent.click(button("记录设置"));
    expect(vi.mocked(useProjectOperationRefresh).mock.lastCall![3]).toBe(true);
  });
});

describe("写作活动设置与删除", () => {
  it("设置使用统一选择器，支持固定偏移与关闭记录，并显式保存", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    fireEvent.click(button("记录设置"));
    fireEvent.click(screen.getByRole("switch", { name: "记录写作活动" }));
    fireEvent.click(screen.getByRole("combobox", { name: "归档时区" }));
    fireEvent.click(await screen.findByRole("option", { name: "固定 UTC -05:00" }));
    expect(document.querySelector("select")).toBeNull();
    fireEvent.click(button("保存设置"));
    await waitFor(() => expect(api.novelWritingActivitySettingsSave).toHaveBeenCalledWith("p1", { enabled: false, timezone: "-05:00" }));
    await screen.findByText("写作活动设置已保存，历史归档日期保持不变。");
  });

  it("保留列表外偏移并支持自定义、校验与失败重试", async () => {
    api.novelWritingActivityGet.mockResolvedValue({ ...snapshot, settings: { enabled: true, timezone: "+05:30" } });
    api.novelWritingActivitySettingsSave.mockRejectedValueOnce(new Error("保存被拒绝"));
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    fireEvent.click(button("记录设置"));
    const offset = screen.getByLabelText("固定 UTC 偏移") as HTMLInputElement;
    expect(offset.value).toBe("+05:30");
    fireEvent.change(offset, { target: { value: "+25:00" } });
    expect(button("保存设置").disabled).toBe(true);
    fireEvent.change(offset, { target: { value: "+09:30" } });
    fireEvent.click(button("保存设置"));
    await screen.findByText(/保存失败：保存被拒绝/);
    expect((screen.getByLabelText("固定 UTC 偏移") as HTMLInputElement).value).toBe("+09:30");
    fireEvent.click(button("保存设置"));
    await waitFor(() => expect(api.novelWritingActivitySettingsSave).toHaveBeenLastCalledWith("p1", { enabled: true, timezone: "+09:30" }));
  });

  it("删除前显示确切日期，取消不写入，确认后保留删除回执", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    fireEvent.click(button("删除所选日期记录"));
    const dialog = screen.getByRole("dialog", { name: "删除 2026-12-07 的写作活动记录？" });
    expect(within(dialog).getByText(/只删除 2026-12-07/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(api.novelWritingActivityClear).not.toHaveBeenCalled();
    fireEvent.click(button("删除所选日期记录"));
    fireEvent.click(button("确认删除记录"));
    await waitFor(() => expect(api.novelWritingActivityClear).toHaveBeenCalledWith("p1", "2026-12-07"));
    await screen.findByText("已删除 2026-12-07 的写作活动记录（2 条），正文保持不变。");
  });

  it("全书删除失败保持确认范围，可重试且不自动重放", async () => {
    api.novelWritingActivityClear.mockRejectedValueOnce(new Error("删除被拒绝"));
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    fireEvent.click(button("删除全书记录"));
    expect(screen.getByRole("dialog", { name: "删除全书写作活动记录？" })).toBeTruthy();
    fireEvent.click(button("确认删除记录"));
    await screen.findByText(/删除失败：删除被拒绝/);
    expect(api.novelWritingActivityClear).toHaveBeenCalledTimes(1);
    fireEvent.click(button("确认删除记录"));
    await waitFor(() => expect(api.novelWritingActivityClear).toHaveBeenLastCalledWith("p1", undefined));
  });

  it("归档项目可查月份与日期，所有写入口消失", async () => {
    render(<WritingActivityCalendar {...props} archived />);
    await loaded();
    expect(screen.getByText(/项目已归档，写作活动只读/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "记录设置" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除全书记录" })).toBeNull();
    fireEvent.click(button("2026-12-06，净增 0 字，保存 2 次"));
    expect(screen.getByText(/当天有保存，净字数未变化/)).toBeTruthy();
  });

  it("设置可通过 Escape 取消，并保留统一按钮 DOM 顺序", async () => {
    render(<WritingActivityCalendar {...props} />);
    await loaded();
    fireEvent.click(button("记录设置"));
    const dialog = screen.getByRole("dialog", { name: "写作活动记录设置" });
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.indexOf(button("保存设置"))).toBeLessThan(buttons.indexOf(button("取消")));
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.novelWritingActivitySettingsSave).not.toHaveBeenCalled();
  });
});
