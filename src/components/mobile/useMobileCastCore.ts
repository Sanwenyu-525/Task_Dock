//! 手机投屏 · 共享状态内核（完整页投屏面板与胶囊面板共用）。
//!
//! 数据来源全部是后端真实状态，没有本地伪造：
//! - `mobile_cast_status` 命令读监听/会话快照（挂载与停止后各读一次）；
//! - `mobile-cast-state` 事件切 live / ended；
//! - `mobile-cast-frame` 事件给最新一帧（仅在需要显示画面的调用方订阅）。
//!
//! 帧只在内存保留最后一份，停止或卸载组件即丢弃（docs/mobile/20 §9）。

import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type {
  MobileCastFrameEvent,
  MobileCastStateEvent,
  MobileCastStatus,
} from "../../lib/contracts/models";
import { mobileCastStatus, mobileCastStop } from "../../lib/bridge";
import { localizedErrorMessage } from "../../i18n/errors";
import { CAST_STALE_AFTER_SECONDS } from "./mobileSyncCore";

/** 帧超过这个时长没更新就提示「画面可能已冻结」，避免用户盯着旧画面以为还在投。 */
export const CAST_STALE_AFTER_MS = CAST_STALE_AFTER_SECONDS * 1_000;

export interface MobileCastCoreOptions {
  /** 是否订阅逐帧事件（不需要显示画面的调用方可以不订阅，避免无谓解码）。 */
  subscribeFrames?: boolean;
  /**
   * 帧节流（毫秒）：> 0 时逐帧事件只保留最新一帧，按该间隔合并成一次状态更新。
   * 胶囊面板（会话行缩略图 / 沉浸预览）用 500ms（≈2fps）：够看出画面在动，
   * 又不会让整块面板跟着手机推流的 24fps 重渲染。完整页投屏舞台不传（逐帧）。
   */
  frameThrottleMs?: number;
}

export interface MobileCastCore {
  status: MobileCastStatus | null;
  frame: MobileCastFrameEvent | null;
  endedError: string | null;
  loadError: string | null;
  stopping: boolean;
  /** 画面距最近一帧过去的秒数（无画面恒为 0）。 */
  staleSeconds: number;
  live: boolean;
  refresh: () => Promise<void>;
  stop: () => Promise<void>;
}

export function useMobileCastCore(options: MobileCastCoreOptions = {}): MobileCastCore {
  const subscribeFrames = options.subscribeFrames ?? true;
  const frameThrottleMs = Math.max(0, Math.round(options.frameThrottleMs ?? 0));
  const [status, setStatus] = useState<MobileCastStatus | null>(null);
  const [frame, setFrame] = useState<MobileCastFrameEvent | null>(null);
  const [endedError, setEndedError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staleSeconds, setStaleSeconds] = useState(0);
  const mountedRef = useRef(true);
  const pendingFrameRef = useRef<MobileCastFrameEvent | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await mobileCastStatus();
      if (!mountedRef.current) return;
      setStatus(next);
      setLoadError(null);
      if (!next.session) setFrame(null);
    } catch (error) {
      if (mountedRef.current) setLoadError(localizedErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    const unlisteners: Array<() => void> = [];
    if (subscribeFrames) {
      void listen<MobileCastFrameEvent>("mobile-cast-frame", (event) => {
        if (!mountedRef.current) return;
        // 节流模式：事件线程只记录最新一帧，交给下面的定时器合并落 state。
        if (frameThrottleMs > 0) {
          pendingFrameRef.current = event.payload;
          return;
        }
        setFrame(event.payload);
        setEndedError(null);
      }).then((un) => unlisteners.push(un));
    }
    void listen<MobileCastStateEvent>("mobile-cast-state", (event) => {
      if (!mountedRef.current) return;
      const { phase, session, error } = event.payload;
      setEndedError(phase === "ended" ? error : null);
      if (phase === "ended") {
        pendingFrameRef.current = null;
        setFrame(null);
      }
      setStatus((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          session: phase === "ended" ? null : session ?? prev.session,
          error: phase === "ended" ? error : prev.error,
        };
      });
    }).then((un) => unlisteners.push(un));
    return () => {
      mountedRef.current = false;
      pendingFrameRef.current = null;
      for (const un of unlisteners) un();
    };
  }, [frameThrottleMs, refresh, subscribeFrames]);

  // 节流合并（胶囊缩略图 ≈2fps）：只把最新一帧落进 state，每一拍最多一次重渲染。
  useEffect(() => {
    if (!subscribeFrames || frameThrottleMs <= 0) return;
    const timer = window.setInterval(() => {
      const next = pendingFrameRef.current;
      if (!mountedRef.current || !next) return;
      pendingFrameRef.current = null;
      setFrame(next);
      setEndedError(null);
    }, frameThrottleMs);
    return () => {
      window.clearInterval(timer);
      pendingFrameRef.current = null;
    };
  }, [frameThrottleMs, subscribeFrames]);

  // 新鲜度计时：只在有画面时跑，1s 一次即可满足「冻结提示」的精度要求。
  useEffect(() => {
    if (!frame) {
      setStaleSeconds(0);
      return;
    }
    const timer = window.setInterval(() => {
      setStaleSeconds(Math.max(0, Math.round((Date.now() - frame.ts) / 1000)));
    }, 1_000);
    setStaleSeconds(Math.max(0, Math.round((Date.now() - frame.ts) / 1000)));
    return () => window.clearInterval(timer);
  }, [frame]);

  const stop = useCallback(async () => {
    setStopping(true);
    try {
      await mobileCastStop();
      await refresh();
    } catch (error) {
      if (mountedRef.current) setLoadError(localizedErrorMessage(error));
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  }, [refresh]);

  const live = Boolean(status?.session) || Boolean(frame);

  return {
    status,
    frame,
    endedError,
    loadError,
    stopping,
    staleSeconds,
    live,
    refresh,
    stop,
  };
}