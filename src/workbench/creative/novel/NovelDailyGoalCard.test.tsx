/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NovelDailyGoalState } from "../../../lib/bridge";
import { NovelDailyGoalCard } from "./NovelDailyGoalCard";

function goalState(overrides: Partial<NovelDailyGoalState> = {}): NovelDailyGoalState {
  return {
    projectId: "p1",
    date: "2026-12-24",
    target: 1000,
    restDays: [0],
    isRestDay: false,
    todayWords: { computer: 420, phone: 230, total: 650 },
    achieved: false,
    remaining: 350,
    updatedAt: null,
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("NovelDailyGoalCard", () => {
  it("distinguishes local publication status from a real error without claiming phone delivery", () => {
    const { rerender } = render(<NovelDailyGoalCard state={goalState({ snapshotPublication: "pending" })} onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("字数已在本地记录，待手机快照发布。");
    expect(screen.getByRole("status").getAttribute("data-publication")).toBe("pending");
    expect(screen.queryByRole("alert")).toBeNull();
    rerender(<NovelDailyGoalCard state={goalState({ snapshotPublication: "unknown" })} onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("手机快照状态待核对。");
    rerender(<NovelDailyGoalCard state={goalState({ snapshotPublication: "unavailable" })} onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toBe("手机快照不可用，本地字数已保留。");
    rerender(<NovelDailyGoalCard state={goalState({ snapshotPublication: "published" })} onOpenSettings={vi.fn()} />);
    expect(screen.queryByRole("status")).toBeNull();
    rerender(<NovelDailyGoalCard state={goalState({ snapshotPublication: "pending" })} error="真实读取错误" onOpenSettings={vi.fn()} />);
    expect(screen.getByRole("alert").textContent).toBe("真实读取错误");
    expect(screen.getByRole("status").textContent).toBe("字数已在本地记录，待手机快照发布。");
  });

  it("renders split words, progress and remaining gap", () => {
    render(<NovelDailyGoalCard state={goalState()} onOpenSettings={vi.fn()} />);

    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("420 字");
    expect(screen.getByTestId("novel-daily-phone-words").textContent).toContain("230 字");
    expect(screen.getByText("650")).toBeTruthy();
    expect(screen.getByTestId("novel-daily-status").textContent).toBe("未达标");
    expect(screen.getByText(/还差/).textContent).toContain("还差 350 字");
    expect(screen.getByText(/完成/).textContent).toContain("65%");
  });

  it("renders achieved over-target state", () => {
    render(
      <NovelDailyGoalCard
        state={goalState({
          todayWords: { computer: 700, phone: 430, total: 1130 },
          achieved: true,
          remaining: 0,
        })}
        onOpenSettings={vi.fn()}
      />,
    );

    expect(screen.getByTestId("novel-daily-status").textContent).toBe("已达标");
    expect(screen.getByText(/超出/).textContent).toContain("超出 +130 字");
    expect(screen.getByText(/完成/).textContent).toContain("100%");
  });

  it("keeps words and split on rest day without target progress", () => {
    render(
      <NovelDailyGoalCard
        state={goalState({
          isRestDay: true,
          achieved: false,
          remaining: 1000,
        })}
        onOpenSettings={vi.fn()}
      />,
    );

    expect(screen.getByText("今日休息 · 不计目标")).toBeTruthy();
    expect(screen.getByTestId("novel-daily-goal-card").getAttribute("data-status")).toBe("rest");
    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("420 字");
    expect(screen.getByTestId("novel-daily-phone-words").textContent).toContain("230 字");
    expect(screen.queryByText(/\/ 1,000/)).toBeNull();
    expect(screen.getByText("休息日不计目标")).toBeTruthy();
  });

  it("renders lightweight empty state and opens settings", () => {
    const onOpenSettings = vi.fn();
    render(
      <NovelDailyGoalCard
        state={goalState({ target: null, todayWords: { computer: 12, phone: 0, total: 12 } })}
        onOpenSettings={onOpenSettings}
      />,
    );

    expect(screen.getByText("还没有设置每日目标")).toBeTruthy();
    expect(screen.getByText(/今天已写/).textContent).toContain("今天已写 12 字");
    fireEvent.click(screen.getByRole("button", { name: "设定目标" }));
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("hides the gear in compact empty state and keeps the single CTA entry", () => {
    const onOpenSettings = vi.fn();
    render(
      <NovelDailyGoalCard
        compact
        state={goalState({ target: null, todayWords: { computer: 12, phone: 0, total: 12 } })}
        onOpenSettings={onOpenSettings}
      />,
    );

    expect(screen.queryByTestId("novel-daily-goal-settings")).toBeNull();
    const cta = screen.getByRole("button", { name: "设定目标" });
    expect(cta).toBeTruthy();
    expect(cta.getAttribute("data-testid")).toBe("novel-daily-goal-set");
    fireEvent.click(cta);
    expect(onOpenSettings).toHaveBeenCalledOnce();
  });

  it("keeps the gear at the card head in compact when a goal is set", () => {
    render(<NovelDailyGoalCard compact state={goalState()} onOpenSettings={vi.fn()} />);

    const gear = screen.getByRole("button", { name: "设置今日写作目标" });
    expect(gear.getAttribute("data-testid")).toBe("novel-daily-goal-settings");
    expect(document.querySelector(".ndg-head")?.contains(gear)).toBe(true);
    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("420 字");
    expect(screen.getByTestId("novel-daily-phone-words").textContent).toContain("230 字");
  });

  it("does not show the phone-zero bracket in compact empty state without phone source", () => {
    render(
      <NovelDailyGoalCard
        compact
        state={goalState({ target: null, todayWords: { computer: 12, phone: 0, total: 12 } })}
        onOpenSettings={vi.fn()}
      />,
    );

    const words = screen.getByText(/今天已写/).textContent ?? "";
    expect(words).toContain("今天已写 12 字");
    expect(words).not.toContain("手机");
    expect(screen.queryByText(/手机 0/)).toBeNull();
  });

  it("shows the computer/phone bracket in compact empty state with real phone words", () => {
    render(
      <NovelDailyGoalCard
        compact
        state={goalState({ target: null, todayWords: { computer: 420, phone: 230, total: 650 } })}
        onOpenSettings={vi.fn()}
      />,
    );

    const words = screen.getByText(/今天已写/).textContent ?? "";
    expect(words).toContain("电脑 420");
    expect(words).toContain("手机 230");
  });
});
