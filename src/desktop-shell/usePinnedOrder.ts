import { useEffect, useRef, useSyncExternalStore } from "react";
import type { DesktopShellApps } from "../lib/bridge";
import { getPinOrderAuthority, pinOrderStore, writableScope, type PinOrderSurface } from "./pinOrderState";

export function usePinnedOrder(
  surface: PinOrderSurface,
  data: DesktopShellApps | null,
  refresh: () => Promise<void>,
  readAvailable = true,
) {
  const store = pinOrderStore(surface);
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const displayed = getPinOrderAuthority(data, surface);
  const scope = writableScope(displayed?.snapshot, displayed?.order ?? []);
  const confirmedScope = writableScope(state.confirmed?.snapshot, state.confirmed?.order ?? []);
  const matches = Boolean(scope && scope === confirmedScope);
  const enabled = matches && readAvailable && !state.readFailed;
  const order = matches ? state.pending?.order ?? state.confirmed?.order ?? null : null;
  const lastRefresh = useRef(state.refreshVersion);
  useEffect(() => {
    if (lastRefresh.current === state.refreshVersion) return;
    lastRefresh.current = state.refreshVersion;
    void refresh();
  }, [state.refreshVersion, refresh]);
  return {
    order: order && displayed && !order.every((id, index) => id === displayed.order[index]) ? order : null,
    enabled,
    // 来源或集合变化时，取消尚未松手的指针会话。
    scope: enabled ? JSON.stringify([scope, order]) : null,
    pending: enabled && state.pending !== null,
    failed: state.failed,
    readFailed: state.readFailed,
    dismissError: store.dismissError,
    submit: (order: string[]) => {
      if (enabled) store.submit(order, state.confirmed?.snapshot ?? null);
    },
  };
}
