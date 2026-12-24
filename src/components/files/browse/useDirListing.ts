//! 目录列表共享内核：胶囊文件面板与完整页文件工作区共用一份浏览状态与实时性逻辑。
//!
//! 职责：
//! - 目录态镜像 `dirCache` 快照：订阅 `fs-dir-changed` 事件桥、TTL 复用 / 强制重读由调用方
//!   经 `freshOnEnter` 选择；本地镜像只做浅拷贝，不另存一份条目数据；
//! - 分页续拉走 `dirCache.loadMore`，区分「加载更多失败」与「列表读取失败」两种错误态，
//!   避免界面同时出现两个重试入口；
//! - 实时刷新兜底：4s 签名轮询 + 窗口重新获得焦点 / 页面重新可见时静默校验；
//!   页面不可见或被冻结（有未决预演 / 冲突）时全部跳过；
//! - 冻结期间订阅回调不覆盖本地快照；解除冻结后立即从缓存同步一次并补一次签名校验。
//!
//! 不在本 hook 内做：视图栈、位置（驱动器）加载、筛选 / 排序、选择状态、写入类动作。

import { useCallback, useEffect, useRef, useState } from "react";
import type { FsEntry } from "../../../lib/bridge";
import {
  ensureDir,
  getDirState,
  loadMore as loadMoreDir,
  reloadIfChanged,
  refreshDir,
  subscribeDir,
  type DirState,
} from "../../../lib/filesWorkspace/dirCache";
import { POLL_INTERVAL_MS } from "../pane/paneTypes";

export interface UseDirListingOptions {
  /** 当前目录；null = 非目录视图：不订阅、不加载，返回空态。 */
  path: string | null;
  showHidden: boolean;
  /** 进入目录即强制重新读盘（胶囊 true，保持「进入目录以磁盘为准」；完整页 false 走 TTL 复用）。 */
  freshOnEnter?: boolean;
  /** 完整页 pageActive；默认 true。false 时暂停轮询 / 焦点校验（事件桥仍按订阅）。 */
  active?: boolean;
  /**
   * 冻结：有未决预演 / 冲突时 true——不接受任何自动刷新（轮询 / 焦点 / 可见性都跳过，
   * 订阅回调不镜像进本地快照）。解除冻结后立刻从 dirCache 同步一次并补一次 reloadIfChanged。
   * 支持函数取值，便于在调用顺序受限时用 ref 回填最新值。
   */
  frozen?: boolean | (() => boolean);
}

export interface DirListing {
  /** 镜像的 dirCache 快照（供完整页 usePaneDirectory 原样返回 DirState）。 */
  state: DirState | null;
  entries: FsEntry[];
  loading: boolean;
  loadingMore: boolean;
  /** 列表读取失败（不含「加载更多失败」）。 */
  error: string | null;
  /** 加载更多失败（保留已加载行，重试走 loadMore 同一偏移）。 */
  moreError: string | null;
  hasMore: boolean;
  /** 手动刷新（fresh 语义）；返回是否成功（被更新请求取代时 false）。 */
  refresh: () => Promise<boolean>;
  loadMore: () => void;
}

function resolveFrozen(frozen: UseDirListingOptions["frozen"]): boolean {
  return typeof frozen === "function" ? Boolean(frozen()) : Boolean(frozen);
}

export interface DirectoryRealtimeOptions {
  /** 是否启用（非目录视图 / 页面非激活 / 浏览器视图隐藏时为 false）。 */
  active: boolean;
  /** 变化即重排定时器（如目录路径 + 隐藏态）；不参与闭包语义。 */
  key?: string | null;
  intervalMs?: number;
  /** 是否监听 window focus 重新校验（默认 true；shelf 原逻辑只按可见性，传 false）。 */
  watchFocus?: boolean;
  /** 挂载/可见性恢复时立即校验一次（shelf 需要；完整页/胶囊进入时已主动刷新，默认 false）。 */
  immediate?: boolean;
  /** 冻结闸门（如预演/冲突确认中）：true 时跳过本轮校验。 */
  isFrozen?: () => boolean;
  onPoll: () => void;
}

/**
 * 目录实时性调度内核：签名轮询 + 页面可见性 / 窗口焦点兜底 + active/frozen 闸门。
 * 胶囊/完整页（经 `useDirListing`）与 shelf 目录浏览器共用同一份定时与事件编排，
 * 禁止调用方再自建 setInterval / visibilitychange 轮询块。
 */
export function useDirectoryRealtime({
  active,
  key = null,
  intervalMs = POLL_INTERVAL_MS,
  watchFocus = true,
  immediate = false,
  isFrozen,
  onPoll,
}: DirectoryRealtimeOptions): void {
  const pollRef = useRef(onPoll);
  const frozenRef = useRef(isFrozen);
  pollRef.current = onPoll;
  frozenRef.current = isFrozen;

  useEffect(() => {
    if (!active) return;
    const maybePoll = () => {
      if (frozenRef.current?.()) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      pollRef.current();
    };
    if (immediate) maybePoll();
    const timer = window.setInterval(maybePoll, intervalMs);
    // 仅在“隐藏 → 可见”的真实迁移时补一次校验；重复 visible 事件不重复触发。
    let wasHidden =
      typeof document !== "undefined" && document.visibilityState === "hidden";
    const onVisibility = () => {
      if (typeof document === "undefined") return;
      if (document.visibilityState === "visible") {
        if (!wasHidden) return;
        wasHidden = false;
        maybePoll();
      } else {
        wasHidden = true;
      }
    };
    const onFocus = () => maybePoll();
    document.addEventListener("visibilitychange", onVisibility);
    if (watchFocus) window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
      if (watchFocus) window.removeEventListener("focus", onFocus);
    };
  }, [active, key, intervalMs, watchFocus, immediate]);
}

export function useDirListing(options: UseDirListingOptions): DirListing {
  const { path, showHidden, freshOnEnter = false, active = true, frozen } = options;

  const [mirror, setMirror] = useState<DirState | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);
  const moreInflightRef = useRef(false);
  // 当前路径是否已有成功落地的列表：冻结只屏蔽「已有快照后的自动刷新」，
  // 不屏蔽本目录首次加载的落地。
  const hasListingRef = useRef(false);

  const frozenRef = useRef(resolveFrozen(frozen));
  frozenRef.current = resolveFrozen(frozen);

  // 订阅 + 首次加载：路径 / 隐藏态变化时本地镜像从 getDirState 重新初始化，
  // 未访问过的目录 listing=null → entries=[]，不残留上一目录行。
  useEffect(() => {
    moreInflightRef.current = false;
    setMoreError(null);
    hasListingRef.current = false;

    if (path === null) {
      setMirror(null);
      return;
    }

    const initial = getDirState(path, showHidden);
    setMirror({ ...initial });

    const unsubscribe = subscribeDir(path, showHidden, (state) => {
      // 冻结期间外部回包不覆盖本地快照；解除冻结由下面的解冻 effect 补同步。
      if (frozenRef.current && hasListingRef.current) return;
      if (!state.loading && moreInflightRef.current) {
        moreInflightRef.current = false;
        setMoreError(state.error);
      }
      if (state.listing !== null) hasListingRef.current = true;
      setMirror({ ...state });
    });

    if (freshOnEnter) {
      void refreshDir(path, showHidden, true);
    } else {
      ensureDir(path, showHidden);
    }

    return unsubscribe;
  }, [path, showHidden, freshOnEnter]);

  // 冻结解除：同步一次缓存镜像并补一次签名校验，避免冻结期间漏掉的变化一直挂着。
  const frozenNow = resolveFrozen(frozen);
  const wasFrozenRef = useRef(frozenNow);
  useEffect(() => {
    const wasFrozen = wasFrozenRef.current;
    wasFrozenRef.current = frozenNow;
    if (wasFrozen && !frozenNow && path !== null) {
      setMirror({ ...getDirState(path, showHidden) });
      reloadIfChanged(path, showHidden);
    }
  }, [frozenNow, path, showHidden]);

  // 实时刷新兜底：轮询签名 + 可见性 / 焦点重新获得时静默校验（共享调度内核）。
  useDirectoryRealtime({
    active: path !== null && active,
    key: path === null ? null : `${path}\u0000${showHidden}`,
    isFrozen: () => frozenRef.current,
    onPoll: () => {
      if (path === null) return;
      reloadIfChanged(path, showHidden);
    },
  });

  const refresh = useCallback(async (): Promise<boolean> => {
    if (path === null) return false;
    return refreshDir(path, showHidden, true);
  }, [path, showHidden]);

  const loadMore = useCallback(() => {
    if (path === null) return;
    const state = mirror;
    // 与 dirCache.loadMore 的前置条件对齐：条件不满足不设在途标记，避免 moreError 误亮。
    if (
      !state?.hasMore ||
      state.loading ||
      state.limitReached ||
      state.watchPagingInvalidated
    ) {
      return;
    }
    moreInflightRef.current = true;
    loadMoreDir(path, showHidden);
  }, [mirror, path, showHidden]);

  // loadMore 失败写的是同一个 state.error：当前错误来自分页续拉时，
  // 不把它再暴露成「读取失败」，避免两个重试按钮同时出现。
  const error: string | null =
    moreError !== null && mirror?.error === moreError ? null : mirror?.error ?? null;
  const loadingMore = moreInflightRef.current && Boolean(mirror?.loading);

  return {
    state: mirror,
    entries: mirror?.listing ?? [],
    loading: Boolean(mirror?.loading),
    loadingMore,
    error,
    moreError,
    hasMore: Boolean(mirror?.hasMore),
    refresh,
    loadMore,
  };
}
