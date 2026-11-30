//! 工作台独立 WebView 的窗口级实时订阅。
//!
//! 主窗口与工作台是两个 JS 运行时，Store 不共享。这里只负责：
//! 1. 接收现有 Agent/Reminder/Notification/行动失效事件；
//! 2. 调用**本窗口**的 Agent 刷新调度与行动 Store 失效入口；
//! 3. 原生窗口最小化/隐藏时暂停，恢复可见后补一次；卸载时释放全部监听。
//!
//! 不新建 Store、不做数据轮询，也不在这里发起业务查询。

import {
  normalizeAgentChangedPayload,
  onAgentChanged,
  onNotification,
  onReminderFired,
} from "../lib/bridge";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { onActionsDataInvalidated } from "../lib/actionDataEvents";
import { errorMessage } from "../lib/errors";
import { scheduleAgentRefresh, setAgentWindowHidden } from "../store/useAgentsStore";
import { useActionsStore } from "../store/useActionsStore";

type ActionsDirty = "counts" | "list";

export interface WorkbenchLiveSyncOptions {
  /** 监听注册失败：交给宿主写诊断日志，不阻塞其余订阅。 */
  onError?: (channel: string, message: string) => void;
}

export interface WorkbenchLiveSync {
  /** 所有监听注册已兑现或失败；宿主据此决定首次读取时机。 */
  ready: Promise<void>;
  dispose: () => void;
}

function pageHidden(): boolean {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

/** 安装工作台窗口级订阅；每个窗口只应安装一份。 */
export function installWorkbenchLiveSync(
  options: WorkbenchLiveSyncOptions = {},
): WorkbenchLiveSync {
  let disposed = false;
  let actionsDirty: ActionsDirty | null = null;
  let nativeHidden = false;
  let nativeProbe: Promise<void> | null = null;
  let hiddenProbeTimer: ReturnType<typeof setInterval> | null = null;
  const stops = new Set<() => void>();
  const pending: Promise<void>[] = [];

  const report = (channel: string, cause: unknown) => {
    if (disposed) return;
    options.onError?.(channel, errorMessage(cause));
  };

  const stopHiddenProbe = () => {
    if (hiddenProbeTimer !== null) {
      clearInterval(hiddenProbeTimer);
      hiddenProbeTimer = null;
    }
  };

  const isPageHidden = () => nativeHidden || pageHidden();

  const applyNativeHidden = (hidden: boolean) => {
    if (disposed || nativeHidden === hidden) return;
    nativeHidden = hidden;
    setAgentWindowHidden(hidden);
    if (hidden) {
      if (hiddenProbeTimer === null) {
        // 只探测原生窗口是否恢复；探测本身不触发任何业务查询。
        hiddenProbeTimer = setInterval(() => {
          void refreshNativeVisibility();
        }, 1000);
      }
      return;
    }
    stopHiddenProbe();
    if (!isPageHidden() && actionsDirty) {
      const dirty = actionsDirty;
      actionsDirty = null;
      useActionsStore.getState().markExternalChange(dirty);
    }
  };

  function refreshNativeVisibility(): Promise<void> {
    if (disposed) return Promise.resolve();
    if (nativeProbe) return nativeProbe;
    nativeProbe = (async () => {
      try {
        const win = getCurrentWindow();
        const [minimized, visible] = await Promise.all([win.isMinimized(), win.isVisible()]);
        applyNativeHidden(minimized || !visible);
      } catch {
        // 窗口 API 不可用（纯浏览器/单测）时退回 Page Visibility 语义。
        applyNativeHidden(false);
      } finally {
        nativeProbe = null;
      }
    })();
    return nativeProbe;
  }

  const track = (channel: string, subscribe: () => Promise<() => void>) => {
    const task = Promise.resolve()
      .then(subscribe)
      .then((stop) => {
        if (disposed) stop();
        else stops.add(stop);
      })
      .catch((cause) => report(channel, cause));
    pending.push(task);
  };

  const markActions = (refresh: ActionsDirty) => {
    if (disposed) return;
    // 隐藏期间不查询；保留更强的失效级别，恢复后只补一次。
    if (isPageHidden()) {
      if (actionsDirty !== "list") actionsDirty = refresh;
      return;
    }
    useActionsStore.getState().markExternalChange(refresh);
  };

  const handle = async (action: () => void) => {
    await refreshNativeVisibility();
    if (disposed) return;
    action();
  };

  track("agent-changed", () =>
    onAgentChanged((rawPayload) => {
      const payload = normalizeAgentChangedPayload(rawPayload);
      if (!payload || payload.changed === false) return;
      const states = payload.states ?? {};
      const critical = ["waiting", "failed", "completed", "disconnected"].some(
        (key) => (states[key] ?? 0) > 0,
      );
      void handle(() => {
        scheduleAgentRefresh(critical ? "critical" : "normal");
        // Agent 事件也可能产生新的待处理事项：只刷新本窗口的计数/上下文。
        markActions("counts");
      });
    }),
  );

  track("reminder-fired", () =>
    onReminderFired(() => {
      void handle(() => markActions("counts"));
    }),
  );

  track("notification", () =>
    onNotification(() => {
      void handle(() => markActions("counts"));
    }),
  );

  track("actions-data-invalidated", () =>
    onActionsDataInvalidated(() => {
      // 其他窗口已实际改写数据库：本窗口必须重查完整列表，不能只更新计数。
      void handle(() => markActions("list"));
    }),
  );

  const onVisibilityChange = () => {
    if (disposed) return;
    void refreshNativeVisibility().then(() => {
      if (disposed || isPageHidden()) return;
      const dirty = actionsDirty;
      actionsDirty = null;
      if (dirty) useActionsStore.getState().markExternalChange(dirty);
    });
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }

  return {
    ready: Promise.allSettled(pending).then(() => undefined),
    dispose: () => {
      if (disposed) return;
      disposed = true;
      actionsDirty = null;
      stopHiddenProbe();
      nativeHidden = false;
      setAgentWindowHidden(false);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      for (const stop of stops) stop();
      stops.clear();
    },
  };
}
