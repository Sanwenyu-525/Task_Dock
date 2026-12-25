//! 工作台只发送布局意图；main 的唯一 WidgetDesktopBridge 执行窗口命令并回传实际状态。
import { isTauri } from "@tauri-apps/api/core";
import type { StoreApi } from "zustand";
import type { WidgetsState } from "../../store/useWidgetsStore";
import { logEvent } from "../../lib/diagnostics";
import { errorMessage } from "../../lib/errors";
import { normalizeLayout } from "../../lib/widgets/model";
import { persistLayout } from "../../lib/widgets/storage";
import {
  onWidgetManagementCommand,
  onWidgetManagementState,
  publishWidgetManagementState,
  sendWidgetManagementCommand,
  type WidgetChangedFields,
  type WidgetLayoutPatch,
  type WidgetManagementCommand,
} from "../../lib/widgets/desktopBridge";

function changedFields<T extends object>(previous: T, next: T): WidgetChangedFields<T> {
  const patch: WidgetChangedFields<T> = {};
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)] as (keyof T)[]);
  for (const key of keys) {
    if (!Object.is(previous[key], next[key])) patch[key] = next[key] ?? null;
  }
  return patch;
}

function applyFields<T extends object>(previous: T, patch: WidgetChangedFields<T>): T {
  const next = { ...previous };
  for (const key of Object.keys(patch) as (keyof T)[]) {
    if (patch[key] === null) delete next[key];
    else next[key] = patch[key] as T[keyof T];
  }
  return next;
}

export function connectWidgetManagement(
  role: "main" | "workspace",
  store: StoreApi<WidgetsState>,
): () => void {
  if (!isTauri()) return () => {};
  let active = true;
  let ready = false;
  let applying = false;
  let unlisten: (() => void) | undefined;
  let queue = Promise.resolve();
  let scheduled = false;
  const patches = new Map<string, WidgetLayoutPatch>();
  const resetIds = new Set<string>();
  const retryIds = new Set<string>();
  const client = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  let sequence = 0;
  let pendingRequest: string | undefined;
  let acknowledgedRequest: string | undefined;

  function report(error: unknown) {
    logEvent({ level: "WARN", module: "widget", action: "management-sync", event: "failed", message: errorMessage(error) });
  }
  function send(operation: () => Promise<void>) {
    queue = queue.then(async () => { if (active) await operation(); }).catch(report);
  }
  function publish() {
    const { hydrated, widgets, desktopRuntime, persistError } = store.getState();
    if (!ready || !hydrated) return;
    const snapshot = { widgets, desktopRuntime, persistError, requestId: acknowledgedRequest };
    send(() => publishWidgetManagementState(snapshot));
  }
  function flush() {
    scheduled = false;
    if (!active || !ready || (!patches.size && !resetIds.size && !retryIds.size)) return;
    const command: WidgetManagementCommand = {
      kind: "update",
      requestId: `${client}:${++sequence}`,
      patches: [...patches.values()],
      resetPositionIds: [...resetIds],
      retryIds: [...retryIds],
    };
    pendingRequest = command.requestId;
    patches.clear();
    resetIds.clear();
    retryIds.clear();
    send(() => sendWidgetManagementCommand(command));
  }
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // 同一动作的清位置与 resetSeq 是两次 Store 写入，合为一份跨窗意图。
    void Promise.resolve().then(flush);
  }

  const unsubscribe = store.subscribe((state, previous) => {
    if (applying) return;
    if (role === "main") {
      if (state.hydrated !== previous.hydrated || state.widgets !== previous.widgets || state.desktopRuntime !== previous.desktopRuntime || state.persistError !== previous.persistError) publish();
      return;
    }
    // 首次水合只是读取本窗口存储，不得反写覆盖 main 已恢复的布局。
    // 真正动作会先 ensureHydrated，再单独 commit，因此不会漏掉用户更改。
    if (previous.hydrated && state.widgets !== previous.widgets) {
      for (const item of state.widgets) {
        const before = previous.widgets.find((w) => w.widget_id === item.widget_id);
        if (!before) continue;
        const fields = changedFields(
          { enabled: before.enabled, size: before.size, sort_order: before.sort_order },
          { enabled: item.enabled, size: item.size, sort_order: item.sort_order },
        );
        const config = changedFields(before.config, item.config);
        const desktop = changedFields(before.desktop, item.desktop);
        if (!Object.keys(fields).length && !Object.keys(config).length && !Object.keys(desktop).length) continue;
        const queued = patches.get(item.widget_id);
        patches.set(item.widget_id, { widgetId: item.widget_id, fields: { ...queued?.fields, ...fields }, config: { ...queued?.config, ...config }, desktop: { ...queued?.desktop, ...desktop } });
      }
    }
    for (const [id, seq] of Object.entries(state.desktopResetSeq)) {
      if (seq !== previous.desktopResetSeq[id]) resetIds.add(id);
    }
    for (const [id, seq] of Object.entries(state.desktopRetrySeq)) {
      if (seq !== previous.desktopRetrySeq[id]) retryIds.add(id);
    }
    schedule();
  });

  const listening = role === "main"
    ? onWidgetManagementCommand((command) => {
        if (!active) return;
        if (command.kind === "update") {
          acknowledgedRequest = command.requestId;
          applying = true;
          try {
            if (command.patches.length) {
              store.getState().hydrate();
              const widgets = normalizeLayout(store.getState().widgets.map((item) => {
                const patch = command.patches.find((p) => p.widgetId === item.widget_id);
                return patch ? { ...applyFields(item, patch.fields), config: applyFields(item.config, patch.config), desktop: applyFields(item.desktop, patch.desktop) } : item;
              }));
              const saved = persistLayout(widgets);
              store.setState({ widgets, hydrated: true, persistError: saved ? null : "布局保存失败，本次更改仅在当前会话有效" });
            }
            for (const id of command.resetPositionIds) store.getState().resetDesktopPosition(id);
            for (const id of command.retryIds) store.getState().retryDesktop(id);
          } finally { applying = false; }
        }
        publish();
      })
    : onWidgetManagementState((snapshot) => {
        if (!active) return;
        ready = true;
        if (snapshot.requestId === pendingRequest) pendingRequest = undefined;
        applying = true;
        try {
          store.setState({
            // 首份状态或旧回执不能覆盖尚未交付/确认的工作台操作。
            ...(!patches.size && !pendingRequest ? { widgets: normalizeLayout(snapshot.widgets), hydrated: true, persistError: snapshot.persistError } : {}),
            desktopRuntime: snapshot.desktopRuntime,
          });
        } finally { applying = false; }
        schedule();
      });
  void listening.then((stop) => {
    if (!active) { stop(); return; }
    unlisten = stop;
    if (role === "main") { ready = true; publish(); }
    else send(() => sendWidgetManagementCommand({ kind: "request" }));
  }).catch(report);

  return () => { active = false; unsubscribe(); unlisten?.(); };
}
