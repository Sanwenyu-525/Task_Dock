/**
 * @vitest-environment jsdom
 */
//! 日历变体（双栏 / 双月规划 / 极简胶囊）：数据完整性 + 交互契约。
//!
//! 锁死与 DateTimePicker 相同的底线：
//! - 打开、翻月不触发 onChange；值未变不重复提交；
//! - 换日期保留时分、改时间保留日期；清除映射为空串并触发 onClear。

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import DateTimeDualPicker from "./DateTimeDualPicker";
import DateTimePlannerPicker from "./DateTimePlannerPicker";
import DateTimeCapsulePicker from "./DateTimeCapsulePicker";
import { shiftDay, todayIsoDate } from "../../lib/datetime";
import { setWindowEscapeHandler } from "../../lib/overlayStack";

const DUE = "2026-10-30T18:30";

afterEach(() => {
  cleanup();
  setWindowEscapeHandler(null);
});

function DualHarness({
  initial = DUE,
  onChange,
  onClear,
  minuteStep,
}: {
  initial?: string;
  onChange?: (value: string) => void;
  onClear?: () => void;
  minuteStep?: number;
}) {
  const [value, setValue] = useState(initial);
  return (
    <DateTimeDualPicker
      ariaLabel="截止时间"
      value={value}
      minuteStep={minuteStep}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      onClear={onClear}
    />
  );
}

function PlannerHarness({
  initial = DUE,
  onChange,
  onClear,
}: {
  initial?: string;
  onChange?: (value: string) => void;
  onClear?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <DateTimePlannerPicker
      ariaLabel="截止时间"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      onClear={onClear}
    />
  );
}

function CapsuleHarness({
  initial = DUE,
  onChange,
  onClear,
}: {
  initial?: string;
  onChange?: (value: string) => void;
  onClear?: () => void;
}) {
  const [value, setValue] = useState(initial);
  return (
    <DateTimeCapsulePicker
      ariaLabel="截止时间"
      value={value}
      onChange={(next) => {
        setValue(next);
        onChange?.(next);
      }}
      onClear={onClear}
    />
  );
}

describe("DateTimeDualPicker（双栏 · 原生延续）", () => {
  it("触发器展示本地时间，展开后露出时/分滚轮列", async () => {
    const user = userEvent.setup();
    render(<DualHarness />);
    const trigger = screen.getByRole("button", { name: "截止时间" });
    expect(trigger.textContent).toContain("2026-10-30 18:30");

    await user.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("dialog", { name: "截止时间" })).toBeTruthy();
    const hours = screen.getByRole("listbox", { name: "小时" });
    expect(within(hours).getByRole("option", { name: "18" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("listbox", { name: "分钟" })).toBeTruthy();
  });

  it("打开与翻月不触发 onChange", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DualHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    await user.click(screen.getByRole("button", { name: "下个月" }));
    await user.click(screen.getByRole("button", { name: "上个月" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("换日期保留时分，换时分保留日期", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DualHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));

    await user.click(screen.getByRole("button", { name: "2026-11-01" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-01T18:30");

    await user.click(within(screen.getByRole("listbox", { name: "小时" })).getByRole("option", { name: "09" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-01T09:30");

    await user.click(within(screen.getByRole("listbox", { name: "分钟" })).getByRole("option", { name: "45" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-01T09:45");
  });

  it("点回原来那一项不重复提交", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DualHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    await user.click(screen.getByRole("button", { name: "2026-10-30" }));
    await user.click(within(screen.getByRole("listbox", { name: "小时" })).getByRole("option", { name: "18" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("minuteStep 控制分钟列步进", async () => {
    const user = userEvent.setup();
    render(<DualHarness minuteStep={15} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const minutes = screen.getByRole("listbox", { name: "分钟" });
    expect(within(minutes).getAllByRole("option").map((item) => item.textContent)).toEqual(["00", "15", "30", "45"]);
  });

  it("清空提交空串并触发 onClear", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(<DualHarness onChange={onChange} onClear={onClear} />);
    await user.click(screen.getByRole("button", { name: "清空日期时间" }));
    expect(onChange).toHaveBeenCalledWith("");
    expect(onClear).toHaveBeenCalled();
  });

  it("滚轮列支持方向键移动焦点", async () => {
    const user = userEvent.setup();
    render(<DualHarness />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const hours = screen.getByRole("listbox", { name: "小时" });
    const current = within(hours).getByRole("option", { name: "18" });
    current.focus();
    fireEvent.keyDown(hours, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("19");
  });
});

describe("DateTimePlannerPicker（双月规划）", () => {
  it("展开后并排显示当前月与下个月", async () => {
    const user = userEvent.setup();
    render(<PlannerHarness />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const dialog = screen.getByRole("dialog", { name: "截止时间" });
    expect(within(dialog).getByText("2026 年 10 月")).toBeTruthy();
    expect(within(dialog).getByText("2026 年 11 月")).toBeTruthy();
  });

  it("选中第二个月里的日期并翻页同步推进两个月", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PlannerHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const secondMonth = screen.getByRole("table", { name: "2026 年 11 月" });
    await user.click(within(secondMonth).getByRole("button", { name: "2026-11-02" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-02T18:30");

    await user.click(screen.getByRole("button", { name: "下个月" }));
    expect(screen.getByText("2026 年 12 月")).toBeTruthy();
    expect(screen.getByText("2027 年 1 月")).toBeTruthy();
  });

  it("快捷预设「明天」落到明天 09:00，步进保留日期", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<PlannerHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    await user.click(screen.getByRole("button", { name: /明天/ }));
    const tomorrow = shiftDay(todayIsoDate(), 1);
    expect(onChange).toHaveBeenLastCalledWith(`${tomorrow}T09:00`);

    await user.click(screen.getByRole("button", { name: "小时加一" }));
    expect(onChange).toHaveBeenLastCalledWith(`${tomorrow}T10:00`);
  });

  it("清空与今天按钮", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const onClear = vi.fn();
    render(<PlannerHarness onChange={onChange} onClear={onClear} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    await user.click(screen.getByRole("button", { name: "清除" }));
    expect(onChange).toHaveBeenLastCalledWith("");
    expect(onClear).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "今天" }));
    expect(onChange).toHaveBeenLastCalledWith(`${todayIsoDate()}T09:00`);
  });
});

describe("DateTimeCapsulePicker（极简胶囊）", () => {
  it("展开后顶部直接显示选中日期与时间", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const dialog = screen.getByRole("dialog", { name: "截止时间" });
    expect(within(dialog).getByText("10月30日")).toBeTruthy();
    expect(within(dialog).getByText("18:30")).toBeTruthy();
  });

  it("时间胶囊一点即选，步进保留日期", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CapsuleHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const dialog = screen.getByRole("dialog", { name: "截止时间" });

    await user.click(within(dialog).getByRole("button", { name: "09:00" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-10-30T09:00");

    await user.click(within(dialog).getByRole("button", { name: "分钟减一" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-10-30T09:59");
  });

  it("圆形日格换日期保留时间，清除与此刻可用", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CapsuleHarness onChange={onChange} />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const dialog = screen.getByRole("dialog", { name: "截止时间" });

    await user.click(within(dialog).getByRole("button", { name: "2026-11-02" }));
    expect(onChange).toHaveBeenLastCalledWith("2026-11-02T18:30");

    await user.click(within(dialog).getByRole("button", { name: "清空" }));
    expect(onChange).toHaveBeenLastCalledWith("");

    await user.click(within(dialog).getByRole("button", { name: "现在" }));
    expect(onChange.mock.calls.at(-1)?.[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  });

  it("键盘 Enter 展开后焦点进入当前选中日，方向键与 Enter 可选日", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<CapsuleHarness onChange={onChange} />);
    await user.tab();
    const trigger = screen.getByRole("button", { name: "截止时间" });
    expect(document.activeElement).toBe(trigger);

    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-10-30"),
    );

    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "ArrowRight" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-10-31"),
    );
    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "Enter" });
    expect(onChange).toHaveBeenLastCalledWith("2026-10-31T18:30");
  });

  it("PageDown / PageUp 翻月后焦点留在同一天，后续方向键仍可用", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    const dialog = screen.getByRole("dialog", { name: "截止时间" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-10-30"),
    );

    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "PageDown" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-11-30"),
    );
    expect(within(dialog).getByText("2026 年 11 月")).toBeTruthy();

    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "PageUp" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-10-30"),
    );
    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "ArrowLeft" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-10-29"),
    );
  });

  it("月末 PageDown 按目标月天数钳制（1 月 31 日 → 2 月 28 日）", async () => {
    const user = userEvent.setup();
    render(<CapsuleHarness initial="2026-01-31T18:30" />);
    await user.click(screen.getByRole("button", { name: "截止时间" }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-01-31"),
    );

    fireEvent.keyDown(document.activeElement!.closest("tbody")!, { key: "PageDown" });
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("2026-02-28"),
    );
  });
});