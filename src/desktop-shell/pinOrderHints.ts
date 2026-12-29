import type { DesktopShellApps } from "../lib/bridge";
import { getPinOrderAuthority, type PinOrderSurface } from "./pinOrderState";

function confirmedEmpty(data: DesktopShellApps, surface: PinOrderSurface, readAvailable: boolean) {
  const authority = getPinOrderAuthority(data, surface);
  return readAvailable && authority && authority.order.length === 0
    && Array.isArray(authority.snapshot.active_ids) && authority.snapshot.active_ids.length === 0
    && (authority.snapshot.source === "shell_complete" || authority.snapshot.source === "library_fallback");
}

/** 仅以权威来源标记解释，不能从应用名称或数量推断 Windows 读取成功。 */
export function pinOrderHint(data: DesktopShellApps | null, surface: PinOrderSurface, enabled: boolean, readAvailable: boolean) {
  if (!data) return null;
  if (confirmedEmpty(data, surface, readAvailable)) {
    return data.pin_source === "library_fallback" ? "desktopShell.pinOrderFallback" as const : null;
  }
  if (!enabled) {
    if (data.pin_source === "shell_partial" || data.pin_source === "directory_partial") {
      return "desktopShell.pinOrderPartial" as const;
    }
    if (data.pin_source === "library_fallback") return "desktopShell.pinOrderFallbackReadOnly" as const;
    return "desktopShell.pinOrderUnavailable" as const;
  }
  return data.pin_source === "library_fallback" ? "desktopShell.pinOrderFallback" as const : null;
}

export function pinOrderEmptyMessage(data: DesktopShellApps | null, surface: PinOrderSurface, readAvailable: boolean) {
  if (data && confirmedEmpty(data, surface, readAvailable)) {
    return data.pin_source === "library_fallback" ? "desktopShell.pinOrderEmptyFallback" as const : "desktopShell.pinOrderEmptyNative" as const;
  }
  return "desktopShell.pinOrderEmptyUnconfirmed" as const;
}
