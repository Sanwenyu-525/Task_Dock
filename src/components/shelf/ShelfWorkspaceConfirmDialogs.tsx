import { ConfirmDialog } from "../ui";
import { errorMessage } from "../../lib/errors";
import { formatBytes } from "../../lib/clipboardUi";
import type { GlobalSearchLocateIntent } from "../../store/useGlobalSearchStore";
import type { ShelfMutationResult } from "../../store/useShelfStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";
import type { CleanupPreview, PendingDelete } from "./shelfWorkspaceText";
import { protectedReason } from "./shelfWorkspaceText";
import type { ShelfDropRoutingDeps } from "./useShelfDropRouting";

type ShowToast = ShelfDropRoutingDeps["showToast"];
type ShelfStoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfWorkspaceConfirmDialogsProps {
  shelfStore: ShelfDependencies["store"];
  showToast: ShowToast;
  notifyShelfMutation: (result: ShelfMutationResult, action: "delete" | "clear") => void;

  confirmDelete: boolean;
  setConfirmDelete: (open: boolean) => void;
  pendingDelete: PendingDelete | null;
  setPendingDelete: (next: PendingDelete | null) => void;
  deletionBusy: boolean;
  trashItems: ShelfStoreState["trashItems"];
  undoTrash: (batchId: string) => Promise<void>;
  retryShelfSync: ShelfStoreState["retryShelfSync"];

  confirmClear: boolean;
  setConfirmClear: (open: boolean) => void;

  confirmCleanup: boolean;
  setConfirmCleanup: (open: boolean) => void;
  cleanupPreview: CleanupPreview | null;
  cleanupBusy: boolean;
  confirmCleanupNow: () => Promise<void>;
}

/**
 * 暂存架破坏性/离开确认：删除、清空、清理过期条目与目标管理未保存表单的定位确认。
 */
export function ShelfWorkspaceConfirmDialogs({
  shelfStore,
  showToast,
  notifyShelfMutation,
  confirmDelete,
  setConfirmDelete,
  pendingDelete,
  setPendingDelete,
  deletionBusy,
  trashItems,
  undoTrash,
  retryShelfSync,
  confirmClear,
  setConfirmClear,
  confirmCleanup,
  setConfirmCleanup,
  cleanupPreview,
  cleanupBusy,
  confirmCleanupNow,
}: ShelfWorkspaceConfirmDialogsProps) {
  return (
    <>
      {/* 删除确认（含受保护条目提示） */}
      <ConfirmDialog
        open={confirmDelete}
        title={
          pendingDelete?.includeProtected
            ? "删除受保护的条目？"
            : `删除 ${pendingDelete?.ids.length ?? 0} 个条目？`
        }
        detail={
          pendingDelete?.includeProtected
            ? `所选条目${protectedReason(
                pendingDelete.hasFlags,
                pendingDelete.hasScene,
              )}，需要你确认后才会一并删除。${
                pendingDelete.hasScene ? "删除后对应场景会失去这些文件引用。" : ""
              }删除会移入暂存回收站，可立即撤销；引用的原文件不受影响。`
            : `收藏、置顶与被场景引用的条目会被跳过并保留。${
                pendingDelete && (pendingDelete.hasFlags || pendingDelete.hasScene)
                  ? `（本次所选${protectedReason(pendingDelete.hasFlags, pendingDelete.hasScene)}）`
                  : ""
              }删除会移入暂存回收站，7 天内可撤销；引用模式的原文件不受影响。`
        }
        confirmLabel="删除"
        danger
        busy={deletionBusy}
        onConfirm={() => {
          const target = pendingDelete;
          if (!target) return;
          void (async () => {
            try {
              const result = await trashItems(target.ids, target.includeProtected);
              const { report } = result;
              if (report.removed > 0) {
                showToast(
                  `已移除 ${report.removed} 项${
                    report.skipped_protected > 0
                      ? `，${report.skipped_protected} 项受保护已保留`
                      : ""
                  } · 可撤销`,
                  {
                    kind: report.skipped_protected > 0 ? "warning" : "success",
                    action: {
                      label: "撤销",
                      run: () => void undoTrash(report.batch_id),
                    },
                  },
                );
              } else if (report.skipped_protected > 0) {
                showToast(`${report.skipped_protected} 项受保护，未删除`, {
                  kind: "warning",
                });
              } else {
                showToast("没有可删除的条目", { kind: "info" });
              }
              if (!result.synced) {
                showToast("删除已执行，但列表同步失败；可稍后重试同步", {
                  kind: "warning",
                  action: { label: "重试同步", run: () => void retryShelfSync() },
                });
              }
            } catch (e) {
              showToast(`删除暂存项失败：${errorMessage(e)}`, { kind: "error" });
            } finally {
              setConfirmDelete(false);
              setPendingDelete(null);
            }
          })();
        }}
        onCancel={() => {
          setConfirmDelete(false);
          setPendingDelete(null);
        }}
      />

      {/* 清空确认 */}
      <ConfirmDialog
        open={confirmClear}
        title="清空暂存架？"
        detail="删除全部未收藏、未置顶、未被场景引用的条目（收藏、置顶与场景引用条目保留）。清空不会进入暂存回收站，无法撤销；托管副本会立即删除，引用的原文件不受影响。如需可撤销，请改用选择后「删除」。"
        confirmLabel="清空"
        danger
        busy={deletionBusy}
        onConfirm={() => {
          void (async () => {
            try {
              const result = await shelfStore.getState().clearShelf(false);
              notifyShelfMutation(result, "clear");
            } catch (e) {
              showToast(`清空暂存架失败：${errorMessage(e)}`, { kind: "error" });
            } finally {
              setConfirmClear(false);
            }
          })();
        }}
        onCancel={() => setConfirmClear(false)}
      />

      {/* 过期清理确认：dry-run 只做预览；确认后才执行真实清理。
          预览与执行之间可能有时间差，最终以后端执行报告为准。 */}
      <ConfirmDialog
        open={confirmCleanup}
        title="清理过期条目？"
        detail={
          cleanupPreview
            ? `预计清理 ${cleanupPreview.candidates} 项，释放约 ${formatBytes(cleanupPreview.freed_bytes)} 托管空间。${
                cleanupPreview.skipped_protected > 0
                  ? `另有 ${cleanupPreview.skipped_protected} 项因收藏、置顶或场景引用而保留。`
                  : ""
              }只会删除 Task Dock 托管的副本与暂存记录，不会删除你的原始文件；收藏、置顶及被场景引用的条目默认保留。实际结果以执行后报告为准。`
            : undefined
        }
        confirmLabel="确认清理"
        danger
        busy={cleanupBusy}
        onConfirm={() => void confirmCleanupNow()}
        onCancel={() => {
          if (cleanupBusy) return;
          setConfirmCleanup(false);
        }}
      />
    </>
  );
}

export interface ShelfWorkspaceLocateConfirmProps {
  locateConfirm: boolean;
  setLocateConfirm: (open: boolean) => void;
  locatePending: GlobalSearchLocateIntent | null;
  setLocatePending: (intent: GlobalSearchLocateIntent | null) => void;
  setTargetsOpen: (open: boolean) => void;
  setTargetsDirty: (dirty: boolean) => void;
  runLocate: (intent: GlobalSearchLocateIntent) => Promise<void>;
}

/** 外部定位（胶囊最近暂存/全局搜索）遇到目标管理未保存表单时的离开确认。 */
export function ShelfWorkspaceLocateConfirm({
  locateConfirm,
  setLocateConfirm,
  locatePending,
  setLocatePending,
  setTargetsOpen,
  setTargetsDirty,
  runLocate,
}: ShelfWorkspaceLocateConfirmProps) {
  return (
    /* 外部定位（胶囊最近暂存/全局搜索）遇到目标管理未保存表单：
       确认后才离开；取消只丢定位意图，保留编辑内容。 */
    <ConfirmDialog
      open={locateConfirm}
      title="放弃未保存的目标修改并查看文件？"
      detail="投递目标管理中还有未保存的修改。继续会放弃这些输入，返回文件暂存架并定位到该条目。"
      confirmLabel="放弃并定位"
      danger
      onConfirm={() => {
        const intent = locatePending;
        setLocateConfirm(false);
        setLocatePending(null);
        setTargetsOpen(false);
        setTargetsDirty(false);
        if (intent) void runLocate(intent);
      }}
      onCancel={() => {
        setLocateConfirm(false);
        setLocatePending(null);
      }}
    />
  );
}