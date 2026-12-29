/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { BatteryInfo, DesktopShellMetrics } from "../lib/bridge";

const fixture = vi.hoisted(() => ({
  value: null as DesktopShellMetrics | null,
}));
vi.mock("../hooks/useLocale", () => ({ useLocale: () => ({ t: (key: string) => key }) }));
vi.mock("./useShellMetrics", () => ({
  useShellMetrics: () => ({ metrics: fixture.value, refresh: async () => fixture.value }),
  useShellBackdrop: () => null,
}));
vi.mock("./useActivePanel", () => ({ useActivePanel: () => null }));
vi.mock("./useShellTheme", () => ({ useShellTheme: () => {} }));
vi.mock("./useGlassSpotlight", () => ({ useGlassSpotlight: () => {} }));
vi.mock("./IslandGlass", () => ({ IslandGlass: () => null }));
vi.mock("./trayTooltipTransport", () => ({
  useTrayTooltipSnapshot: () => ({ active: false, epoch: 0, seq: 0, spec: null }),
  usePublishTrayTooltip: () => {},
}));
import TrayIsland from "./TrayIsland";

function setBattery(battery: BatteryInfo | null) {
  fixture.value = {
    battery, memory: { total_bytes: 100, used_bytes: 50, percent: 50 }, disks: [], bluetooth: [],
    network: { connected: true, wifi_ssid: null }, volume: 50, brightness: null,
    user_name: "fixture", ime: "中", unread_notifications: 0,
    radios: { available: true, wifi: true, bluetooth: true, airplane: false,
      wifi_supported: true, bluetooth_supported: true, message: null },
  };
}
const ac = { percent: 60, charging: true, on_ac: true, minutes_remaining: null };

afterEach(() => { cleanup(); fixture.value = null; });

it("实际托盘充电时闪电显示，不改变图标布局尺寸；接通电源但没充电移除闪电", () => {
  setBattery(ac);
  const { rerender } = render(<TrayIsland />);
  let button = screen.getByRole("button", { name: "电池 60% · 充电中" });
  expect(button.querySelector("[data-charge-bolt]")).not.toBeNull();
  expect(button.getAttribute("data-tip")).toBe("电池充电中");
  const size = (el: HTMLElement) => ["width", "height", "viewBox"].map(key => el.querySelector("svg")?.getAttribute(key));
  const chargingSize = size(button);
  expect(chargingSize).toEqual(["20", "20", "0 0 26 24"]);
  setBattery({ ...ac, charging: false });
  rerender(<TrayIsland />);
  button = screen.getByRole("button", { name: "电池 60% · 接通电源" });
  expect(button.querySelector("[data-charge-bolt]")).toBeNull();
  expect(button.textContent).toBe("60%");
  expect(size(button)).toEqual(chargingSize);
});

it("电池供电、未知电量与无电池不制造充电闪电；0%真的充电仍显示", () => {
  setBattery({ ...ac, charging: false, on_ac: false, percent: null });
  const { rerender } = render(<TrayIsland />);
  expect(screen.getByRole("button", { name: "电池 --% · 电池供电" }).querySelector("[data-charge-bolt]")).toBeNull();
  setBattery(null);
  rerender(<TrayIsland />);
  expect(screen.queryByRole("button", { name: /^电池 / })).toBeNull();
  setBattery({ ...ac, percent: 0 });
  rerender(<TrayIsland />);
  expect(screen.getByRole("button", { name: "电池 0% · 充电中" }).querySelector("[data-charge-bolt]")).not.toBeNull();
});
