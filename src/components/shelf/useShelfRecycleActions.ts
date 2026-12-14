/**
 * 暂存架的回收站三件事：进回收站、撤销软删除、复制灯箱里的图片文件。
 *
 * 统一走 `dependencies.files` 的执行层，回执只用一条 toast 概括（成功/跳过/失败
 * 分别计数），失败不抛出到渲染层；撤销后若列表同步失败，另挂一条可重试的提示。
 */
import type { Dispatch, SetStateAction } from "react";

import { errorMessage } from "../../lib/errors";
import type { ShelfItem, ShelfRecyclePreview } from "../../lib/contracts/models";
import { useUiStore } from "../../store/useUiStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";

type UiState = ReturnType<typeof useUiStore.getState>;
type StoreState = ReturnType<ShelfDependencies["store"]["getState"]>;

export interface ShelfRecycleActionsDeps {
  selectedIdsRef: { current: string[] };
  /** 由选择层提供的删除确认入口（含受保护条目的显式放行）。 */
  openDeleteConfirm: (ids: string[], includeProtected?: boolean) => void;
  showToast: UiState["showToast"];
  pendingRecycle: { paths: string[]; preview: ShelfRecyclePreview | null } | null;
  recycleBusy: boolean;
  setRecycleBusy: Dispatch<SetStateAction<boolean>>;
  setPendingRecycle: Dispatch<
    SetStateAction<{ paths: string[]; preview: ShelfRecyclePreview | null } | null>
  >;
  dependencies: ShelfDependencies;
  restoreTrash: StoreState["restoreTrash"];
  retryShelfSync: StoreState["retryShelfSync"];
}

export function useShelfRecycleActions(input: ShelfRecycleActionsDeps) {
  const {
    selectedIdsRef,
    openDeleteConfirm,
    showToast,
    pendingRecycle,
    recycleBusy,
    setRecycleBusy,
    setPendingRecycle,
    dependencies,
    restoreTrash,
    retryShelfSync,
  } = input;

  const onTrashClick = () => {
    if (selectedIdsRef.current.length > 0) {
      openDeleteConfirm(selectedIdsRef.current, false);
      return;
    }
    showToast(
      "先选中条目再点垃圾桶；也可以按住 Alt 把条目拖到这里，或把资源管理器文件直接拖进来",
      { kind: "info" },
    );
  };

  const confirmRecycle = async () => {
    const pending = pendingRecycle;
    if (!pending?.preview || recycleBusy) return;
    const expected = pending.preview.entries
      .filter((entry) => entry.status === "ready")
      .map((entry) => ({
        path: entry.path,
        is_dir: entry.is_dir,
        byte_size: entry.byte_size,
        modified_ms: entry.modified_ms,
      }));
    setRecycleBusy(true);
    try {
      const report = await dependencies.files.recycleExecute(pending.paths, expected);
      const parts = [`已移入回收站 ${report.deleted} 项`];
      if (report.skipped > 0) parts.push(`${report.skipped} 项跳过`);
      if (report.failed > 0) parts.push(`${report.failed} 项失败`);
      const problem = report.entries.find((entry) => entry.status !== "ok");
      showToast(
        `${parts.join("，")}${
          problem ? `：${problem.name} — ${problem.reason ?? "未知原因"}` : "，可在 Windows 回收站恢复"
        }`,
        { kind: report.failed > 0 || report.skipped > 0 ? "warning" : "success" },
      );
      setPendingRecycle(null);
    } catch (e) {
      showToast(`移到回收站失败：${errorMessage(e)}`, { kind: "error" });
    } finally {
      setRecycleBusy(false);
    }
  };

  /** 撤销软删除：按批次恢复条目、标签与项目/任务关联，再走权威列表同步。 */
  const undoTrash = async (batchId: string) => {
    if (!batchId) return;
    try {
      const { report, synced } = await restoreTrash(batchId);
      if (report.restored > 0) {
        showToast(
          `已恢复 ${report.restored} 项${
            report.conflicts > 0 ? `，${report.conflicts} 项因已存在跳过` : ""
          }`,
          { kind: report.conflicts > 0 ? "warning" : "success" },
        );
      } else if (report.conflicts > 0) {
        showToast(`已跳过 ${report.conflicts} 个冲突条目。`, { kind: "warning" });
      } else {
        showToast("撤销失败：回收站中已找不到这些条目", { kind: "error" });
      }
      if (!synced) {
        showToast("恢复已执行，但列表同步失败；可稍后重试同步", {
          kind: "warning",
          action: { label: "重试同步", run: () => void retryShelfSync() },
        });
      }
    } catch (e) {
      showToast(`撤销失败：${errorMessage(e)}`, { kind: "error" });
    }
  };

  const copyLightboxImage = (target: ShelfItem) => {
    dependencies.files
      .copyFiles([target.id])
      .then(() => showToast("图片文件已复制，可在资源管理器粘贴", { kind: "success" }))
      .catch((e) => showToast(`复制图片失败：${errorMessage(e)}`, { kind: "error" }));
  };

  return { onTrashClick, confirmRecycle, undoTrash, copyLightboxImage };
}
