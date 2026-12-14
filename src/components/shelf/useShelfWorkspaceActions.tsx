/**
 * 暂存架的行级动作与清理链。
 *
 * 三组：
 * - 右键动作清单（打开/详情/复制文件/复制路径/移动/复制到/收藏/标签/关联/删除），
 *   可用性按「当前已加载条目」逐项判定，不按显示名猜；
 * 批量投递到最近目标：只投递引用模式的真实原文件，跳过数量要说出来；
 * - 拖出与清理：拖出后复核存在性、dry-run 预览 → 二次确认 → 真实清理。
 */
import { useCallback } from "react";
import type { Dispatch, SetStateAction } from "react";
import { Copy, Info, Link2, Star, Tag, Trash2 } from "lucide-react";

import type { ShelfDragOutResult, ShelfItem } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { useUiStore } from "../../store/useUiStore";
import { shelfCleanupFeedback } from "./shelfCleanupFeedback";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import {
  canCopyItem,
  canMoveItem,
  copyActionLabel,
  type CleanupPreview,
} from "./shelfWorkspaceText";

type UiState = ReturnType<typeof useUiStore.getState>;
type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;
type PageLike = { items: readonly ShelfItem[] };

export interface ShelfWorkspaceActionsDeps {
  dependencies: ShelfDependencies;
  showToast: UiState["showToast"];
  itemsRef: { current: ShelfItem[] };
  showGroupBoardRef: { current: boolean };
  groupPagesRef: { current: Record<string, PageLike> };
  nonePageRef: { current: PageLike };
  resolveLoadedShelfItems: (ids: readonly string[]) => ShelfItem[];
  selectedIds: string[];
  /** 当前可投递的子集（引用模式且有真实原路径）。 */
  deliverableSelected: ShelfItem[];
  openFileOp: (op: "move" | "copy", chosen: ShelfItem[]) => void;
  openDeleteConfirmForEntry: (ids: string[]) => void;
  copyFilesOf: (ids: string[]) => void;
  favoriteItems: (ids: readonly string[], favorite?: boolean) => void;
  setDetail: StoreState["setDetail"];
  setTagTargetIds: Dispatch<SetStateAction<string[] | null>>;
  setBatchLinkTargetIds: Dispatch<SetStateAction<string[] | null>>;
  verifyExists: StoreState["verifyExists"];
  cleanupBusy: boolean;
  runCleanup: StoreState["runCleanup"];
  retryShelfSync: StoreState["retryShelfSync"];
  cleanupPreviewInFlight: { current: boolean };
  cleanupSeq: { current: number };
  setCleanupPreviewBusy: Dispatch<SetStateAction<boolean>>;
  setCleanupPreview: Dispatch<SetStateAction<CleanupPreview | null>>;
  setConfirmCleanup: Dispatch<SetStateAction<boolean>>;
  closeCleanupPanel: () => void;
}

export function useShelfWorkspaceActions(input: ShelfWorkspaceActionsDeps) {
  const {
    dependencies,
    showToast,
    itemsRef,
    showGroupBoardRef,
    groupPagesRef,
    nonePageRef,
    resolveLoadedShelfItems,
    selectedIds,
    deliverableSelected,
    openFileOp,
    openDeleteConfirmForEntry,
    copyFilesOf,
    favoriteItems,
    setDetail,
    setTagTargetIds,
    setBatchLinkTargetIds,
    verifyExists,
    cleanupBusy,
    runCleanup,
    retryShelfSync,
    cleanupPreviewInFlight,
    cleanupSeq,
    setCleanupPreviewBusy,
    setCleanupPreview,
    setConfirmCleanup,
    closeCleanupPanel,
  } = input;

  const contextActionsFor = (ids: string[]) => {
    const chosen = itemsRef.current.filter((item) => ids.includes(item.id));
    // Open only the exact row behind a single-item menu, including board-only pages.
    const openTarget = ids.length === 1
      ? chosen[0] ?? (showGroupBoardRef.current
        ? [...Object.values(groupPagesRef.current), nonePageRef.current]
            .map((page) => page.items.find((item) => item.id === ids[0]))
            .find((item) => item !== undefined)
        : undefined)
      : undefined;
    const contextItems = resolveLoadedShelfItems(ids);
    const contextCopyable = contextItems.filter(canCopyItem);
    const movable = contextItems.some(canMoveItem);
    const allFavorite = contextItems.length > 0 && contextItems.every((item) => item.favorite);
    return [
      {
        key: "open",
        label: "打开",
        disabled: !openTarget,
        onSelect: () => {
          const first = openTarget;
          if (!first) return;
          dependencies.files
            .openItem(first.id)
            .catch((e) =>
              showToast(`打开暂存项失败：${errorMessage(e)}`, { kind: "error" }),
            );
        },
      },
      {
        key: "detail",
        label: "查看详情",
        icon: <Info size={13} aria-hidden="true" />,
        disabled: !openTarget,
        onSelect: () => openTarget && setDetail(openTarget.id),
      },
      {
        key: "copy-files",
        label: ids.length > 1 ? `复制文件（${contextCopyable.length} 项）` : "复制文件",
        icon: <Copy size={13} aria-hidden="true" />,
        disabled: contextCopyable.length === 0,
        onSelect: () => contextCopyable.length > 0 && copyFilesOf(contextCopyable.map((item) => item.id)),
      },
      {
        key: "copy-paths",
        label: "复制路径",
        disabled: contextItems.length === 0,
        onSelect: () => {
          if (contextItems.length === 0) return;
          dependencies.files
            .copyPaths(ids)
            .then(() => showToast("路径已复制", { kind: "success" }))
            .catch((e) => showToast(`复制路径失败：${errorMessage(e)}`, { kind: "error" }));
        },
      },
      {
        key: "move",
        label: "移动原文件到…",
        disabled: !movable,
        onSelect: () => openFileOp("move", contextItems),
      },
      {
        key: "copy-to",
        label: copyActionLabel(contextCopyable),
        disabled: contextCopyable.length === 0,
        onSelect: () => openFileOp("copy", contextItems),
      },
      {
        key: "favorite",
        label: allFavorite ? "取消收藏" : "收藏",
        icon: <Star size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0,
        onSelect: () => favoriteItems(contextItems.map((item) => item.id), !allFavorite),
      },
      {
        key: "tag",
        label: "添加标签…",
        icon: <Tag size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => setTagTargetIds([...ids]),
      },
      {
        key: "link",
        label: "关联项目或任务…",
        icon: <Link2 size={13} aria-hidden="true" />,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => setBatchLinkTargetIds([...ids]),
      },
      {
        key: "delete",
        label: ids.length > 1 ? `删除 ${ids.length} 项…` : "删除…",
        icon: <Trash2 size={13} aria-hidden="true" />,
        danger: true,
        disabled: contextItems.length === 0 || contextItems.length !== ids.length,
        onSelect: () => openDeleteConfirmForEntry(ids),
      },
    ];
  };

  /**
   * 批量投递到最近目标：只投递引用模式的真实原文件；托管副本与文本/链接不参与，
   * 并显式说明跳过数量，绝不把「没投递」说成成功。
   */
  const deliverSelectedTo = async (targetId: string) => {
    const chosen = deliverableSelected;
    if (chosen.length === 0) {
      showToast(
        "所选条目没有可投递的原文件（托管副本请用「导出副本到…」，文本/链接不能当文件复制）",
        { kind: "error" },
      );
      return;
    }
    const result = await dependencies.dropTargets.deliver(
      targetId,
      chosen.map((item) => item.original_path as string),
    );
    if (result.kind === "blocked") {
      showToast(result.reason, { kind: "error" });
      return;
    }
    if (result.kind === "error") {
      showToast(`投递失败：${result.message}`, { kind: "error" });
      return;
    }
    const { report, targetName } = result;
    const excluded = selectedIds.length - chosen.length;
    const parts = [`已投递 ${report.success} 项到「${targetName}」`];
    if (report.failed > 0) parts.push(`${report.failed} 项失败`);
    if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
    if (excluded > 0) parts.push(`${excluded} 项不适用（托管副本/文本/缺失）`);
    showToast(parts.join("，"), {
      kind: report.failed > 0 || report.partial > 0 || excluded > 0 ? "warning" : "success",
      action: {
        label: "打开目标",
        run: () => {
          void dependencies.dropTargets.openDirectory(targetId).catch(() => {});
        },
      },
    });
    // 目标配置为 move 时源文件已被搬走：立即复核存在状态，不留下伪「可用」。
    if (report.op === "move") {
      void verifyExists(chosen.map((item) => item.id));
    }
  };

  /** 选中多选时拖整个选择集；否则只拖当前卡片。 */
  const dragIdsFor = useCallback(
    (item: ShelfItem) =>
      selectedIds.includes(item.id) && selectedIds.length > 1
        ? selectedIds
        : [item.id],
    [selectedIds],
  );

  const onDragSettled = useCallback(
    (result: ShelfDragOutResult, ids: string[]) => {
      if (result.effect !== "move") return;
      // 目标应用按 Windows 默认把源文件搬走；条目保留，但原路径可能已失效。
      void verifyExists(ids);
      showToast(
        "文件已移动；暂存条目保留，原路径可能已失效，可重新定位或删除",
        { kind: "warning" },
      );
    },
    [showToast, verifyExists],
  );

  const onDragError = useCallback(
    (message: string) => showToast(message, { kind: "error" }),
    [showToast],
  );

  /** dry-run 预览：只读，不触发真实清理；关闭面板后迟到的结果直接丢弃。 */
  const previewCleanup = useCallback(async (): Promise<CleanupPreview | null> => {
    if (cleanupPreviewInFlight.current || cleanupBusy) return null;
    cleanupPreviewInFlight.current = true;
    const seq = ++cleanupSeq.current;
    setCleanupPreviewBusy(true);
    try {
      const { report } = await runCleanup(true, false);
      if (seq !== cleanupSeq.current) return null;
      const preview: CleanupPreview = {
        candidates: report.candidates,
        skipped_protected: report.skipped_protected,
        freed_bytes: report.freed_bytes,
      };
      setCleanupPreview(preview);
      return preview;
    } catch (e) {
      if (seq === cleanupSeq.current) {
        showToast(`清理预览失败：${errorMessage(e)}`, { kind: "error" });
      }
      return null;
    } finally {
      cleanupPreviewInFlight.current = false;
      setCleanupPreviewBusy(false);
    }
  }, [cleanupBusy, runCleanup, showToast]);

  const runCleanupPreview = () => {
    void previewCleanup();
  };

  /** 「立即清理过期」：先自动 dry-run 预览，再弹确认；确认前绝不执行真实清理。 */
  const askCleanupNow = async () => {
    const preview = await previewCleanup();
    if (!preview) return;
    if (preview.candidates === 0) {
      // 0 候选不是成功清理：不弹「确认清理」，也不发真实请求。
      showToast("没有需要清理的过期条目。", { kind: "info" });
      return;
    }
    setConfirmCleanup(true);
  };

  /** 二次确认后才执行真实清理；结果反馈与权威同步都由 Store 负责。 */
  const confirmCleanupNow = async () => {
    try {
      const result = await runCleanup(false, false);
      const feedback = shelfCleanupFeedback(result);
      showToast(feedback.message, {
        kind: feedback.kind,
        ...(!result.synced
          ? { action: { label: "重试同步", run: () => void retryShelfSync() } }
          : {}),
      });
      setCleanupPreview(null);
      // 有托管文件残留或列表未同步时保留面板，便于再次预览或重试同步。
      if (result.synced && result.report.failed_files === 0) closeCleanupPanel();
    } catch (e) {
      showToast(`清理失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setConfirmCleanup(false);
    }
  };

  /** 右栏详情对象：当前焦点条目（点卡片空白/键盘单选即更新），列表与多选保持原位。 */

  return {
    contextActionsFor,
    deliverSelectedTo,
    dragIdsFor,
    onDragSettled,
    onDragError,
    previewCleanup,
    runCleanupPreview,
    askCleanupNow,
    confirmCleanupNow,
  };
}
