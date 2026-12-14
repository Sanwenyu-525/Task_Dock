/**
 * 暂存架拖入的「动作层」：把一次拖入的内容真正放进某个位置。
 *
 * 四条落点各有一套通道：文件夹（本地路径复制 / 图片字节 / 网页图片 / 网页文件）、
 * 目标卡片（虚拟文件 operationId / 图片 URL / 文件 URL）、整页暂存（原始路径交 addPaths）、
 * 以及动作前的预览与结果反馈。这里只做「放」和「说清楚放得怎么样」，
 * 命中判定与分派顺序在 useShelfDropRouting。
 */
import { useCallback } from "react";
import type { ShelfDropReport, ShelfFailedEntry, ShelfItem } from "../../lib/contracts/models";
import { discardOperation } from "../../lib/fileDrop";
import { errorMessage } from "../../lib/errors";
import type { ShelfState } from "../../store/useShelfStore";
import type { ToastAction, ToastKind } from "../../store/useUiStore";
import type { ShelfDependencies } from "./shelfDependencyTypes";

type ShowToast = (
  msg: string | null,
  opts?: { kind?: ToastKind; action?: ToastAction; code?: string; detail?: string },
) => void;

export interface ShelfDropDeliveryDeps {
  dependencies: ShelfDependencies;
  showToast: ShowToast;
  addPaths: ShelfState["addPaths"];
  shelfStore: { getState: () => ShelfState };
  copyOnAddRef: { current: boolean };
  load: ShelfState["load"];
  refreshMeta: ShelfState["refreshMeta"];
  showDropReceipt: (ids: string[] | undefined, groupId: string) => void;
  reportAdd: (result: { added: number; failed: ShelfFailedEntry[] }, verb: string) => void;
}

export function useShelfDropDelivery(input: ShelfDropDeliveryDeps) {
  const {
    dependencies,
    showToast,
    addPaths,
    shelfStore,
    copyOnAddRef,
    load,
    refreshMeta,
    showDropReceipt,
    reportAdd,
  } = input;

  /** 放入文件夹的结果反馈：成功/同名跳过/部分失败都给出真实计数，不粉饰。 */
  const reportFolderDrop = useCallback(
    (report: ShelfDropReport, folderName: string) => {
      const parts: string[] = [];
      if (report.success > 0) parts.push(`已复制 ${report.success} 项到「${folderName}」`);
      if (report.skipped > 0) parts.push(`${report.skipped} 项已跳过（同名或已在目标目录）`);
      if (report.failed > 0) parts.push(`${report.failed} 项失败`);
      if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
      if (parts.length === 0) parts.push(`没有可复制的文件，目录「${folderName}」未变化`);
      showToast(parts.join("，"), {
        kind: report.failed > 0 || report.partial > 0 ? "warning" : "success",
      });
    },
    [showToast],
  );

  /** 本地路径通道：复制进文件夹（源文件与暂存记录保持不变）。 */
  const deliverPathsToFolder = useCallback(
    async (folder: ShelfItem, paths: string[]) => {
      const dir = folder.original_path;
      if (!dir) return;
      try {
        const report = await dependencies.files.dropPathsToDirectory(dir, paths);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`放入文件夹失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /** 通用拖入通道（图片字节/虚拟文件）：内容已在后端暂存区，只提交 operationId。 */
  const deliverOperationToFolder = useCallback(
    async (folder: ShelfItem, operationId: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      try {
        const report = await dependencies.files.commitPayloadToDirectory(operationId, dir);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`放入文件夹失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 图片链接通道：浏览器（含 ChatGPT 网页端）常只给 HTML/URL，没有本地文件。
   * 用户把图片拖到文件夹卡片 = 明确的「保存这张图」，后端下载一次并按实际字节落盘。
   */
  const deliverImageUrlToFolder = useCallback(
    async (folder: ShelfItem, url: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      // 下载有网络耗时：先给一次明确反馈，避免「松手后什么都没发生」。
      showToast(`正在保存图片到「${folder.display_name}」…`, { kind: "info" });
      try {
        const report = await dependencies.files.downloadImageToDirectory(dir, url);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 网页文件链接 → 文件夹卡片：路径带明确文件后缀（pdf/zip/docx…）时，
   * 视为「下载这个文件」的明确意图，由后端下载一次再写入该目录。
   */
  const deliverFileUrlToFolder = useCallback(
    async (folder: ShelfItem, url: string) => {
      const dir = folder.original_path;
      if (!dir) return;
      showToast(`正在下载文件到「${folder.display_name}」…`, { kind: "info" });
      try {
        const report = await dependencies.files.downloadFileToDirectory(dir, url);
        reportFolderDrop(report, folder.display_name);
      } catch (e) {
        showToast(`下载文件失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, reportFolderDrop, showToast],
  );

  /**
   * 拖到暂存架根（不是文件夹卡片/投递目标）的网页图片：浏览器只给 URL/HTML，
   * 不能像普通链接一样只存一条 URL；下载并校验后作为受管原图新增条目。
   */
  const deliverImageUrlToShelf = useCallback(
    async (url: string, groupId: string) => {
      showToast("正在保存图片到暂存架…", { kind: "info" });
      try {
        const report = await dependencies.files.downloadImageToDirectory("", url, groupId);
        if (report.success <= 0) {
          const first = (report.entries ?? []).find((entry) => entry.status !== "ok");
          throw new Error(first?.reason || "图片未保存到暂存架");
        }
        await Promise.all([load({ silent: true }), refreshMeta()]);
        const batchId = report.batch_id;
        if (report.target_id === "shelf-root" && batchId?.startsWith("url-image-") && report.entries?.some((entry) => entry.status === "ok")) {
          const id = batchId.slice("url-image-".length);
          if (id) showDropReceipt([id], groupId);
        }
        showToast("已保存图片到暂存架", { kind: "success" });
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, load, refreshMeta, showDropReceipt, showToast],
  );

  /** 暂存动作：原始路径直接交给 addPaths，与工具条/选择器同一口径。 */
  const stageDropped = useCallback(
    (paths: string[], groupId: string) => {
      addPaths(paths, copyOnAddRef.current ? "managed" : "reference", "drag", groupId)
        .then((r) => {
          reportAdd(r, "已暂存");
          showDropReceipt(r.addedIds, groupId);
        })
        .catch((e) => showToast(`暂存拖入文件失败：${errorMessage(e)}`, { kind: "error" }));
    },
    [addPaths, reportAdd, showDropReceipt, showToast],
  );

  /** 投递动作：可用性兜底在依赖装配内统一处理；结果条由 store 驱动。 */
  const deliverDropped = useCallback(
    async (targetId: string, paths: string[]) => {
      const result = await dependencies.dropTargets.deliver(targetId, paths);
      if (result.kind === "blocked") {
        showToast(result.reason, { kind: "error" });
        return;
      }
      if (result.kind === "error") {
        showToast(`投递失败：${result.message}`, { kind: "error" });
        return;
      }
      // 失败/部分完成必须显式提示（结果条在目标卡片下方，首次可能收起）。
      const { report, targetName } = result;
      if (report.failed > 0 || report.partial > 0) {
        const parts: string[] = [];
        if (report.failed > 0) parts.push(`${report.failed} 项失败`);
        if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
        showToast(`投递到「${targetName}」：${parts.join("、")}，详情见目标卡片下方结果`, {
          kind: "warning",
        });
      }
    },
    [showToast],
  );

  /** 暂存一次拖入会话：内容已在后端暂存区，前端只传 operationId 与目标分区。 */
  const stageOperation = useCallback(
    (operationId: string, groupId: string) => {
      shelfStore
        .getState()
        .commitDragPayload(operationId, copyOnAddRef.current ? "managed" : "reference", groupId)
        .then((r) => {
          reportAdd(r, "已暂存");
          showDropReceipt(r.addedIds, groupId);
        })
        .catch((e) => showToast(`暂存拖入内容失败：${errorMessage(e)}`, { kind: "error" }));
    },
    [reportAdd, shelfStore, showDropReceipt, showToast],
  );

  /** 投递一次拖入会话到目标目录（虚拟文件/图片字节）：兜底与 deliverToTarget 一致。 */
  const deliverOperation = useCallback(
    async (targetId: string, operationId: string, count: number) => {
      const result = await dependencies.dropTargets.deliverOperation(
        targetId,
        operationId,
        count,
      );
      if (result.kind === "blocked") {
        showToast(result.reason, { kind: "error" });
        void discardOperation(operationId, "directory-blocked");
        return;
      }
      if (result.kind === "error") {
        showToast(`投递失败：${result.message}`, { kind: "error" });
        void discardOperation(operationId, "directory-error");
        return;
      }
      const { report, targetName } = result;
      if (report.failed > 0 || report.partial > 0) {
        const parts: string[] = [];
        if (report.failed > 0) parts.push(`${report.failed} 项失败`);
        if (report.partial > 0) parts.push(`${report.partial} 项部分完成`);
        showToast(`投递到「${targetName}」：${parts.join("、")}，详情见目标卡片下方结果`, {
          kind: "warning",
        });
      }
    },
    [showToast],
  );

  /**
   * 网页图片 → 投递目标卡片：按 URL 下载一次再写入目标目录。
   * 结果条与在途守卫由 `useDropTargetsStore.saveImage` 统一维护。
   */
  const deliverImageUrlToTarget = useCallback(
    async (targetId: string, url: string) => {
      try {
        await dependencies.dropTargets.saveImageTo(targetId, url);
      } catch (e) {
        showToast(`保存图片失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [dependencies, showToast],
  );

  /**
   * 网页文件链接 → 投递目标卡片：与图片同一套在途守卫与结果条，
   * 只是换成文件下载器（后缀清单 + 拒绝网页响应）。
   */
  const deliverFileUrlToTarget = useCallback(
    async (targetId: string, url: string) => {
      try {
        await dependencies.dropTargets.saveFileTo(targetId, url);
      } catch (e) {
        showToast(`下载文件失败：${errorMessage(e)}`, { kind: "error" });
      }
    },
    [showToast],
  );

  return {
    reportFolderDrop,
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
  };
}

export type ShelfDropDelivery = ReturnType<typeof useShelfDropDelivery>;
