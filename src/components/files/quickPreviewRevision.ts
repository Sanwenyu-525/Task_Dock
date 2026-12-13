//! 快速预览的版本观察：目录事件只提示，用户显式刷新才换 revision。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import { fsStat, type FsEntry } from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { getDirState, subscribeDir, type DirState } from "../../lib/filesWorkspace/dirCache";
import { samePath } from "../../lib/filesWorkspace/pathUtils";
import { revisionKey, revisionOf, type PreviewRevision } from "../../lib/filesWorkspace/previewRevision";
import { useUiStore } from "../../store/useUiStore";

interface Props {
  requestId: string;
  hasRequest: boolean;
  current: FsEntry | null;
  currentPath: string;
  currentDir: string;
}

export interface QuickPreviewRevision {
  stale: boolean;
  refreshing: boolean;
  effectiveEntry: FsEntry | null;
  effectiveRevision: PreviewRevision | null;
  refreshCurrent: () => Promise<void>;
}

export function useQuickPreviewRevision({ requestId, hasRequest, current, currentPath, currentDir }: Props): QuickPreviewRevision {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  /** 目录事件带来的最新条目，只用于检测版本变化，不自动替换当前内容。 */
  const [live, setLive] = useState<{ dir: string; listing: FsEntry[]; fetchedAt: number } | null>(null);
  /** 用户显式刷新的版本只在本次预览请求内有效。 */
  const [overrides, setOverrides] = useState<{ requestId: string; revisions: Record<string, PreviewRevision> } | null>(null);
  const [refreshRequest, setRefreshRequest] = useState<{ requestId: string; path: string } | null>(null);
  const refreshRef = useRef(refreshRequest);

  const refreshing = refreshRequest?.requestId === requestId && refreshRequest.path === currentPath;
  useLayoutEffect(() => {
    setRefreshRequest(null);
    return () => {
      const pending = refreshRef.current;
      if (pending?.requestId === requestId && pending.path === currentPath) refreshRef.current = null;
    };
  }, [requestId, currentPath]);

  // 订阅当前目录：目录事件/刷新只更新「最新条目」，用于版本提示；不自动重载内容。
  useEffect(() => {
    if (!currentDir) return;
    const dir = currentDir;
    let alive = true;
    /**
     * 目录身份是 listing 的一部分：换目录后即使旧订阅晚到一条同名文件事件，
     * 也不能用它判断新目录文件的版本（`samePath` 比对后再决定替换还是保留）。
     */
    const accept = (state: DirState) => {
      if (!alive || !state.listing) return;
      const listing = state.listing;
      const fetchedAt = state.fetchedAt;
      setLive((prev) =>
        prev && samePath(prev.dir, dir) && fetchedAt < prev.fetchedAt ? prev : { dir, listing, fetchedAt },
      );
    };
    const unsubscribers = [subscribeDir(dir, false, accept), subscribeDir(dir, true, accept)];
    for (const hidden of [false, true]) {
      const state = getDirState(dir, hidden);
      if (state.listing) accept(state);
    }
    return () => {
      alive = false;
      for (const unsubscribe of unsubscribers) unsubscribe();
    };
  }, [currentDir]);

  // 新请求重置上一轮的目录观察；刷新结果另按请求 ID 隔离。
  useEffect(() => {
    setLive(null);
  }, [requestId]);

  const baseRevision = current && hasRequest ? revisionOf(currentPath, current) : null;
  const override = current && overrides?.requestId === requestId
    ? overrides.revisions[currentPath.toLowerCase()]
    : undefined;
  const effectiveRevision = override ?? baseRevision;
  /** 只有「同一目录」的 listing 才参与版本判定，避免上个目录的同名文件误报已修改。 */
  const liveListing = hasRequest && live && samePath(live.dir, currentDir) ? live.listing : null;
  const liveEntry = current && liveListing
    ? liveListing.find((entry) => entry.name.toLowerCase() === current.name.toLowerCase()) ?? null
    : null;
  /**
   * 版本语义：弹窗打开期间内容保持稳定；检测到同路径新版本时只提示，
   * 用户点击刷新才换 revision（换 revision 会重建内容并释放旧媒体/PDF 资源）。
   */
  const stale =
    !!current &&
    !!liveEntry &&
    !!effectiveRevision &&
    revisionKey(revisionOf(currentPath, liveEntry)) !== revisionKey(effectiveRevision);

  const effectiveEntry = current && override
    ? { ...current, size: override.size ?? current.size, modifiedMs: override.modifiedMs ?? current.modifiedMs }
    : current;

  const refreshCurrent = async () => {
    if (!requestId || !currentPath || refreshRef.current?.requestId === requestId) return;
    const token = { requestId, path: currentPath };
    refreshRef.current = token;
    setRefreshRequest(token);
    try {
      const [fresh] = await fsStat([currentPath]);
      if (refreshRef.current !== token) return;
      if (!fresh || !fresh.exists) {
        showToast(t(fresh?.metadataError === "notFound"
          ? "fw.preview.refreshMissing"
          : "fw.preview.refreshUnconfirmed"), { kind: "error" });
        return;
      }
      const revision: PreviewRevision = { path: currentPath, size: fresh.size, modifiedMs: fresh.modifiedMs };
      setOverrides((prev) => ({
        requestId,
        revisions: { ...(prev?.requestId === requestId ? prev.revisions : {}), [currentPath.toLowerCase()]: revision },
      }));
    } catch (cause) {
      if (refreshRef.current === token) {
        showToast(t("fw.preview.refreshFailed", { error: errorMessage(cause) }), { kind: "error" });
      }
    } finally {
      if (refreshRef.current === token) {
        refreshRef.current = null;
        setRefreshRequest((pending) => pending === token ? null : pending);
      }
    }
  };

  return { stale, refreshing, effectiveEntry, effectiveRevision, refreshCurrent };
}
