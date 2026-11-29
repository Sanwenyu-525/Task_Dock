//! 音视频预览的媒体 URL 获取与释放（唯一实现，video/audio 共用）。
//!
//! - 拿到 URL 立即登记；卸载/切换/关闭时释放且只释放一次；
//! - 请求在关闭后才返回时，先登记再立即释放，不把 token 挂到 30 分钟 TTL；
//! - 任何一次重载都会先释放上一轮的 token。

import { useCallback, useEffect, useRef, useState } from "react";
import { fsPreviewMediaUrl } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import {
  createPreviewTokenTracker,
  releaseMediaToken,
  type PreviewTokenTracker,
} from "./mediaToken";

export interface MediaPreviewUrlState {
  url: string | null;
  loading: boolean;
  error: string | null;
  /** 媒体元数据就绪（canplay/loadedmetadata）后调用，结束加载态。 */
  markReady: () => void;
  /**
   * 媒体解码/播放失败：清掉当前 URL、释放**当前活跃** token 并确定错误态。
   * 失败后组件切到 `PreviewError`，不能再让 token 挂着等 30 分钟 TTL 回收。
   */
  markError: (message: string) => void;
  retry: () => void;
  reloadKey: number;
}

export function useMediaPreviewUrl(path: string, revisionKey?: string): MediaPreviewUrlState {
  const trackerRef = useRef<PreviewTokenTracker | null>(null);
  if (!trackerRef.current) trackerRef.current = createPreviewTokenTracker();
  /**
   * 当前已取得、尚未释放的唯一 token。
   * `markError` 必须释放它，effect 清理才能据此判断「是否已经释放过」。
   */
  const activeUrlRef = useRef<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const tracker = trackerRef.current!;
    let acquired: string | null = null;
    setUrl(null);
    setError(null);
    setLoading(true);
    fsPreviewMediaUrl(path)
      .then((next) => {
        acquired = next;
        tracker.register(next);
        if (cancelled) {
          // 关闭/切换后返回：立即释放，避免占用 token 槽位直到 TTL。
          releaseMediaToken(tracker, next);
          return;
        }
        activeUrlRef.current = next;
        setUrl(next);
      })
      .catch((e) => {
        if (!cancelled) {
          setError(errorMessage(e));
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
      if (activeUrlRef.current === acquired) activeUrlRef.current = null;
      releaseMediaToken(tracker, acquired);
    };
    // `revisionKey` 变化（同路径被外部改写）时先释放上一轮 token，再取新 URL。
  }, [path, revisionKey, reloadKey]);

  const markReady = useCallback(() => setLoading(false), []);
  /**
   * 失败 = 这一轮媒体会话结束：先摘掉当前 URL（元素随卸载停止并用新 key 重建），
   * 再释放活跃 token。`releaseMediaToken` 只对仍活跃的 token 发一次 IPC，
   * 所以之后的卸载/重试不会重复释放；`retry()` 会重新走 effect 申请新 token。
   */
  const markError = useCallback((message: string) => {
    const active = activeUrlRef.current;
    activeUrlRef.current = null;
    setUrl(null);
    setError(message);
    setLoading(false);
    releaseMediaToken(trackerRef.current!, active);
  }, []);
  const retry = useCallback(() => setReloadKey((value) => value + 1), []);

  return { url, loading, error, markReady, markError, retry, reloadKey };
}
