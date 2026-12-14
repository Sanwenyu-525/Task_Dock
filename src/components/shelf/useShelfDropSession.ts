/**
 * 暂存架拖入的「会话层」：一次原生拖入怎么被接住、怎么被分派。
 *
 * `routeDropPayload` 决定内容去哪：垃圾桶预约 → 文件夹卡片 → 目标卡片 →
 * 分区/整页暂存 → 明确拒绝；`useEffect` 负责在 `lib/fileDrop` 里注册消费者，
 * 并把 enter / over / leave / drop / probe / accepted / payload 七个回调翻译成
 * 上面的分派动作。一次会话只执行一个动作：drop 之后重复或迟到的 drop 不再动手。
 *
 * 落点在 `useShelfDropTargets`，放置动作在 `useShelfDropDelivery`，
 * 本层只做「按顺序判断 + 调用它们 + 收尾清状态」。
 */
import { useCallback, useEffect } from "react";
import type { ShelfItem } from "../../lib/contracts/models";
import {
  discardOperation,
  registerFileDropConsumer,
  type DropPayloadMeta,
  type DropPoint,
} from "../../lib/fileDrop";
import { fileUrlOf, imageUrlOf } from "../../lib/dragPayload";
import { canDropToDirectory, payloadCount, type DragPayloadView, type DragProbe } from "../../lib/dragPayload";
import type { ToastAction, ToastKind } from "../../store/useUiStore";
import type { ShelfDropDelivery } from "./useShelfDropDelivery";
import type { ShelfDropTargets } from "./useShelfDropTargets";
import type { ShelfExternalDropTarget } from "./useShelfDropRouting";

type ShowToast = (
  msg: string | null,
  opts?: { kind?: ToastKind; action?: ToastAction; code?: string; detail?: string },
) => void;

export interface ShelfDropSessionDeps {
  dropEnabled: boolean;
  itemsRef: { current: ShelfItem[] };
  targetsOpenRef: { current: boolean };
  dropSession: { current: { active: boolean; handled: boolean } };
  rememberDropRoute: (operationId: string, target: ShelfExternalDropTarget) => void;
  takeDropRoute: (operationId: string) => ShelfExternalDropTarget | null;
  showToast: ShowToast;
  requestRecycle: (paths: string[]) => Promise<void>;
  setDragOver: (value: boolean) => void;
  setDropFolderId: (value: string | null) => void;
  setDropHintTarget: (value: string | null) => void;
  setDropProbe: (value: DragProbe | null) => void;
  setExternalGroupOverId: (value: string | null) => void;
  setExternalTrashOver: (value: boolean) => void;
  setOverTarget: ShelfDropTargets["setOverTarget"];
  setTargetsDragging: ShelfDropTargets["setTargetsDragging"];
  applyExternalOver: ShelfDropTargets["applyExternalOver"];
  applyFolderOver: ShelfDropTargets["applyFolderOver"];
  applyTargetOver: ShelfDropTargets["applyTargetOver"];
  externalDropTargetValid: ShelfDropTargets["externalDropTargetValid"];
  pointInTrash: ShelfDropTargets["pointInTrash"];
  resolveExternalDropTarget: ShelfDropTargets["resolveExternalDropTarget"];
  deliverDropped: ShelfDropDelivery["deliverDropped"];
  deliverFileUrlToFolder: ShelfDropDelivery["deliverFileUrlToFolder"];
  deliverFileUrlToTarget: ShelfDropDelivery["deliverFileUrlToTarget"];
  deliverImageUrlToFolder: ShelfDropDelivery["deliverImageUrlToFolder"];
  deliverImageUrlToShelf: ShelfDropDelivery["deliverImageUrlToShelf"];
  deliverImageUrlToTarget: ShelfDropDelivery["deliverImageUrlToTarget"];
  deliverOperation: ShelfDropDelivery["deliverOperation"];
  deliverOperationToFolder: ShelfDropDelivery["deliverOperationToFolder"];
  deliverPathsToFolder: ShelfDropDelivery["deliverPathsToFolder"];
  stageDropped: ShelfDropDelivery["stageDropped"];
  stageOperation: ShelfDropDelivery["stageOperation"];
}

export function useShelfDropSession(input: ShelfDropSessionDeps): void {
  const {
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
  } = input;

  const routeDropPayload = useCallback(
    (
      payload: DragPayloadView,
      point: DropPoint | null,
      meta: DropPayloadMeta,
      snapshot: ShelfExternalDropTarget | null = null,
    ) => {
      // 优先消费进入会话时拍下的落点；缺失快照时才用本次坐标重新解析。
      const target = snapshot ?? resolveExternalDropTarget(point);
      const rejectDrop = (message: string, reason: string) => {
        showToast(message, { kind: "warning" });
        void discardOperation(meta.operationId, reason);
      };
      if (target.kind === "reject") {
        rejectDrop(target.reason, "drop-target-rejected");
        return;
      }
      // 快照在提交前复核：目录/分区被删除时明确拒绝，不悄悄换落点。
      if (!externalDropTargetValid(target)) {
        rejectDrop("落点已失效（目标目录或分区可能已被删除），未暂存任何内容", "drop-target-stale");
        return;
      }
      // 垃圾桶优先于投递目标与暂存：一次拖入只执行删除，绝不「删完又暂存」。
      if (target.kind === "trash") {
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "trash-delegated");
          void requestRecycle(payload.paths);
          return;
        }
        // 链接/文本/虚拟内容没有可安全删除的本地原文件：明确拒绝，不留孤立副本。
        showToast(
          "垃圾桶只接受真实本地文件；链接、文本与虚拟内容不会删除任何文件",
          { kind: "warning" },
        );
        void discardOperation(meta.operationId, "trash-unsupported-kind");
        return;
      }
      // 未识别内容先按后端原因拒绝：它既不能投递也不能放进文件夹，提示不能被
      // 「不能放进文件夹」这种针对链接/文本的文案覆盖。
      if (payload.kind === "unsupported") {
        // 后端原因是已脱敏的人读说明（只有格式名/计数）；有就展示具体原因。
        showToast(
          payload.reason.trim() || "无法识别拖入内容，未暂存任何东西",
          { kind: "error" },
        );
        void discardOperation(meta.operationId, "unsupported");
        return;
      }
      // 文件夹卡片（列表内的真实目录）同样是一个落点：命中即复制进该目录，
      // 不再走「暂存到暂存架根」。与目标卡片一样，链接/文本不隐式生成文件。
      if (target.kind === "folder") {
        const folder = itemsRef.current.find((item) => item.id === target.folderId) ?? null;
        if (!folder) {
          rejectDrop("目标文件夹已失效，未暂存任何内容", "folder-stale");
          return;
        }
        // 网页图片：浏览器多数只给 HTML/URL（CDN 地址常无扩展名，如 ChatGPT 生成图），
        // 没有本地文件；拖到文件夹卡片视为明确的保存意图，由后端下载一次并落盘。
        const imageUrl = imageUrlOf(payload);
        if (imageUrl) {
          void discardOperation(meta.operationId, "folder-image-url");
          void deliverImageUrlToFolder(folder, imageUrl);
          return;
        }
        // 明确带文件后缀的链接（pdf/zip/docx…）：下载后落盘，不写成 .url/.txt。
        const fileUrl = fileUrlOf(payload);
        if (fileUrl) {
          void discardOperation(meta.operationId, "folder-file-url");
          void deliverFileUrlToFolder(folder, fileUrl);
          return;
        }
        if (!canDropToDirectory(payload)) {
          showToast("此内容不能放进文件夹；链接与文本不会自动生成文件", { kind: "warning" });
          void discardOperation(meta.operationId, "folder-kind-rejected");
          return;
        }
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "folder-delegated");
          void deliverPathsToFolder(folder, payload.paths);
          return;
        }
        void deliverOperationToFolder(folder, meta.operationId);
        return;
      }
      if (target.kind === "target") {
        const targetId = target.targetId;
        // 网页图片同样可以投递：浏览器只给 HTML/URL，后端下载一次再写入目标目录。
        const targetImageUrl = imageUrlOf(payload);
        if (targetImageUrl) {
          void discardOperation(meta.operationId, "directory-image-url");
          void deliverImageUrlToTarget(targetId, targetImageUrl);
          return;
        }
        const targetFileUrl = fileUrlOf(payload);
        if (targetFileUrl) {
          void discardOperation(meta.operationId, "directory-file-url");
          void deliverFileUrlToTarget(targetId, targetFileUrl);
          return;
        }
        if (!canDropToDirectory(payload)) {
          // 链接/文本绝不隐式写成文件，也不留下无主暂存副本。
          showToast("此内容不能直接投递到文件夹；松手不会写入任何目录", { kind: "warning" });
          void discardOperation(meta.operationId, "directory-kind-rejected");
          return;
        }
        if (payload.kind === "local-files") {
          void discardOperation(meta.operationId, "local-files-delegated");
          void deliverDropped(targetId, payload.paths);
          return;
        }
        void deliverOperation(targetId, meta.operationId, payloadCount(payload));
        return;
      }
      // 分区落点：路径交给 addPaths 的直接分区参数；虚拟内容只提交 operationId；
      // 网页图片下载为受管原图后写入同一分区，不能退化成链接。
      const groupId = target.groupId;
      if (payload.kind === "local-files") {
        void discardOperation(meta.operationId, "local-files-delegated");
        stageDropped(payload.paths, groupId);
        return;
      }
      const shelfImageUrl = imageUrlOf(payload);
      if (shelfImageUrl) {
        void discardOperation(meta.operationId, "shelf-image-url");
        void deliverImageUrlToShelf(shelfImageUrl, groupId);
        return;
      }
      stageOperation(meta.operationId, groupId);
    },
    [deliverDropped, deliverFileUrlToFolder, deliverFileUrlToTarget, deliverImageUrlToFolder, deliverImageUrlToTarget, deliverImageUrlToShelf, deliverOperation, deliverOperationToFolder, deliverPathsToFolder, externalDropTargetValid, requestRecycle, resolveExternalDropTarget, showToast, stageDropped, stageOperation],
  );

  useEffect(() => {
    // 胶囊模式下本页被整体隐藏（dock-app inert），极简/紧凑模式下完整面板
    // 同样只是 CSS 隐藏；两种隐藏态都绝不能抢拖入事件——否则拖到可见界面上的
    // 文件会被悄悄塞进隐藏的暂存架。
    // 目标管理视图也是本消费者的落点范围：按松手坐标路由——命中目标卡片
    // 投递到真实目录，未命中仍按暂存处理（一次拖入只执行其中一个动作）。
    if (!dropEnabled) return;
    return registerFileDropConsumer({
      id: "shelf-workspace",
      // 低于胶囊投递卡片：胶囊展开时投递优先，其余情况由暂存架接收
      priority: 10,
      claim: () => true,
      onEnter: (point) => {
        dropSession.current = { active: true, handled: false };
        setOverTarget(null);
        setExternalTrashOver(false);
        // 目标管理视图不给整页提示：落点提示由视图内提示条与卡片高亮承担。
        if (!targetsOpenRef.current) {
          setDragOver(true);
          // Windows 只在鼠标移动时补 over：进入瞬间就命中一次文件夹/分区。
          applyFolderOver(point);
          applyExternalOver(point);
        } else {
          setTargetsDragging(true);
          setDropHintTarget(null);
          setExternalGroupOverId(null);
        }
      },
      onOver: (point) => {
        const session = dropSession.current;
        if (!session.active) {
          // enter 时未认领（例如目标列表刚加载完）允许在 over 阶段补开一次；
          // 已经 drop 过的会话不再接迟到 over，避免重复高亮。
          if (session.handled) return;
          dropSession.current = { active: true, handled: false };
        }
        // 垃圾桶是独立落点：命中时只高亮垃圾桶，不再显示分区/目标卡片提示。
        const inTrash = pointInTrash(point);
        setExternalTrashOver(inTrash);
        if (inTrash) {
          setTargetsDragging(false);
          setOverTarget(null);
          setDropFolderId(null);
          setExternalGroupOverId(null);
          setDropHintTarget(null);
          setDragOver(!targetsOpenRef.current);
          return;
        }
        if (targetsOpenRef.current) {
          setTargetsDragging(true);
          applyTargetOver(point);
          setDropFolderId(null);
          setExternalGroupOverId(null);
          setDropHintTarget(null);
          setDragOver(false);
        } else {
          setDragOver(true);
          applyFolderOver(point);
          applyExternalOver(point);
        }
      },
      onLeave: () => {
        dropSession.current = { active: false, handled: false };
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setDropProbe(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
      },
      onDrop: (paths, point) => {
        const session = dropSession.current;
        // 先清高亮：无论后续是否执行，松手后都不能留下提示或卡片高亮。
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setDropProbe(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
        // 一次会话只执行一个动作：重复 drop 与 leave 后的迟到 drop 不得再操作文件。
        if (!session.active || session.handled) return;
        session.handled = true;
        session.active = false;
        // 系统未给出路径：静默复位，不调用 addPaths，也不报「已暂存」。
        // （用户拖入的空/相对路径由 store 预检拦截并计入失败，走 reportAdd 明确提示。）
        if (paths.length === 0) return;
        // 松手瞬间重新解析落点（拖拽中分区/筛选可能变化），与视觉提示同一函数。
        const target = resolveExternalDropTarget(point);
        if (target.kind === "reject") {
          showToast(target.reason, { kind: "warning" });
          return;
        }
        // 垃圾桶优先：命中即删除，绝不再暂存同一批文件。
        if (target.kind === "trash") {
          void requestRecycle(paths);
          return;
        }
        // 文件夹卡片：松手坐标重新命中（over 缓存可能过期），命中即复制进该目录。
        if (target.kind === "folder") {
          const folder = itemsRef.current.find((item) => item.id === target.folderId) ?? null;
          if (!folder) {
            showToast("目标文件夹已失效，未暂存任何内容", { kind: "warning" });
            return;
          }
          void deliverPathsToFolder(folder, paths);
          return;
        }
        if (target.kind === "target") {
          // 用松手瞬间的坐标重新命中：over 缓存可能已经过期（悬停 A 后快速移到
          // B 直接松手，不会再收到 over）。无坐标无法命中卡片，退回暂存动作。
          void deliverDropped(target.targetId, paths);
          return;
        }
        stageDropped(paths, target.groupId);
      },
      // 类型探测只更新提示与卡片可用形态，不参与命中。
      onProbe: (next) => {
        setDropProbe(next);
      },
      // 松手已受理、内容仍在后端读取：先拍下落点快照，等载荷到达只消费这一份，
      // 不再用迟到坐标命中「新 DOM」。
      onAccepted: (_probe, point, meta) => {
        dropSession.current = { active: false, handled: true };
        rememberDropRoute(meta.operationId, resolveExternalDropTarget(point));
        setDragOver(false);
        setTargetsDragging(false);
        setOverTarget(null);
        setExternalTrashOver(false);
        setDropFolderId(null);
        setExternalGroupOverId(null);
        setDropHintTarget(null);
      },
      onPayload: (payload, point, meta) => {
        setDropProbe(null);
        setExternalTrashOver(false);
        routeDropPayload(payload, point, meta, takeDropRoute(meta.operationId));
      },
    });
  }, [
    dropEnabled,
    applyExternalOver,
    applyFolderOver,
    applyTargetOver,
    deliverDropped,
    deliverPathsToFolder,
    pointInTrash,
    rememberDropRoute,
    requestRecycle,
    resolveExternalDropTarget,
    routeDropPayload,
    setOverTarget,
    stageDropped,
    takeDropRoute,
    showToast,
  ]);
}
