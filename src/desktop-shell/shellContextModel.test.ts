/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it } from "vitest";
import type { DesktopShellMetrics } from "../lib/bridge";
import { buildShellContextSpec } from "./shellContextModel";
import {
  clearQuickPanelIntent,
  consumeQuickPanelIntent,
  QUICK_PANEL_INTENT_KEY,
  setQuickPanelIntent,
} from "./quickPanelIntent";

const metrics: DesktopShellMetrics = {
  battery: { percent: 86, charging: false, on_ac: false, minutes_remaining: 260 },
  memory: { total_bytes: 32, used_bytes: 22, percent: 69 },
  disks: [],
  bluetooth: [{ id: "bt-1", name: "Keychron K3", battery: 92 }],
  network: { connected: true, wifi_ssid: "Task Dock 5G" },
  volume: 62,
  brightness: 72,
  user_name: "沈文源",
  ime: "中",
  unread_notifications: 0,
} as unknown as DesktopShellMetrics;

afterEach(() => {
  localStorage.clear();
  clearQuickPanelIntent();
});

describe("shellContextModel", () => {
  it("按区域生成动态标题与真实动作", () => {
    expect(buildShellContextSpec("wifi", metrics).title).toBe("Wi‑Fi · Task Dock 5G");
    expect(buildShellContextSpec("volume", metrics).title).toBe("音量 · 62%");
    expect(buildShellContextSpec("battery", metrics).title).toBe("电池 · 86%");
    expect(buildShellContextSpec("bt", metrics).title).toBe("蓝牙 · 1 台设备");
    expect(buildShellContextSpec("sysmon", metrics).title).toBe("系统资源 · 内存 69%");

    const taskbar = buildShellContextSpec("taskbar", metrics);
    const taskbarActions = taskbar.items.flatMap((item) => (item.action ? [item.action] : []));
    expect(taskbarActions).toContainEqual({ type: "system", action: "task_view" });
    expect(taskbarActions).toContainEqual({ type: "system", action: "open_taskbar_settings" });
    expect(taskbarActions).toContainEqual({ type: "system", action: "open_task_manager" });

    const wifiActions = buildShellContextSpec("wifi", metrics).items.flatMap((item) => (item.action ? [item.action] : []));
    expect(wifiActions).toContainEqual({ type: "quick", intent: { sub: "wifi" } });
    expect(wifiActions).toContainEqual({ type: "system", action: "open_wifi_settings" });

    const clockActions = buildShellContextSpec("clock", metrics).items.flatMap((item) => (item.action ? [item.action] : []));
    expect(clockActions).toContainEqual({ type: "system", action: "open_datetime_settings" });
    expect(clockActions).toContainEqual({ type: "system", action: "open_notification_settings" });
  });

  it("任务栏右键菜单含自动隐藏项，勾选态与动作反映当前开关", () => {
    const off = buildShellContextSpec("taskbar", metrics, false);
    const offItem = off.items.find((item) => item.id === "taskbar-autohide");
    expect(offItem?.label).toBe("自动隐藏");
    expect(offItem?.hint).toBeUndefined();
    expect(offItem?.action).toEqual({ type: "autohide", enabled: false });

    const on = buildShellContextSpec("taskbar", metrics, true);
    const onItem = on.items.find((item) => item.id === "taskbar-autohide");
    expect(onItem?.label).toBe("自动隐藏（已开启）");
    expect(onItem?.hint).toBe("✓");
    expect(onItem?.action).toEqual({ type: "autohide", enabled: true });
  });

  it("快速设置意图校验并消费后清理，忽略损坏数据", () => {
    setQuickPanelIntent({ sub: "bt", mixer: true });
    expect(JSON.parse(localStorage.getItem(QUICK_PANEL_INTENT_KEY) ?? "null")).toEqual({ sub: "bt", mixer: true });
    expect(consumeQuickPanelIntent()).toEqual({ sub: "bt", mixer: true });
    expect(localStorage.getItem(QUICK_PANEL_INTENT_KEY)).toBeNull();

    localStorage.setItem(QUICK_PANEL_INTENT_KEY, "{broken");
    expect(consumeQuickPanelIntent()).toBeNull();
    expect(localStorage.getItem(QUICK_PANEL_INTENT_KEY)).toBeNull();

    localStorage.setItem(QUICK_PANEL_INTENT_KEY, JSON.stringify({ sub: "unknown" }));
    expect(consumeQuickPanelIntent()).toBeNull();
  });
});