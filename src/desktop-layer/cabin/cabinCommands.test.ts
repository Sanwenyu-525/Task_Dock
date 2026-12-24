//! 快捷指令组装单测：指令注册、便签条件注册、专注态文案切换与别名。

import { describe, expect, it, vi } from "vitest";
import type { useLocale } from "../../hooks/useLocale";
import { buildCommands } from "./cabinCommands";

type T = ReturnType<typeof useLocale>["t"];
const t = ((key: string) => key) as T;

describe("buildCommands", () => {
  it("未提供 openNote 时不注册便签指令，其余指令齐全", () => {
    const commands = buildCommands({ t, focusActive: false, scene: "daily" });
    const ids = commands.map((command) => command.id);
    expect(ids).toEqual([
      "focus-toggle",
      "scene-coding",
      "scene-writing",
      "scene-daily",
      "tidy",
      "open-tray",
      "open-workbench-shelf",
      "open-workbench-tasks",
    ]);
    expect(ids).not.toContain("open-note");
  });

  it("提供 openNote 时追加桌面便签指令", () => {
    const openNote = vi.fn();
    const commands = buildCommands({ t, focusActive: false, scene: "daily", openNote });
    const ids = commands.map((command) => command.id);
    expect(ids).toContain("open-note");
  });

  it("专注态切换开始/结束文案", () => {
    const idle = buildCommands({ t, focusActive: false, scene: "daily" });
    const active = buildCommands({ t, focusActive: true, scene: "focus" });
    const idleFocus = idle.find((command) => command.id === "focus-toggle");
    const activeFocus = active.find((command) => command.id === "focus-toggle");
    expect(idleFocus?.label).toBe("desktopLayer.search.cmdFocusStart");
    expect(activeFocus?.label).toBe("desktopLayer.search.cmdFocusEnd");
  });

  it("每条指令都带可匹配的别名（中文/英文）", () => {
    const commands = buildCommands({ t, focusActive: false, scene: "daily", openNote: vi.fn() });
    for (const command of commands) {
      expect(command.aliases.length).toBeGreaterThan(0);
      expect(command.aliases.some((alias) => /[a-z]/.test(alias))).toBe(true);
    }
    const tidy = commands.find((command) => command.id === "tidy");
    expect(tidy?.aliases).toEqual(expect.arrayContaining(["整理", "tidy"]));
  });
});
