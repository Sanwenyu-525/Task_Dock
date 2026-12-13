import { useEffect, useRef } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { FsEntry } from "../../../lib/bridge";
import {
  getFwDragState,
  isFwDragging,
  sameZone,
  startFwDrag,
  subscribeFwDrag,
  updateFwHover,
  type FwDropZone,
} from "../../../lib/filesWorkspace/interactions";
import { joinPath, pathKey, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { primeVolumeKeys } from "../../../lib/filesWorkspace/volumeCache";
import type { FilePointerGesture } from "../../../lib/filesWorkspace/marqueeSelection";
import { useFilesWorkspaceStore } from "../../../store/useFilesWorkspaceStore";
import { DRAG_THRESHOLD_PX } from "./paneTypes";

type FwPayload = NonNullable<ReturnType<typeof getFwDragState>["payload"]>;

export type PanePendingClick = { path: string; pointerId: number; action: "selectOnly" | "remove" };

type UsePaneDragStartArgs = {
  paneId: string;
  dirPath: string;
  layoutEditMode: boolean;
  selectedPaths: string[];
  /** 选区比较键集合（normalize + 小写）。 */
  selectedSet: Set<string>;
  computeZone: (x: number, y: number, kind: FwPayload["kind"]) => FwDropZone | null;
  onHoverZone: (zone: FwDropZone | null) => void;
};

/**
 * 拖拽起点（阈值触发）与全局指针回收。
 *
 * - 按下只登记候选，移动超过阈值才 `startFwDrag`；布局编辑模式只允许拖动整块区域。
 * - 协调器会话结束时（finish/cancel/Esc/失焦）一并回收候选与挂起点击，避免残留
 *   pointerdown 在下次悬停时被误判成新拖拽。
 * - 悬停命中按协调器最新坐标算，仅变化时上报；落到未打开的目录行时先预热卷键。
 */
export function usePaneDragStart({
  paneId,
  dirPath,
  layoutEditMode,
  selectedPaths,
  selectedSet,
  computeZone,
  onHoverZone,
}: UsePaneDragStartArgs) {
  const store = useFilesWorkspaceStore;
  const dragCandidate = useRef<{
    pointerId: number;
    x: number;
    y: number;
    entry: FsEntry | null;
    tabId: string | null;
    paneDrag: boolean;
  } | null>(null);
  /** 文件拖拽手势（与 FileList 的 marquee-* 通过命中目标互斥，不另建协调器）。 */
  const gestureRef = useRef<FilePointerGesture>("idle");
  const pendingClick = useRef<PanePendingClick | null>(null);
  const lastZoneRef = useRef<FwDropZone | null>(null);

  useEffect(() => {
    return subscribeFwDrag((fw) => {
      if (!fw.payload) {
        // 协调器会话结束（finish/cancel/Esc/失焦/离开文档）：候选指针一并回收，
        // 避免取消后残留的 pointerdown 候选在下次悬停移动时被误判成新拖拽。
        dragCandidate.current = null;
        pendingClick.current = null;
        if (lastZoneRef.current) {
          lastZoneRef.current = null;
          onHoverZone(null);
        }
        return;
      }
      // 命中按协调器最新坐标计算；仅变化时上报，杜绝每次移动整树重渲染。
      const zone = computeZone(fw.x, fw.y, fw.payload.kind);
      if (sameZone(zone, lastZoneRef.current)) return;
      lastZoneRef.current = zone;
      // 悬停到未打开的目录行/另一窗格目录时，先预热目标卷键；否则缓存未命中
      // 会按安全默认显示“复制”，与实际同卷移动不一致。
      if (zone?.type === "folder") void primeVolumeKeys([zone.path]);
      else if (zone?.type === "center") void primeVolumeKeys([zone.dir]);
      // 订阅回调内更新 hover 是允许的（签名不变时协调器不会再广播）——
      // 旧实现无条件 emit 造成订阅者→emit→订阅者的无限递归（P0 缺陷）。
      // 目标窗格算出合法落点后，源/其他窗格会在同一轮广播里算出 null；
      // 协调器只允许当前落点拥有者清除它，忽略时应同步保留面板层 dropHint，
      // 否则 UI 仍会显示“目标无效”（右→左方向缺陷）。
      const applied = updateFwHover(zone, paneId);
      if (!applied) return;
      onHoverZone(zone);
    });
  }, [computeZone, onHoverZone, paneId]);

  const beginDragCandidate = (
    e: ReactPointerEvent,
    entry: FsEntry | null,
    tabId: string | null,
    paneDrag = false,
  ) => {
    if (e.button !== 0) return;
    pendingClick.current = null;
    // 布局编辑模式只允许「拖动整个区域」，文件与标签拖拽全部暂停，避免争抢命中区域。
    if (layoutEditMode && !paneDrag) return;
    dragCandidate.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, entry, tabId, paneDrag };
    gestureRef.current = "file-drag-pending";
  };

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const cand = dragCandidate.current;
      if (!cand || cand.pointerId !== e.pointerId || isFwDragging()) return;
      if (Math.hypot(e.clientX - cand.x, e.clientY - cand.y) < DRAG_THRESHOLD_PX) return;
      dragCandidate.current = null;
      pendingClick.current = null;
      gestureRef.current = "file-drag-active";
      if (cand.paneDrag) {
        startFwDrag({ kind: "pane", fromPaneId: paneId }, e.clientX, e.clientY, e);
      } else if (cand.tabId) {
        startFwDrag({ kind: "tabs", tabIds: [cand.tabId], fromPaneId: paneId, paths: [] }, e.clientX, e.clientY, e);
      } else if (cand.entry && !layoutEditMode) {
        const clicked = joinPath(dirPath, cand.entry.name);
        const paths = selectedSet.has(pathKey(clicked)) && selectedPaths.length > 0 ? [...selectedPaths] : [clicked];
        startFwDrag({ kind: "files", paths, fromPaneId: paneId }, e.clientX, e.clientY, e);
      }
    };
    const onUp = (e: PointerEvent) => {
      const pending = pendingClick.current;
      const pointerId = pending?.pointerId ?? dragCandidate.current?.pointerId;
      if (e.button !== 0 || (pointerId !== undefined && pointerId !== e.pointerId)) return;
      pendingClick.current = null;
      dragCandidate.current = null;
      gestureRef.current = "idle";
      if (pending) {
        const current = store.getState().selection[paneId]?.paths ?? [];
        if (!current.some((path) => samePath(path, pending.path))) return;
        const next = pending.action === "selectOnly"
          ? [pending.path]
          : current.filter((p) => !samePath(p, pending.path));
        store.getState().setSelection(paneId, next, next[0] ?? null);
      }
    };
    // pointercancel / 窗口失焦在协调器会话建立前就可能发生；与 onUp 不同，
    // 取消时保留按下前的选区。
    const onCancel = () => {
      dragCandidate.current = null;
      pendingClick.current = null;
      gestureRef.current = "idle";
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    window.addEventListener("blur", onCancel);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
      window.removeEventListener("blur", onCancel);
    };
  }, [dirPath, layoutEditMode, paneId, selectedPaths, selectedSet, store]);

  return { beginDragCandidate, pendingClick };
}
