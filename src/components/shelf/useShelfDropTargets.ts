/**
 * 暂存架拖入的「落点解析」：坐标 → 该不该高亮、该投给谁。
 *
 * 外部拖入的命中顺序在 `resolveExternalDropTarget` 里：垃圾桶 → 文件夹卡片 →
 * 投递目标卡 → 分区头 → 整页空白（默认分区）。`applyExternalOver` 只做视觉：
 * 与提交共用同一解析结果，但高亮本身不参与命中，避免「亮着却投不进去」。
 * 分区在拖拽中途被删时用 `externalDropTargetValid` 判定失效并明确拒绝，
 * 不静默回退默认分区。
 */
import { useCallback, useRef, useState } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import { dropTargetAt, type DropPoint } from "../../lib/fileDrop";
import type { ShelfState } from "../../store/useShelfStore";
import { DEFAULT_SHELF_GROUP_ID, UNGROUPED_BOARD_ID } from "./shelfWorkspaceConstants";
import type { ShelfExternalDropTarget } from "./useShelfDropRouting";

export interface ShelfDropTargetsDeps {
  itemsRef: { current: ShelfItem[] };
  dropTargetsRef: { current: { id: string }[] };
  trashHitRef: { current: HTMLDivElement | null };
  groupsRef: { current: ShelfState["groups"] };
  filterRef: { current: ShelfState["filter"] };
  setDropHintTarget: (value: string | null) => void;
  setDropFolderId: (value: string | null) => void;
  setExternalGroupOverId: (value: string | null) => void;
  /** 看板可见性镜像（异步回调读最新值）。 */
  showGroupBoardRef: { current: boolean };
  /** 目标管理视图可见性镜像。 */
  targetsOpenRef: { current: boolean };
}

export function useShelfDropTargets(input: ShelfDropTargetsDeps) {
  const {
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
  } = input;
  /** 目标管理视图里的卡片悬停高亮（投递落点），与整页暂存高亮互斥。 */
  const [overTargetId, setOverTargetId] = useState<string | null>(null);
  const overTargetRef = useRef<string | null>(null);
  const setOverTarget = useCallback((id: string | null) => {
    // over 是高频事件：只在实际换卡时触发渲染
    if (overTargetRef.current === id) return;
    overTargetRef.current = id;
    setOverTargetId(id);
  }, []);
  /** 目标管理视图内是否正有拖入会话：驱动「松手即投递/暂存」提示条。 */
  const [targetsDragging, setTargetsDragging] = useState(false);

  /** 只命中「当前配置仍存在的目标卡片」；刚被删除的入口不接收投递。 */
  const hitTarget = useCallback((point: DropPoint): string | null => {
    const id = dropTargetAt(point);
    if (!id) return null;
    return dropTargetsRef.current.some((t) => t.id === id) ? id : null;
  }, []);

  /** 悬停高亮的唯一入口：每次都用当前坐标重新命中，卡片与轻量提示互斥。 */
  const applyTargetOver = useCallback(
    (point: DropPoint | null) => {
      if (!point || !targetsOpenRef.current) {
        setOverTarget(null);
        return;
      }
      setOverTarget(hitTarget(point));
    },
    [hitTarget, setOverTarget],
  );

  /**
   * 文件夹条目本身也是落点：卡片带 `data-shelf-folder`（值 = 条目 id）。
   * 只接受真实存在、带原路径的文件夹引用；失效/托管/文本类一律不认。
   */
  const hitFolder = useCallback((point: DropPoint): ShelfItem | null => {
    const id = dropTargetAt(point, "data-shelf-folder");
    if (!id) return null;
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item || item.kind !== "folder" || !item.original_path) return null;
    if (item.exists_state === "missing") return null;
    return item;
  }, []);

  /** 文件夹卡片的悬停高亮：与轻量落点提示互斥，一次只给一个落点形态。 */
  const applyFolderOver = useCallback(
    (point: DropPoint | null) => {
      if (!point || targetsOpenRef.current) {
        setDropFolderId(null);
        return;
      }
      setDropFolderId(hitFolder(point)?.id ?? null);
    },
    [hitFolder],
  );


  /**
   * 通用拖入载荷路由（原生桥通道）：与路径通道同一套命中——
   * 垃圾桶 → 文件夹卡片 → 投递目标（仅目标视图）→ 可见分区；
   * 分区广播的本地路径/虚拟内容/网页图片分别写入同一 groupId，不默认落根。
   */
  const pointInTrash = useCallback((point: DropPoint | null) => {
    if (!point) return false;
    const rect = trashHitRef.current?.getBoundingClientRect();
    // 未布局/隐藏（宽高为 0）时不能把左上角 (0,0) 当成垃圾桶命中。
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    // 命中区比图标外扩 10px（只影响命中与高亮，不改变工具栏布局）。
    const pad = 10;
    return (
      point.x >= rect.left - pad &&
      point.x <= rect.right + pad &&
      point.y >= rect.top - pad &&
      point.y <= rect.bottom + pad
    );
  }, [trashHitRef]);

  /** 垃圾桶外扩容差后的矩形（Alt 内部拖动共用同一命中口径）。 */
  const trashHitRect = useCallback((): DOMRect | null => {
    const rect = trashHitRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const pad = 10;
    return new DOMRect(
      rect.left - pad,
      rect.top - pad,
      rect.width + pad * 2,
      rect.height + pad * 2,
    );
  }, []);

  /**
   * 默认暂存目标：看板可见时是 `shelf-default`，单分区筛选时跟随当前筛选，
   * `none` 才是未分组。绝不把 `all` 当成一个真实分区 ID 传给后端。
   */
  const defaultGroupTarget = useCallback((): Extract<ShelfExternalDropTarget, { kind: "group" }> => {
    const current = filterRef.current.group_id;
    if (current === "none") {
      return {
        kind: "group",
        groupId: "none",
        boardId: UNGROUPED_BOARD_ID,
        label: "未分组",
        via: "filter",
      };
    }
    if (current !== "all") {
      const group = groupsRef.current.find((g) => g.id === current);
      if (group) {
        return {
          kind: "group",
          groupId: group.id,
          boardId: group.id,
          label: group.name,
          via: "filter",
        };
      }
    }
    const fallback = groupsRef.current.find((g) => g.id === DEFAULT_SHELF_GROUP_ID);
    return {
      kind: "group",
      groupId: DEFAULT_SHELF_GROUP_ID,
      boardId: DEFAULT_SHELF_GROUP_ID,
      label: fallback?.name ?? "默认暂存",
      via: "default",
    };
  }, []);

  /**
   * 外部拖入的唯一落点解析（优先级与视觉提示共用，不各写一套）：
   * 垃圾桶 → 文件夹卡片 → 投递目标（仅目标视图）→ 可见分区 → 当前筛选/默认暂存。
   * 命中已失效的分区元素时明确 reject，绝不静默回退默认分区。
   */
  const resolveExternalDropTarget = useCallback(
    (point: DropPoint | null): ShelfExternalDropTarget => {
      if (point && pointInTrash(point)) return { kind: "trash" };
      const folder = point ? hitFolder(point) : null;
      if (folder) return { kind: "folder", folderId: folder.id };
      if (targetsOpenRef.current) {
        const targetId = point ? hitTarget(point) : null;
        if (targetId) return { kind: "target", targetId };
        return defaultGroupTarget();
      }
      if (point) {
        const boardId = dropTargetAt(point, "data-shelf-group-id");
        if (boardId) {
          if (boardId === UNGROUPED_BOARD_ID) {
            if (!showGroupBoardRef.current) {
              return { kind: "reject", reason: "目标分区域已不存在，未暂存任何内容" };
            }
            return {
              kind: "group",
              groupId: "none",
              boardId: UNGROUPED_BOARD_ID,
              label: "未分组",
              via: "hit",
            };
          }
          const group = groupsRef.current.find((g) => g.id === boardId);
          if (!group) {
            return { kind: "reject", reason: "目标分区已不存在，未暂存任何内容" };
          }
          return {
            kind: "group",
            groupId: group.id,
            boardId: group.id,
            label: group.name,
            via: "hit",
          };
        }
      }
      return defaultGroupTarget();
    },
    [defaultGroupTarget, hitFolder, hitTarget, pointInTrash],
  );

  /**
   * 提交前复核快照：目标目录/分区可能已被删除或筛掉。
   * `via=default` 允许分区列表尚未加载的场景（此时后端仍解析默认分区）。
   */
  const externalDropTargetValid = useCallback((target: ShelfExternalDropTarget): boolean => {
    switch (target.kind) {
      case "trash":
        return true;
      case "folder": {
        const folder = itemsRef.current.find((item) => item.id === target.folderId);
        return Boolean(
          folder && folder.kind === "folder" && folder.original_path && folder.exists_state !== "missing",
        );
      }
      case "target":
        return dropTargetsRef.current.some((t) => t.id === target.targetId);
      case "group": {
        // 「未分组」是 SQL NULL 的虚拟区域，永远存在；其余分区必须仍在列表里。
        if (target.groupId === "none") return true;
        if (target.via === "default") return true;
        return groupsRef.current.some((g) => g.id === target.groupId);
      }
      case "reject":
        return false;
    }
    return false;
  }, []);
  /** 外部拖入高亮与提交使用同一个落点解析，但视觉层不参与命中。 */
  const applyExternalOver = useCallback(
    (point: DropPoint | null) => {
      if (targetsOpenRef.current) {
        setExternalGroupOverId(null);
        setDropHintTarget(null);
        return;
      }
      const target = resolveExternalDropTarget(point);
      if (target.kind === "group") {
        // via=filter 时看板不可见；由文件内容区显示真实落点。
        setExternalGroupOverId(showGroupBoardRef.current ? target.boardId : null);
        setDropHintTarget(target.label);
        return;
      }
      setExternalGroupOverId(null);
      setDropHintTarget(null);
    },
    [resolveExternalDropTarget],
  );

  return {
    overTargetId,
    targetsDragging,
    setTargetsDragging,
    setOverTarget,
    hitTarget,
    applyTargetOver,
    hitFolder,
    applyFolderOver,
    pointInTrash,
    trashHitRect,
    defaultGroupTarget,
    resolveExternalDropTarget,
    externalDropTargetValid,
    applyExternalOver,
  };
}

export type ShelfDropTargets = ReturnType<typeof useShelfDropTargets>;
