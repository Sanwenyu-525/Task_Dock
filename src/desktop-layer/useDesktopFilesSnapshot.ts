//! 桌面层 / 舱 / 左侧计数共享读取纪律：布局事件仅失效，不写回；请求 epoch 与回执基线防止串页。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopLayerDesktopFiles, onDesktopLayerLayoutChanged, type DesktopFiles,
} from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";
import { useLocale } from "../hooks/useLocale";
import { failedDesktopListing, unavailableLayoutSnapshot } from "./desktopLayoutContract";
import { partitionCatalog } from "./partitionCatalog";

export const LAYOUT_RELOAD_DEBOUNCE_MS = 50;
export type ApplyDesktopFiles = (files: DesktopFiles, origin?: DesktopFiles) => void;

export function useDesktopFilesSnapshot(active: boolean, signal?: number | string) {
  const { t } = useLocale();
  const [files, setFiles] = useState<DesktopFiles | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [readyNonce, setReadyNonce] = useState(0);
  const [readSignal, setReadSignal] = useState<number | string>();
  const listenerReady = useRef(false);
  const epoch = useRef(0);
  const current = useRef<DesktopFiles | null>(null);
  const activeRef = useRef(active);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  activeRef.current = active;

  const clearTimer = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const reload = useCallback(() => {
    if (!mounted.current || !activeRef.current) return;
    clearTimer();
    ++epoch.current;
    setNonce((value) => value + 1);
  }, [clearTimer]);

  // 自己的成功回执和其他窗口的失效通知可紧邻到达，合并为一次权威回读。
  const scheduleReload = useCallback(() => {
    if (!mounted.current || !activeRef.current) return;
    ++epoch.current; // 立即失效，防止旧读撑到 debounce 之前。
    clearTimer();
    timer.current = setTimeout(() => {
      timer.current = null;
      if (mounted.current && activeRef.current) setNonce((value) => value + 1);
    }, LAYOUT_RELOAD_DEBOUNCE_MS);
  }, [clearTimer]);

  const publish = useCallback((next: DesktopFiles) => {
    current.current = next;
    setFiles(next);
    setError(null);
    setLoading(false);
  }, []);

  const quarantine = useCallback((message: string, failure?: DesktopFiles) => {
    const blocked = unavailableLayoutSnapshot(current.current, failure);
    current.current = blocked;
    setFiles(blocked);
    setError(message);
    setLoading(false);
  }, []);

  const publishFailedListing = useCallback((failure: DesktopFiles) => {
    quarantine(t("desktopLayer.layout.readUnavailable"), failure);
  }, [quarantine, t]);

  const publishReadRejection = useCallback((cause: unknown) => {
    const detail = errorMessage(cause);
    // 失败不是成功空目录，也不是仍然可用的旧版本。保留缓存用于展示，
    // 但票据与实际文件路径必须失效，直到下一次有效的权威读取。
    quarantine(current.current ? t("desktopLayer.layout.readUnavailable") + " · " + detail : detail);
  }, [quarantine, t]);

  const applyFiles: ApplyDesktopFiles =  useCallback((next, origin) => {
    if (!mounted.current || !activeRef.current) return;
    ++epoch.current;
    const previous = current.current;
    const modern = next.layout_revisions !== undefined || previous?.layout_revisions !== undefined ||
      origin?.layout_revisions !== undefined;
    // 全量回执只在它的发起基线仍是当前快照时即时采用。不同 key 的 CAS 可并发成功，
    // token 是不透明标记，不能根据到达顺序对较早全量回执排序或合并。
    const matched = previous === origin || (!modern && origin === undefined);
    const receiptReadable = !modern || (next.layout_revisions !== undefined &&
      // 后端已提交但目录读取失败时仍返回版本票据；不能用空/错误目录响应覆盖已有文件。
      next.listing_read_errors === 0);
    if (matched && (failedDesktopListing(next) || partitionCatalog(next).mode === "invalid")) publishFailedListing(next);
    else if (matched && receiptReadable) publish(next);
    if (modern || !matched) scheduleReload();
  }, [publish, publishFailedListing, scheduleReload]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++epoch.current; clearTimer(); };
  }, [clearTimer]);

  useEffect(() => {
    listenerReady.current = false;
    if (!active) return;
    let alive = true;
    let off: (() => void) | undefined;
    const begin = () => {
      if (!alive || listenerReady.current) return;
      listenerReady.current = true;
      setReadyNonce((value) => value + 1);
    };
    // 订阅安装后首次读可覆盖此前错过的事件；监听挂起也不阻塞正常读取。
    const fallback = setTimeout(begin, 250);
    void Promise.resolve().then(() => onDesktopLayerLayoutChanged(() => {
      if (alive) scheduleReload();
    })).then((unlisten) => {
      if (!alive) { unlisten(); return; }
      off = unlisten;
      clearTimeout(fallback);
      if (listenerReady.current) scheduleReload(); // 已先走 fallback，补读订阅间隙。
      else { clearTimer(); begin(); }
    }).catch(() => { clearTimeout(fallback); begin(); });
    return () => {
      alive = false;
      listenerReady.current = false;
      clearTimeout(fallback);
      clearTimer();
      off?.();
    };
  }, [active, scheduleReload, clearTimer]);

  useEffect(() => {
    if (!active) {
      setLoading(false);
      return;
    }
    if (!listenerReady.current) return;
    let alive = true;
    const id = ++epoch.current;
    setLoading(true); // 保留明确失败提示与无效票据，直到一次有效读取。
    void desktopLayerDesktopFiles().then(
      (next) => {
        if (!alive || !activeRef.current || id !== epoch.current) return;
        if (failedDesktopListing(next) || partitionCatalog(next).mode === "invalid") publishFailedListing(next);
        else { publish(next); setReadSignal(signal); }
      },
      (cause) => {
        if (!alive || !activeRef.current || id !== epoch.current) return;
        publishReadRejection(cause);
      },
    );
    return () => { alive = false; ++epoch.current; };
  }, [active, nonce, signal, readyNonce, publish, publishFailedListing, publishReadRejection]);

  return { files, loading, error, reload, applyFiles, refreshKey: nonce, readSignal };
}
