/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NovelDailyGoalDialog } from "./NovelDailyGoalDialog";

afterEach(() => cleanup());

describe("NovelDailyGoalDialog", () => {
  it("defaults to 1000 and Sunday, and saves camelCase rest values", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <NovelDailyGoalDialog
        open
        initialTarget={1000}
        initialRestDays={[]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    expect(screen.getByRole("dialog", { name: "设置今日写作目标" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1000" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("checkbox", { name: "日" }) as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1000, [0]));
  });

  it("defaults to 1000 instead of an empty custom field when no target is configured", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <NovelDailyGoalDialog
        open
        initialTarget={null}
        initialRestDays={[]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    expect(screen.getByRole("button", { name: "1000" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("spinbutton", { name: "自定义每日目标字数" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1000, [0]));
  });

  it("validates custom integer range and does not save invalid input", async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <NovelDailyGoalDialog
        open
        initialTarget={1200}
        initialRestDays={[1, 3]}
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "自定义" }));
    const input = screen.getByRole("spinbutton", { name: "自定义每日目标字数" });
    fireEvent.change(input, { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    await waitFor(() => {
      expect(screen.getByText(/请输入 300–10000/)).toBeTruthy();
    });
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(800, [1, 3]));
  });

  it("toggles weekdays using JS getDay values and cancels without saving", () => {
    const onSave = vi.fn();
    const onClose = vi.fn();
    render(
      <NovelDailyGoalDialog
        open
        initialTarget={500}
        initialRestDays={[0]}
        onClose={onClose}
        onSave={onSave}
      />,
    );

    const monday = screen.getByRole("checkbox", { name: "一" }) as HTMLInputElement;
    fireEvent.click(monday);
    expect(monday.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });
});
