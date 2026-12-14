/**
 * 暂存架「OS 文件拖入」的路由层。
 *
 * 一次原生拖入会话在这里走完：仲裁（`lib/fileDrop` 认领）→ 命中判定（垃圾桶 / 文件夹卡片 /
 * 目标卡 / 分区头 / 空白）→ 分派（投递 / 暂存 / 移入回收站 / 拒绝）→ 结果反馈。
 *
 * 抽出来的理由：这是本页最长的单块逻辑（约 850 行），而它的状态几乎只服务自己——
 * 会话快照、命中缓存、目标态、探针、投递忙碌都在内部，父层只需两个渲染值
 * （`dropBlocked` / `dropCueTarget`）、垃圾桶命中矩形与三个「读最新值」镜像 ref。
 *
 * 仍留在父层的：页面可见性（`active` / `fullViewVisible` / `capsuleMode` /
 * `browsingFolder`）、视图与筛选（`groups` / `filter` / `showGroupBoard`）、
 * 回收站确认态（`pendingRecycle`）、暂存与结果条（`addPaths` / `reportAdd` /
 * `showDropReceipt`）——它们同时被工具栏、右键菜单与对话框读写，属于组件的事实源。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  ShelfDropTarget,
  ShelfFailedEntry,
  ShelfItem,
  ShelfRecyclePreview,
} from "../../lib/contracts/models";
import type { DragProbe } from "../../lib/dragPayload";
import { errorMessage } from "../../lib/errors";
import type { ShelfState } from "../../store/useShelfStore";
import type { ToastAction, ToastKind } from "../../store/useUiStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import { useShelfDropDelivery } from "./useShelfDropDelivery";
import { useShelfDropSession } from "./useShelfDropSession";
import { useShelfDropTargets } from "./useShelfDropTargets";
import {
  MAX_DROP_ROUTE_SNAPSHOTS,
  UNGROUPED_BOARD_ID,
} from "./shelfWorkspaceConstants";

type ShowToast = (
  msg: string | null,
  opts?: { kind?: ToastKind; action?: ToastAction; code?: string; detail?: string },
) => void;

/**
 * 一次外部拖入的唯一目标。`onAccepted/onPayload` 只消费进入会话时拍下的快照，
 * 不再用迟到坐标命中「新 DOM」；分区失效时明确 reject，绝不静默回退默认分区。
 */
export type ShelfExternalDropTarget =
  | { kind: "trash" }
  | { kind: "folder"; folderId: string }
  | { kind: "target"; targetId: string }
  | {
      kind: "group";
      /** 传给 Store/后端的逻辑分区；`"none"` 是显式未分组。 */
      groupId: string;
      /** 分区容器 `data-shelf-group-id` 的值，用于高亮。 */
      boardId: string;
      label: string;
      via: "hit" | "filter" | "default";
    }
  | { kind: "reject"; reason: string };

export interface ShelfDropRoutingDeps {
  active: boolean;
  dependencies: ShelfDependencies;
  copyOnAdd: boolean;
  targetsOpen: boolean;
  groups: ShelfState["groups"];
  filter: ShelfState["filter"];
  showGroupBoard: boolean;
  itemsRef: { current: ShelfItem[] };
  dropTargetsRef: { current: ShelfDropTarget[] };
  trashHitRef: { current: HTMLDivElement | null };
  dragOver: boolean;
  setDragOver: (value: boolean) => void;
  dropFolderId: string | null;
  setDropFolderId: (value: string | null) => void;
  externalGroupOverId: string | null;
  setExternalGroupOverId: (value: string | null) => void;
  dropHintTarget: string | null;
  setDropHintTarget: (value: string | null) => void;
  setExternalTrashOver: (value: boolean) => void;
  setPendingRecycle: (value: { paths: string[]; preview: ShelfRecyclePreview | null } | null) => void;
  setRecyclePreviewBusy: (value: boolean) => void;
  fullViewVisible: boolean;
  capsuleMode: boolean;
  browsingFolder: ShelfItem | null;
  load: ShelfState["load"];
  refreshMeta: ShelfState["refreshMeta"];
  showToast: ShowToast;
  addPaths: ShelfState["addPaths"];
  showDropReceipt: (ids: string[] | undefined, groupId: string) => void;
  reportAdd: (result: { added: number; failed: ShelfFailedEntry[] }, verb: string) => void;
  shelfStore: { getState: () => ShelfState };
}

export interface ShelfDropRouting {
  /** 外部拖入被挡（例如正处于目录浏览态）：不给落点提示。 */
  dropBlocked: boolean;
  /** 当前该高亮的落点提示目标。 */
  dropCueTarget: string | null;
  /** 垃圾桶命中矩形（Alt 内部拖动与外部拖入共用同一命中口径）。 */
  trashHitRect: () => DOMRect | null;
  /** `copyOnAdd` 的最新值镜像：拖拽会话中途切换不重启会话。 */
  /** 目标管理视图里的悬停高亮（父层渲染用）。 */
  overTargetId: string | null;
  /** 目标管理视图内是否正有拖入会话。 */
  targetsDragging: boolean;
  copyOnAddRef: { current: boolean };
  groupsRef: { current: ShelfState["groups"] };
  showGroupBoardRef: { current: boolean };
}

export function useShelfDropRouting(input: ShelfDropRoutingDeps): ShelfDropRouting {
  const {
    active,
    dependencies,
    copyOnAdd,
    targetsOpen,
    groups,
    filter,
    showGroupBoard,
    itemsRef,
    dropTargetsRef,
    trashHitRef,
    dragOver,
    setDragOver,
    dropFolderId,
    setDropFolderId,
    externalGroupOverId,
    setExternalGroupOverId,
    dropHintTarget,
    setDropHintTarget,
    setExternalTrashOver,
    setPendingRecycle,
    setRecyclePreviewBusy,
    fullViewVisible,
    capsuleMode,
    browsingFolder,
    load,
    refreshMeta,
    showToast,
    addPaths,
    showDropReceipt,
    reportAdd,
    shelfStore,
  } = input;

  // ── OS 文件拖入（统一拖放分发，仅本页签真实可见时认领；随卸载释放）──
  // 不用 `onDragDropEvent` 直接订阅：胶囊「文件投递」也在争用同一条 Webview 事件，
  // 由 `lib/fileDrop` 统一仲裁，一次拖入只会有一个面板处理。
  // `copyOnAdd` / `targetsOpen` 用 ref 读取而不是 effect 依赖：拖拽会话中途切换
  // 添加方式或进出目标管理视图都不应重新注册消费者（重注册会清空 owner，
  // 正在进行的拖入随即丢失）。
  const copyOnAddRef = useRef(copyOnAdd);
  useEffect(() => {
    copyOnAddRef.current = copyOnAdd;
  }, [copyOnAdd]);
  const targetsOpenRef = useRef(targetsOpen);
  useEffect(() => {
    targetsOpenRef.current = targetsOpen;
  }, [targetsOpen]);
  /**
   * 拖入会话只能读快照：分区列表、筛选和看板可见性都可能在拖拽中途变化。
   * 依赖这些值的 effect 会重注册消费者并丢掉进行中的会话，所以统一走 ref。
   */
  const groupsRef = useRef(groups);
  useEffect(() => {
    groupsRef.current = groups;
  }, [groups]);
  const filterRef = useRef(filter);
  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);
  const showGroupBoardRef = useRef(showGroupBoard);
  useEffect(() => {
    showGroupBoardRef.current = showGroupBoard;
  }, [showGroupBoard]);

  /** operationId → 进入会话时拍下的落点。只保留最近 N 条，卸载即清空。 */
  const dropRouteSnapshots = useRef(
    new Map<string, { target: ShelfExternalDropTarget; at: number }>(),
  );
  const rememberDropRoute = useCallback(
    (operationId: string, target: ShelfExternalDropTarget) => {
      const snapshots = dropRouteSnapshots.current;
      snapshots.delete(operationId);
      snapshots.set(operationId, { target, at: Date.now() });
      while (snapshots.size > MAX_DROP_ROUTE_SNAPSHOTS) {
        const oldest = snapshots.keys().next().value;
        if (oldest === undefined) break;
        snapshots.delete(oldest);
      }
    },
    [],
  );
  const takeDropRoute = useCallback(
    (operationId: string): ShelfExternalDropTarget | null => {
      const snapshots = dropRouteSnapshots.current;
      const hit = snapshots.get(operationId) ?? null;
      snapshots.delete(operationId);
      return hit?.target ?? null;
    },
    [],
  );
  useEffect(() => () => dropRouteSnapshots.current.clear(), []);

  const targets = useShelfDropTargets({
    itemsRef,
    dropTargetsRef,
    trashHitRef,
    groupsRef,
    filterRef,
    setDropHintTarget,
    setDropFolderId,
    setExternalGroupOverId,
    showGroupBoardRef,
    targetsOpenRef,
  });
  const {
    overTargetId,
    targetsDragging,
    setTargetsDragging,
    setOverTarget,
    applyTargetOver,
    applyFolderOver,
    pointInTrash,
    trashHitRect,
    resolveExternalDropTarget,
    externalDropTargetValid,
    applyExternalOver,
  } = targets;

  /**
   * 一次原生拖入会话只允许执行一个动作（投递或暂存）。
   * fileDrop 在 drop 后已结束会话，这里再兜一层：重复/迟到的 drop 不得
   * 重复投递或重复暂存；新会话必须由 enter（或 enter 未认领时的 over）开启。
   */
  const dropSession = useRef({ active: false, handled: false });

  const delivery = useShelfDropDelivery({
    dependencies,
    showToast,
    addPaths,
    shelfStore,
    copyOnAddRef,
    load,
    refreshMeta,
    showDropReceipt,
    reportAdd,
  });
  const {
    deliverPathsToFolder,
    deliverOperationToFolder,
    deliverImageUrlToFolder,
    deliverFileUrlToFolder,
    deliverImageUrlToShelf,
    stageDropped,
    deliverDropped,
    stageOperation,
    deliverOperation,
    deliverImageUrlToTarget,
    deliverFileUrlToTarget,
  } = delivery;

  /**
   * 拖入内容的类型探测（原生桥）：只驱动提示与「能否投递到文件夹」，
   * 松手落点仍由坐标命中决定。桥未给出探测时为 null，交互保持原样。
   */
  const [dropProbe, setDropProbe] = useState<DragProbe | null>(null);
  /** 当前拖入内容不能变成真实文件（链接/文本/未识别）：目标卡片不给投递承诺。 */
  const dropBlocked = Boolean(targetsDragging && dropProbe && !dropProbe.canDirectory);

  /** 拖拽中途分区被删除：立即撤掉高亮/提示，不继续承诺一个已失效的落点。 */
  useEffect(() => {
    if (!dropSession.current.active) return;
    if (!externalGroupOverId || externalGroupOverId === UNGROUPED_BOARD_ID) return;
    if (groups.some((group) => group.id === externalGroupOverId)) return;
    setExternalGroupOverId(null);
    setDropHintTarget(null);
  }, [groups, externalGroupOverId]);

  /** 外部真实文件 → 回收站：先只读预览，确认前不删除任何文件。 */
  const requestRecycle = useCallback(
    async (paths: string[]) => {
      if (paths.length === 0) return;
      setRecyclePreviewBusy(true);
      try {
        const preview = await dependencies.files.recyclePreview(paths);
        if (preview.ready === 0) {
          const first = preview.entries.find((entry) => entry.status === "blocked");
          showToast(`无法移到回收站：${first?.reason ?? "没有可删除的本地文件"}`, {
            kind: "error",
          });
          return;
        }
        setPendingRecycle({ paths, preview });
      } catch (e) {
        showToast(`检查待删除文件失败：${errorMessage(e)}`, { kind: "error" });
      } finally {
        setRecyclePreviewBusy(false);
      }
    },
    [showToast],
  );

  const dropEnabled = active && fullViewVisible && !capsuleMode && !browsingFolder;
  useShelfDropSession({
    dropEnabled,
    itemsRef,
    targetsOpenRef,
    dropSession,
    rememberDropRoute,
    takeDropRoute,
    showToast,
    requestRecycle,
    setDragOver,
    setDropFolderId,
    setDropHintTarget,
    setDropProbe,
    setExternalGroupOverId,
    setExternalTrashOver,
    setOverTarget,
    setTargetsDragging,
    applyExternalOver,
    applyFolderOver,
    applyTargetOver,
    externalDropTargetValid,
    pointInTrash,
    resolveExternalDropTarget,
    deliverDropped,
    deliverFileUrlToFolder,
    deliverFileUrlToTarget,
    deliverImageUrlToFolder,
    deliverImageUrlToShelf,
    deliverImageUrlToTarget,
    deliverOperation,
    deliverOperationToFolder,
    deliverPathsToFolder,
    stageDropped,
    stageOperation,
  });

  const dropCueTarget = dropEnabled && dragOver && !dropFolderId ? dropHintTarget : null;

  return {
    dropBlocked,
    dropCueTarget,
    trashHitRect,
    overTargetId,
    targetsDragging,
    copyOnAddRef,
    groupsRef,
    showGroupBoardRef,
  };
}
