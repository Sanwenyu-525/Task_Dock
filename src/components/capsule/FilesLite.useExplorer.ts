//! 文件胶囊面板的只读浏览栈：首页 / 位置与驱动器 / 目录三层视图。
//!
//! 约束：
//! - 目录态由共享内核 `useDirListing` 驱动：订阅 dirCache 的 `fs-dir-changed` 事件桥，
//!   辅以 4s 签名轮询 / 窗口焦点 / 可见性校验兜底；本 hook 只保留视图栈与位置加载；
//! - 只调用既有只读命令 `fs_places`；不触碰文件工作区 store、不写设置；
//! - 进入新目录先从 dirCache 快照初始化，未访问过的目录为空列表，不把上一目录的行挂在新路径下；
//! - 分页只用后端响应返回的 `nextOffset`（dirCache 续拉同一偏移）；
//! - 失败按真实异常展示（首屏错误空态、加载更多失败保留已加载行），不伪装成空目录。

import { useCallback, useEffect, useRef, useState } from "react";
import { fsPlaces, type FsPlace } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { parentOf } from "../../lib/filesWorkspace/pathUtils";
import { useDirListing } from "../files/browse/useDirListing";

export type FilesView =
  | { kind: "home" }
  | { kind: "places" }
  | { kind: "dir"; path: string };

export function useFilesExplorer(
  showHidden = false,
  opts?: { frozen?: boolean | (() => boolean) },
) {
  const [stack, setStack] = useState<FilesView[]>([{ kind: "home" }]);
  const view = stack[stack.length - 1];
  const [reloadToken, setReloadToken] = useState(0);

  const [places, setPlaces] = useState<FsPlace[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);

  const seqRef = useRef(0);

  // 目录态（条目 / 加载态 / 错误 / 分页 / 实时刷新）全部来自共享内核。
  const listing = useDirListing({
    path: view.kind === "dir" ? view.path : null,
    showHidden,
    freshOnEnter: true,
    frozen: opts?.frozen,
  });

  useEffect(() => {
    const seq = ++seqRef.current;
    if (view.kind === "home") {
      setPlaces([]);
      setPlacesLoading(false);
      setPlacesError(null);
      return;
    }
    if (view.kind === "places") {
      setPlacesLoading(true);
      setPlacesError(null);
      fsPlaces()
        .then((list) => {
          if (seq !== seqRef.current) return;
          setPlaces(list);
          setPlacesLoading(false);
        })
        .catch((e) => {
          if (seq !== seqRef.current) return;
          setPlacesError(errorMessage(e));
          setPlacesLoading(false);
        });
    }
    // 目录视图：位置列表保持旧值，目录条目由 useDirListing 接管。
  }, [view, reloadToken]);

  const enterDir = useCallback((path: string) => {
    const next = path.trim();
    if (!next) return;
    setStack((prev) => {
      const current = prev[prev.length - 1];
      if (current.kind === "dir" && current.path === next) return prev;
      return [...prev, { kind: "dir", path: next }];
    });
  }, []);

  const openPlaces = useCallback(() => {
    setStack((prev) => {
      const current = prev[prev.length - 1];
      if (current.kind === "places") return prev;
      return [...prev, { kind: "places" }];
    });
  }, []);

  const back = useCallback(() => {
    setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));
  }, []);

  /** 进入父目录（盘符/共享根没有父目录时不可用）；压栈，返回仍能回到原子目录。 */
  const up = useCallback(() => {
    setStack((prev) => {
      const current = prev[prev.length - 1];
      if (current.kind !== "dir") return prev;
      const parent = parentOf(current.path);
      if (!parent || parent === current.path) return prev;
      return [...prev, { kind: "dir", path: parent }];
    });
  }, []);

  const refresh = useCallback(() => {
    if (view.kind === "places") {
      setReloadToken((n) => n + 1);
    } else if (view.kind === "dir") {
      void listing.refresh();
    }
  }, [view, listing.refresh]);

  const loadMore = useCallback(() => {
    listing.loadMore();
  }, [listing.loadMore]);

  return {
    view,
    canGoBack: stack.length > 1,
    canGoUp: view.kind === "dir" && parentOf(view.path) !== null,
    entries: listing.entries,
    loading: listing.loading,
    loadingMore: listing.loadingMore,
    error: listing.error,
    moreError: listing.moreError,
    hasMore: listing.hasMore,
    places,
    placesLoading,
    placesError,
    enterDir,
    openPlaces,
    back,
    up,
    refresh,
    loadMore,
  };
}
