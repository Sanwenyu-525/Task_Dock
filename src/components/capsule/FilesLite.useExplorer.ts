//! 文件胶囊面板的只读浏览栈：首页 / 位置与驱动器 / 目录三层视图。
//!
//! 约束：
//! - 只调用既有只读/打开命令 `fs_list_dir` / `fs_places` / `fs_open` / `fs_reveal`；
//!   不触碰文件工作区 store、不订阅 `fs-dir-changed`、不写设置；
//! - 每次切换视图/刷新递增请求序号，迟到响应一律丢弃；进入新目录先清空旧条目，
//!   不把上一目录的行挂在新路径下；
//! - 分页只用后端响应返回的 `nextOffset`，不按已显示条数自行累加；
//! - 失败按真实异常展示（首屏错误空态、加载更多失败保留已加载行），不伪装成空目录。

import { useCallback, useEffect, useRef, useState } from "react";
import { fsListDir, fsPlaces, type FsEntry, type FsPlace } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { parentOf } from "../../lib/filesWorkspace/pathUtils";

export type FilesView =
  | { kind: "home" }
  | { kind: "places" }
  | { kind: "dir"; path: string };

export function useFilesExplorer(showHidden = false) {
  const [stack, setStack] = useState<FilesView[]>([{ kind: "home" }]);
  const view = stack[stack.length - 1];
  const [reloadToken, setReloadToken] = useState(0);

  const [entries, setEntries] = useState<FsEntry[]>([]);
  const [nextOffset, setNextOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [moreError, setMoreError] = useState<string | null>(null);

  const [places, setPlaces] = useState<FsPlace[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);

  const seqRef = useRef(0);
  // 已成功取过数据的目录：仅同一路径刷新失败时保留旧行；进入其它目录立即清空。
  const loadedPathRef = useRef<string | null>(null);

  useEffect(() => {
    const seq = ++seqRef.current;
    const cancel = () => {
      if (seqRef.current === seq) seqRef.current += 1;
    };
    setError(null);
    setMoreError(null);
    setLoadingMore(false);

    if (view.kind === "home") {
      loadedPathRef.current = null;
      setEntries([]);
      setNextOffset(0);
      setHasMore(false);
      setLoading(false);
      setPlacesLoading(false);
      return cancel;
    }

    if (view.kind === "places") {
      loadedPathRef.current = null;
      setEntries([]);
      setNextOffset(0);
      setHasMore(false);
      setLoading(false);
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
      return cancel;
    }

    const path = view.path;
    const samePath = loadedPathRef.current === path;
    if (!samePath) {
      loadedPathRef.current = path;
      setEntries([]);
      setNextOffset(0);
      setHasMore(false);
    }
    setLoading(true);
    setPlacesLoading(false);
    fsListDir(path, showHidden, 0)
      .then((res) => {
        if (seq !== seqRef.current) return;
        loadedPathRef.current = path;
        setEntries(res.entries);
        setNextOffset(res.nextOffset);
        setHasMore(res.hasMore);
        setLoading(false);
      })
      .catch((e) => {
        if (seq !== seqRef.current) return;
        setError(errorMessage(e));
        setLoading(false);
      });
    return cancel;
  }, [view, reloadToken, showHidden]);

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
    setReloadToken((n) => n + 1);
  }, []);

  const loadMore = useCallback(async () => {
    if (view.kind !== "dir" || loading || loadingMore || !hasMore) return;
    const seq = seqRef.current;
    const path = view.path;
    const offset = nextOffset;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const res = await fsListDir(path, showHidden, offset);
      if (seq !== seqRef.current) return;
      setEntries((prev) => {
        const known = new Set(prev.map((entry) => `${entry.kind}:${entry.name}`));
        const fresh = res.entries.filter((entry) => !known.has(`${entry.kind}:${entry.name}`));
        return [...prev, ...fresh];
      });
      setNextOffset(res.nextOffset);
      setHasMore(res.hasMore);
      setLoadingMore(false);
    } catch (e) {
      if (seq !== seqRef.current) return;
      setMoreError(errorMessage(e));
      setLoadingMore(false);
    }
  }, [view, loading, loadingMore, hasMore, nextOffset, showHidden]);

  return {
    view,
    canGoBack: stack.length > 1,
    canGoUp: view.kind === "dir" && parentOf(view.path) !== null,
    entries,
    loading,
    loadingMore,
    error,
    moreError,
    hasMore,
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
