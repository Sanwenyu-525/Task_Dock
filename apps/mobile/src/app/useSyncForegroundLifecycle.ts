import { useEffect } from "react";
import { AppState } from "react-native";
import { safeLog } from "../lib/safeLog";
import { requestAutoSync, setAutoSyncForeground } from "../lib/sync/autoSync";
import { fileTransferTasks } from "../lib/sync/fileTransferTasks";

/**
 * Startup and resume share the same native visibility gate. Merely mounting
 * the React shell in a background/inactive/unknown app state must not grant
 * foreground auto-sync, including the scoped novel change waiter.
 */
export function useSyncForegroundLifecycle(bumpVersion: () => void, consumeLaunchAction: () => void): void {
  useEffect(() => {
    let mounted = true;
    let lastActive: boolean | null = null;
    const transition = (active: boolean, initial = false) => {
      if (!mounted || lastActive === active) return;
      lastActive = active;
      setAutoSyncForeground(active);
      fileTransferTasks.setForeground(active);
      if (!active) {
        if (!initial) void safeLog.flush();
        return;
      }
      if (!initial) {
        bumpVersion();
        consumeLaunchAction();
      }
      requestAutoSync(initial ? "startup" : "foreground");
    };
    consumeLaunchAction();
    const subscription = AppState.addEventListener("change", state => transition(state === "active"));
    // Register before sampling; a native change queued around entry cannot
    // leave a stale initial foreground assumption running indefinitely.
    transition(AppState.currentState === "active", true);
    return () => {
      mounted = false;
      subscription.remove();
      setAutoSyncForeground(false);
      fileTransferTasks.setForeground(false);
    };
  }, [bumpVersion, consumeLaunchAction]);
}
