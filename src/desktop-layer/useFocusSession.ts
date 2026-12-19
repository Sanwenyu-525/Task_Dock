//! 桌面层复用的专注会话状态：只读写既有 `focus_*` 命令与事件，不新建专注状态。
//!
//! - 桌面层窗口只需要知道「是否有会话在跑」，不开启秒级定时器（`tick=false`）；
//! - 桌面舱打开时开启 1 秒展示级倒计时（`tick=true`），舱关闭即停。

import { useEffect, useRef, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { listen } from "@tauri-apps/api/event";
import type { FocusSnapshot } from "../store/useFocusStore";
import {
  desktopLayerFocusFinish,
  desktopLayerFocusSnapshot,
  desktopLayerFocusStart,
} from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";
import { remainingMs } from "./layerModel";

export interface FocusSessionController {
  snapshot: FocusSnapshot | null;
  snapshotAt: number;
  now: number;
  remaining: number | null;
  busy: boolean;
  error: string | null;
  start: () => Promise<boolean>;
  finish: () => Promise<boolean>;
}

export function useFocusSession(options: {
  enabled: boolean;
  tick?: boolean;
  onFinished?: () => void;
}): FocusSessionController {
  const { enabled, tick = false } = options;
  const onFinishedRef = useRef(options.onFinished);
  onFinishedRef.current = options.onFinished;
  const [snapshot, setSnapshot] = useState<FocusSnapshot | null>(null);
  const [snapshotAt, setSnapshotAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const unlisteners: UnlistenFn[] = [];
    const apply = (next: FocusSnapshot) => {
      if (!alive) return;
      setSnapshot(next);
      setSnapshotAt(Date.now());
      setNow(Date.now());
      setError(null);
    };
    const load = async () => {
      try {
        const next = await desktopLayerFocusSnapshot();
        apply(next);
      } catch (cause) {
        if (alive) setError(errorMessage(cause));
      }
    };
    void load();
    const track = (promise: Promise<UnlistenFn>) => {
      void promise.then(
        (off) => {
          if (alive) unlisteners.push(off);
          else off();
        },
        () => {},
      );
    };
    track(listen("focus-changed", () => void load()));
    track(
      listen("focus-completed", () => {
        void load().then(() => {
          if (alive) onFinishedRef.current?.();
        });
      }),
    );
    return () => {
      alive = false;
      unlisteners.forEach((off) => off());
    };
  }, [enabled]);

  const activeId = snapshot?.active?.id ?? null;
  const activeState = snapshot?.active?.state ?? null;
  useEffect(() => {
    if (!enabled || !tick || !activeId) return;
    setNow(Date.now());
    if (activeState !== "focusing" && activeState !== "break") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled, tick, activeId, activeState]);

  const remaining = remainingMs(snapshot?.active ?? null, snapshotAt, now);

  async function start(): Promise<boolean> {
    if (busy || snapshot?.active) return Boolean(snapshot?.active);
    setBusy(true);
    setError(null);
    try {
      const next = await desktopLayerFocusStart();
      setSnapshot(next);
      setSnapshotAt(Date.now());
      setNow(Date.now());
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function finish(): Promise<boolean> {
    if (busy || !snapshot?.active) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await desktopLayerFocusFinish();
      setSnapshot(next);
      setSnapshotAt(Date.now());
      setNow(Date.now());
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { snapshot, snapshotAt, now, remaining, busy, error, start, finish };
}