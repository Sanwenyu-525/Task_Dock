// @vitest-environment jsdom
//! 工作台「透视」按钮：开关语义、档位菜单与写库入参（2026-12）。
//!
//! 只测组件契约：真实窗口透明度由真机验收覆盖（jsdom 不合成 alpha）。
//! 写入统一走 `useSettingsStore.update`，这里用替身断言入参，不碰后端。

import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import WorkbenchSeeThroughButton from "./WorkbenchSeeThroughButton";
import { useSettingsStore } from "../store/useSettingsStore";
import { useUiStore } from "../store/useUiStore";

const update = vi.fn();

function seed(patch: Record<string, unknown> = {}) {
  useSettingsStore.setState({
    settings: {
      workbench_see_through_enabled: false,
      workbench_see_through_level: "medium",
      ...patch,
    } as never,
    update: update as never,
  });
}

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue(undefined);
  useUiStore.setState({ toasts: [], toast: null } as never);
});

afterEach(cleanup);

describe("WorkbenchSeeThroughButton", () => {
  it("主段是开关、右段是档位菜单，都退出窗口拖拽热区", () => {
    seed();
    render(<WorkbenchSeeThroughButton />);

    const toggle = screen.getByRole("button", { name: "开启透视（窗口半透明）" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.getAttribute("data-tauri-drag-region")).toBe("false");
    expect(toggle.className).toContain("wb-see-through-btn");

    const caret = screen.getByRole("button", { name: "透视档位" });
    expect(caret.getAttribute("aria-haspopup")).toBe("menu");
    expect(caret.getAttribute("data-tauri-drag-region")).toBe("false");
  });

  it("点主段一次就写入开启（不需要先进菜单）", async () => {
    const user = userEvent.setup();
    seed();
    render(<WorkbenchSeeThroughButton />);

    await user.click(screen.getByRole("button", { name: "开启透视（窗口半透明）" }));

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ workbench_see_through_enabled: true }),
    );
  });

  it("已开启时显示激活态与「退出透视」，再点写回 false", async () => {
    const user = userEvent.setup();
    seed({ workbench_see_through_enabled: true, workbench_see_through_level: "deep" });
    render(<WorkbenchSeeThroughButton />);

    const toggle = screen.getByRole("button", { name: "退出透视（恢复不透明）" });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(toggle.className).toContain("is-on");

    await user.click(toggle);
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({ workbench_see_through_enabled: false }),
    );
  });

  it("档位菜单三档单选 + 恢复不透明，选档即开启并立即生效", async () => {
    const user = userEvent.setup();
    seed({ workbench_see_through_enabled: true, workbench_see_through_level: "medium" });
    render(<WorkbenchSeeThroughButton />);

    await user.click(screen.getByRole("button", { name: "透视档位" }));
    const menu = await screen.findByRole("menu", { name: "透视档位" });

    const levels = within(menu).getAllByRole("menuitemradio");
    expect(levels.map((item) => item.textContent)).toEqual([
      "轻度透视（80% 不透明）",
      "中度透视（55% 不透明）",
      "深度透视（30% 不透明）",
    ]);
    // 当前档位（medium）是选中项，菜单里就能看出正处在哪一档。
    expect(
      within(menu)
        .getByRole("menuitemradio", { name: "中度透视（55% 不透明）" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(
      within(menu)
        .getByRole("menuitemradio", { name: "深度透视（30% 不透明）" })
        .getAttribute("aria-checked"),
    ).toBe("false");

    await user.click(within(menu).getByRole("menuitemradio", { name: "深度透视（30% 不透明）" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        workbench_see_through_level: "deep",
        workbench_see_through_enabled: true,
      }),
    );
  });

  it("未开启时「恢复不透明」不可点，避免写入无意义的状态", async () => {
    const user = userEvent.setup();
    seed();
    render(<WorkbenchSeeThroughButton />);

    await user.click(screen.getByRole("button", { name: "透视档位" }));
    const menu = await screen.findByRole("menu", { name: "透视档位" });
    const off = within(menu).getByRole("menuitem", { name: "恢复不透明" });

    expect(off.getAttribute("aria-disabled")).toBe("true");
    await user.click(off);
    expect(update).not.toHaveBeenCalled();
  });
});