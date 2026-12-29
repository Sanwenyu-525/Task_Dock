/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NovelDailyGoalDialog } from "./NovelDailyGoalDialog";

afterEach(() => cleanup());

function renderDialog(props: Partial<Parameters<typeof NovelDailyGoalDialog>[0]> = {}) {
  const onSave = vi.fn().mockResolvedValue(undefined);
  const onClose = vi.fn();
  const utils = render(
    <NovelDailyGoalDialog
      open
      initialTarget={1000}
      initialRestDays={[]}
      onClose={onClose}
      onSave={onSave}
      {...props}
    />,
  );
  return { ...utils, onSave, onClose };
}

describe("NovelDailyGoalDialog", () => {
  it("preserves the configured 1000 target and Sunday rest day on save", async () => {
    const { onSave } = renderDialog({ initialTarget: 1000, initialRestDays: [0] });

    expect(screen.getByRole("dialog", { name: "设置今日写作目标" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "1000" }).getAttribute("aria-pressed")).toBe("true");
    expect((screen.getByRole("checkbox", { name: "日" }) as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1000, [0]));
  });

  it("既有目标的休息日为空是每天写，不会在重新打开、只改目标后变回周日", async () => {
    const { onSave } = renderDialog({ initialTarget: 1000, initialRestDays: [] });
    expect(screen.getAllByRole("checkbox").map(input => (input as HTMLInputElement).checked)).toEqual(Array(7).fill(false));
    fireEvent.click(screen.getByRole("button", { name: "2000" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(2000, []));
  });

  it("已有配置即使暂未设目标，空休息日也不被覆盖", async () => {
    const { onSave } = renderDialog({ initialTarget: null, initialRestDays: [] });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1000, []));
  });

  it("defaults to 1000 instead of an empty custom field when no target is configured", async () => {
    const { onSave } = renderDialog({ initialTarget: null, initialRestDays: [0] });

    expect(screen.getByRole("button", { name: "1000" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("spinbutton", { name: "自定义每日目标字数" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(1000, [0]));
  });

  it("validates custom integer range and does not save invalid input", async () => {
    const { onSave } = renderDialog({ initialTarget: 1200, initialRestDays: [1, 3] });

    fireEvent.click(screen.getByRole("button", { name: "自定义" }));
    const input = screen.getByRole("spinbutton", { name: "自定义每日目标字数" });
    fireEvent.change(input, { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    const alert = screen.getByRole("alert");
    await waitFor(() => {
      expect(alert.textContent).toContain("请输入 300–10000 之间的整数。");
    });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "800" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(800, [1, 3]));
  });

  it("toggles weekdays using JS getDay values and cancels without saving", () => {
    const { onClose, onSave } = renderDialog({ initialTarget: 500, initialRestDays: [0] });

    const monday = screen.getByRole("checkbox", { name: "一" }) as HTMLInputElement;
    fireEvent.click(monday);
    expect(monday.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("renders save before cancel in DOM order (save is the primary action at the right edge)", () => {
    renderDialog();

    const save = screen.getByRole("button", { name: "保存并同步" });
    const cancel = screen.getByRole("button", { name: "取消" });

    expect(
      save.compareDocumentPosition(cancel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("marks the active preset with data-autofocus and focuses it on open", async () => {
    renderDialog({ initialTarget: 1000 });

    const preset1000 = screen.getByRole("button", { name: "1000" });
    expect(preset1000.getAttribute("data-autofocus")).toBe("true");

    await waitFor(() => expect(document.activeElement).toBe(preset1000));
  });

  it("echoes an existing custom target, opens custom mode and focuses the input", async () => {
    renderDialog({ initialTarget: 1200 });

    const input = screen.getByRole(
      "spinbutton",
      { name: "自定义每日目标字数" },
    ) as HTMLInputElement;
    expect(input.value).toBe("1200");
    expect(screen.getByRole("button", { name: "自定义" }).getAttribute("aria-pressed")).toBe("true");

    await waitFor(() => expect(document.activeElement).toBe(input));
    // jsdom 对 type=number 的 selectionStart/End 可能返回 null；支持时应已全选。
    if (input.selectionStart !== null && input.selectionEnd !== null) {
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(4);
    }
  });

  it("shows the empty-value error, marks the input invalid and refocuses it", async () => {
    const { onSave } = renderDialog({ initialTarget: 1000 });

    fireEvent.click(screen.getByRole("button", { name: "自定义" }));
    const input = screen.getByRole("spinbutton", { name: "自定义每日目标字数" });

    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    const alert = screen.getByRole("alert");
    await waitFor(() => {
      expect(alert.textContent).toBe("请输入每日目标字数。");
    });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(onSave).not.toHaveBeenCalled();
  });

  it("keeps the error slot mounted (empty) when there is no error", () => {
    renderDialog({ initialTarget: 1000 });

    const error = screen.getByRole("alert");
    expect(error).toBeTruthy();
    expect(error.textContent).toBe("");
    expect(error.className).toContain("ndg-field-error");
    expect(error.id).toMatch(/-goal-error$/);
  });

  it("disables save, cancel, presets, input and weekdays while saving and shows spinner text", () => {
    renderDialog({ initialTarget: 1200, saving: true });

    const save = screen.getByRole("button", { name: "保存中…" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.querySelector(".ui-spinner")).not.toBeNull();
    expect((screen.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);

    for (const name of ["500", "1000", "2000", "自定义"]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }

    expect(
      (screen.getByRole("spinbutton", {
        name: "自定义每日目标字数",
      }) as HTMLInputElement).disabled,
    ).toBe(true);

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes).toHaveLength(7);
    for (const checkbox of checkboxes) {
      expect(checkbox.disabled).toBe(true);
    }
  });

  it("shows a backend error in the same alert without marking the field invalid", () => {
    renderDialog({ initialTarget: 1200, error: "保存失败，请稍后重试" });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("保存失败，请稍后重试");

    const input = screen.getByRole("spinbutton", { name: "自定义每日目标字数" });
    expect(input.getAttribute("aria-invalid")).toBe("false");
  });

  it("clears validation error when switching to a preset", async () => {
    renderDialog({ initialTarget: 1000 });

    fireEvent.click(screen.getByRole("button", { name: "自定义" }));
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    const alert = screen.getByRole("alert");
    await waitFor(() => {
      expect(alert.textContent).toBe("请输入每日目标字数。");
    });

    fireEvent.click(screen.getByRole("button", { name: "500" }));

    expect(screen.queryByRole("spinbutton", { name: "自定义每日目标字数" })).toBeNull();
    expect(alert.textContent).toBe("");
    expect(screen.getByRole("button", { name: "500" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("does not clear the goal validation error when a rest day is toggled", async () => {
    renderDialog({ initialTarget: 1200, initialRestDays: [0] });

    const input = screen.getByRole("spinbutton", { name: "自定义每日目标字数" });
    fireEvent.change(input, { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "保存并同步" }));

    const alert = screen.getByRole("alert");
    await waitFor(() => {
      expect(alert.textContent).toContain("请输入 300–10000 之间的整数。");
    });

    const monday = screen.getByRole("checkbox", { name: "一" }) as HTMLInputElement;
    fireEvent.click(monday);

    expect(monday.checked).toBe(true);
    expect(alert.textContent).toContain("请输入 300–10000 之间的整数。");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });
});
