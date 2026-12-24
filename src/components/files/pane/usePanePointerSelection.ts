import { useCallback } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { FsEntry } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { runBrowseSystemAction } from "../browse/useBrowseActions";
import {
  mergeMarqueeSelection,
  type MarqueeSelectionMode,
} from "../../../lib/filesWorkspace/marqueeSelection";
import { joinPath, samePath } from "../../../lib/filesWorkspace/pathUtils";
import type { UseLocaleResult } from "../../../hooks/useLocale";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../../store/useUiStore";
import type { PanePendingClick } from "./usePaneDragStart";

type ShowToast = ReturnType<typeof useUiStore.getState>["showToast"];

type UsePanePointerSelectionArgs = {
  paneId: string;
  dirPath: string;
  selectedPaths: string[];
  selectionAnchor: string | null | undefined;
  visibleEntries: readonly FsEntry[];
  setFocusedPath: (path: string | null) => void;
  beginDragCandidate: (e: ReactPointerEvent, entry: FsEntry | null, tabId: string | null, paneDrag?: boolean) => void;
  pendingClick: { current: PanePendingClick | null };
  marqueeBaseRef: { current: { paths: string[]; anchor: string | null } | null };
  skipSelectionScrollRef: { current: boolean };
  t: UseLocaleResult["t"];
  showToast: ShowToast;
};

/**
 * 列表/空白处的指针选择与激活。
 *
 * 已选项的普通单击或 Ctrl 单击延迟到 pointerup 生效（拖动仍用整组选区）；范围选择按
 * 可见顺序展开；框选按 Ctrl/Shift 决定合并模式，取消时完整恢复按下前基准。
 */
export function usePanePointerSelection({
  paneId,
  dirPath,
  selectedPaths,
  selectionAnchor,
  visibleEntries,
  setFocusedPath,
  beginDragCandidate,
  pendingClick,
  marqueeBaseRef,
  skipSelectionScrollRef,
  t,
  showToast,
}: UsePanePointerSelectionArgs) {
  const store = useFilesWorkspaceStore;

  /** 选区路径比较（Windows 大小写不敏感），避免同一文件不同写法被当成两项。 */
  const hasPath = (paths: readonly string[], path: string) =>
    paths.some((candidate) => samePath(candidate, path));

  const onEntryPointerDown = (e: ReactPointerEvent, entry: FsEntry, _index: number) => {
    store.getState().setActivePane(paneId);
    const path = joinPath(dirPath, entry.name);
    setFocusedPath(path);
    beginDragCandidate(e, entry, null);
    // store 与渲染快照理论上同步；多选拖拽起始时以非空的一侧为准，
    // 避免极短窗口内 selection 被其它 pointer 事件短暂清空后把整组选择折叠成单项。
    const stored = store.getState().selection[paneId]?.paths ?? [];
    const current = stored.length > 0 ? stored : selectedPaths;
    // 只有左键才扩展/收敛选区：右键由菜单入口决定是否替换选区，中键不改选择。
    if ((e.ctrlKey || e.metaKey) && e.button === 0) {
      if (hasPath(current, path)) {
        // 已选项的 Ctrl 点击先不取消：若用户拖动则整组参与；真正点击（pointerup）时才移除。
        pendingClick.current = { path, pointerId: e.pointerId, action: "remove" };
        return;
      }
      store.getState().setSelection(paneId, [...current, path], path);
    } else if (e.button === 0 && e.shiftKey && current.length > 0) {
      const anchor = selectionAnchor ?? current[0];
      const aIdx = visibleEntries.findIndex((x) => samePath(joinPath(dirPath, x.name), anchor));
      const bIdx = visibleEntries.findIndex((x) => samePath(joinPath(dirPath, x.name), path));
      if (aIdx >= 0 && bIdx >= 0) {
        const [lo, hi] = aIdx < bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
        const range = visibleEntries.slice(lo, hi + 1).map((x) => joinPath(dirPath, x.name));
        store.getState().setSelection(paneId, range, anchor);
        return;
      }
      store.getState().setSelection(paneId, [path], path);
    } else if (e.button === 0 && !hasPath(current, path)) {
      store.getState().setSelection(paneId, [path], path);
    } else if (e.button === 0 && current.length > 1) {
      pendingClick.current = { path, pointerId: e.pointerId, action: "selectOnly" };
    }
  };

  const onBodyPointerDown = (e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    store.getState().setActivePane(paneId);
    if (target.closest("[data-fw-path]")) return;
    // 空白点击的“清空选择”延迟到 pointerup：FileList 需要先用 5px 阈值判断
    // 这是普通点击还是框选，不能在 pointerdown 就抹掉基准选择。
  };

  const onBlankClick = () => {
    store.getState().setActivePane(paneId);
    store.getState().clearSelection(paneId);
    setFocusedPath(null);
  };

  const onMarqueeChange = useCallback(
    (payload: {
      phase: "start" | "preview" | "commit" | "cancel";
      paths: string[];
      ctrlKey: boolean;
      shiftKey: boolean;
    }) => {
      if (payload.phase === "start") {
        const current = store.getState().selection[paneId];
        marqueeBaseRef.current = {
          paths: [...(current?.paths ?? [])],
          anchor: current?.anchor ?? null,
        };
        return;
      }
      if (payload.phase === "cancel") {
        const base = marqueeBaseRef.current;
        marqueeBaseRef.current = null;
        skipSelectionScrollRef.current = true;
        if (base) {
          store.getState().setSelection(paneId, base.paths, base.anchor);
          setFocusedPath(base.anchor ?? base.paths[0] ?? null);
        }
        return;
      }
      const base = marqueeBaseRef.current?.paths ?? [];
      const mode: MarqueeSelectionMode = payload.ctrlKey ? "toggle" : payload.shiftKey ? "add" : "replace";
      const merged = mergeMarqueeSelection(base, payload.paths, mode);
      const anchor =
        payload.shiftKey && marqueeBaseRef.current?.anchor
          ? marqueeBaseRef.current.anchor
          : (payload.paths[0] ?? null);
      store.getState().setSelection(paneId, merged, anchor);
      if (payload.phase === "commit") {
        marqueeBaseRef.current = null;
        skipSelectionScrollRef.current = true;
        setFocusedPath(payload.paths[0] ?? anchor ?? merged[0] ?? null);
      }
    },
    [marqueeBaseRef, paneId, setFocusedPath, skipSelectionScrollRef, store],
  );

  const onEntryActivate = (entry: FsEntry) => {
    const path = joinPath(dirPath, entry.name);
    if (entry.kind === "dir") {
      store.getState().openInPane(paneId, path, "replace");
      return;
    }
    void runBrowseSystemAction("open", path).catch((e) => {
      showToast(t("fw.error.openFailed", { error: errorMessage(e) }), { kind: "error" });
    });
  };

  return { onEntryPointerDown, onBodyPointerDown, onBlankClick, onMarqueeChange, onEntryActivate };
}
