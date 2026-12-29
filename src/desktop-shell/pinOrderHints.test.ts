import { describe, expect, it } from "vitest";
import type { DesktopShellApps, DesktopShellOrderSnapshot } from "../lib/bridge";
import { pinOrderEmptyMessage, pinOrderHint } from "./pinOrderHints";

function empty(source: DesktopShellOrderSnapshot["source"]): DesktopShellApps {
  const snapshot = { source, active_ids: [], revision: source === "shell_complete" || source === "library_fallback" ? "confirmed" : "", can_reorder: false };
  return { dock: [], pinned: [], recent: [], all: [], total_apps: 0, pin_source: source,
    dock_order_snapshot: snapshot, start_order_snapshot: snapshot };
}

describe("固定项来源展示", () => {
  it("可信 Windows 空不是读取失败；库收藏空也独立展示", () => {
    expect(pinOrderHint(empty("shell_complete"), "dock", false, true)).toBeNull();
    expect(pinOrderEmptyMessage(empty("shell_complete"), "start", true)).toBe("desktopShell.pinOrderEmptyNative");
    expect(pinOrderHint(empty("library_fallback"), "dock", false, true)).toBe("desktopShell.pinOrderFallback");
    expect(pinOrderEmptyMessage(empty("library_fallback"), "start", true)).toBe("desktopShell.pinOrderEmptyFallback");
  });

  it.each(["shell_partial", "directory_partial", "unknown"] as const)("%s空清单不能冒充Windows确实无固定项", source => {
    const data = empty(source);
    expect(pinOrderEmptyMessage(data, "start", true)).toBe("desktopShell.pinOrderEmptyUnconfirmed");
    expect(pinOrderHint(data, "dock", false, true)).toBe(source === "unknown" ? "desktopShell.pinOrderUnavailable" : "desktopShell.pinOrderPartial");
  });

  it("读取失败、来源不匹配或旧版缺票据不能确认真实空", () => {
    expect(pinOrderEmptyMessage(empty("shell_complete"), "start", false)).toBe("desktopShell.pinOrderEmptyUnconfirmed");
    expect(pinOrderHint(empty("shell_complete"), "dock", false, false)).toBe("desktopShell.pinOrderUnavailable");
    const mismatched = { ...empty("shell_complete"), pin_source: "library_fallback" as const };
    expect(pinOrderEmptyMessage(mismatched, "start", true)).toBe("desktopShell.pinOrderEmptyUnconfirmed");
    expect(pinOrderEmptyMessage({ ...empty("shell_complete"), start_order_snapshot: undefined }, "start", true)).toBe("desktopShell.pinOrderEmptyUnconfirmed");
  });
});
