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
  it("renders split words, progress and remaining gap", () => {
    render(<NovelDailyGoalCard state={goalState()} onOpenSettings={vi.fn()} />);

    expect(screen.getByTestId("novel-daily-computer-words").textContent).toContain("420 字");
    expect(screen.getByTestId("novel-daily-phone-words").textContent).toContain("230 字");
    expect(screen.getByText("650")).toBeTruthy();
    expect(screen.getByText(/未达标/).textContent).toContain("未达标 · 还差 350 字");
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

    expect(screen.getByText(/已达标/).textContent).toContain("已达标 +130 字");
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
});
