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
  MobileControlInput,
  MobileControlSnapshot,
} from "../../lib/contracts/models";
import {
  mobileCastStatus,
  mobileCastStop,
  mobileControlSend,
  mobileControlStatus,
  mobileControlStop,
} from "../../lib/bridge";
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
  /**
   * 是否订阅受控会话状态（3B）：为 true 时读取 `mobile_control_status`、监听
   * `mobile-control-state` 并暴露 `control / sendControl / stopControl`。
   * 默认 false：只读投屏的胶囊面板与旧调用方不触发任何控制 IPC。
   */
  subscribeControl?: boolean;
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
  /** 受控会话快照（仅 `subscribeControl: true` 时更新；默认 null）。 */
  control: MobileControlSnapshot | null;
  /** 控制输入/断开失败时的本地化错误文本（成功发送后清空）。 */
  controlError: string | null;
  refresh: () => Promise<void>;
  stop: () => Promise<void>;
  /** 发送一条归一化输入；失败返回 false 并写入 `controlError`。 */
  sendControl: (input: MobileControlInput) => Promise<boolean>;
  /** 断开受控会话（待认证 / 已授权 / 受控中）并刷新投屏与控制状态。 */
  stopControl: () => Promise<void>;
}

export function useMobileCastCore(options: MobileCastCoreOptions = {}): MobileCastCore {
  const subscribeFrames = options.subscribeFrames ?? true;
  const subscribeControl = options.subscribeControl ?? false;
  const frameThrottleMs = Math.max(0, Math.round(options.frameThrottleMs ?? 0));
  const [status, setStatus] = useState<MobileCastStatus | null>(null);
  const [frame, setFrame] = useState<MobileCastFrameEvent | null>(null);
  const [endedError, setEndedError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [staleSeconds, setStaleSeconds] = useState(0);
  const [control, setControl] = useState<MobileControlSnapshot | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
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

  const refreshControl = useCallback(async () => {
    if (!subscribeControl) return;
    try {
      const next = await mobileControlStatus();
      if (!mountedRef.current) return;
      setControl(next);
    } catch (error) {
      if (mountedRef.current) setControlError(localizedErrorMessage(error));
    }
  }, [subscribeControl]);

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
        const payload = event.payload;
        setFrame(payload);
        setEndedError(null);
        // 会话统计：frames/fps 以后端帧事件为准，累计流量在上一份快照上逐帧累加（每帧事件只处理一次）。
        setStatus((prev) => {
          const current = prev?.session;
          if (!current || current.session !== payload.session) return prev;
          return {
            ...prev,
            session: {
              ...current,
              frames: payload.frames,
              fps: payload.fps,
              bytes: current.bytes + payload.bytes,
            },
          };
        });
      }).then((un) => unlisteners.push(un));
    }
    void listen<MobileCastStateEvent>("mobile-cast-state", (event) => {
      if (!mountedRef.current) return;
      const { phase, session, error } = event.payload;
      setEndedError(phase === "ended" ? error : null);
      if (phase === "ended") {
        pendingFrameRef.current = null;
        setFrame(null);
        if (subscribeControl) void refreshControl();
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
  }, [frameThrottleMs, refresh, refreshControl, subscribeControl, subscribeFrames]);

  // 受控会话状态（3B）：只在显式订阅时读取并监听，胶囊等只读调用方不触发 IPC。
  useEffect(() => {
    if (!subscribeControl) {
      setControl(null);
      setControlError(null);
      return;
    }
    void refreshControl();
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listen<MobileControlSnapshot>("mobile-control-state", (event) => {
      if (disposed || !mountedRef.current) return;
      setControl(event.payload);
      if (event.payload.phase === "ended") void refresh();
    }).then((un) => {
      if (disposed) un();
      else unlisten = un;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
    };
  }, [refresh, refreshControl, subscribeControl]);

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

  const sendControl = useCallback(
    async (input: MobileControlInput): Promise<boolean> => {
      if (!subscribeControl) return false;
      try {
        await mobileControlSend(input);
        if (mountedRef.current) {
          setControlError(null);
          setControl((prev) => (prev ? { ...prev, inputs_sent: prev.inputs_sent + 1 } : prev));
        }
        return true;
      } catch (error) {
        if (mountedRef.current) setControlError(localizedErrorMessage(error));
        void refreshControl();
        return false;
      }
    },
    [refreshControl, subscribeControl],
  );

  const stopControl = useCallback(async () => {
    setStopping(true);
    try {
      await mobileControlStop(control?.session_id ?? null);
      await refresh();
      await refreshControl();
    } catch (error) {
      if (mountedRef.current) setControlError(localizedErrorMessage(error));
    } finally {
      if (mountedRef.current) setStopping(false);
    }
  }, [control?.session_id, refresh, refreshControl]);

  const live = Boolean(status?.session) || Boolean(frame);

  return {
    status,
    frame,
    endedError,
    loadError,
    stopping,
    staleSeconds,
    live,
    control,
    controlError,
    refresh,
    stop,
    sendControl,
    stopControl,
  };
}