//! 桌面层图标视图的文件操作与分区状态 hook：重命名结果监听、复制/剪切/粘贴、
//! 回收站删除与撤销、分区 override 写入、一键整理与内嵌 Toast。
//! 组件只负责菜单 / 选择 / 拖拽 UI，不在渲染层堆叠异步业务流程。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopLayerClipboardPasteImage,
  desktopLayerClipboardWrite,
  desktopLayerItemOrderReplace,
  desktopLayerViewPrefsSet,
  desktopLayerZoneOverridesReplace,
  onDesktopLayerPromptResult,
  type DesktopClipboardWriteResult,
  type DesktopFileItem,
  type DesktopFiles,
  type DesktopViewPrefs,
} from "../lib/bridge/desktopLayer";
import {
  clipboardReadFilesForPaste,
  type ClipboardFilesForPaste,
} from "../lib/bridge/clipboard";
import {
  fsCopyJobStart,
  fsDeleteJobStart,
  fsDragOut,
  fsMoveJobStart,
  fsUndoDeleteJobStart,
  fsWindowsNewMenuCreate,
} from "../lib/bridge/files";
import { shelfAddPaths } from "../lib/bridge/shelf";
import { exportPathsToSystemClipboard } from "../lib/filesWorkspace/systemFileClipboard";
import { finishFileJob, registerFileJob } from "../lib/filesWorkspace/fileJobs";
import { errorMessage } from "../lib/errors";
import { reportError } from "../lib/errorReport";
import { useLocale } from "../hooks/useLocale";
import {
  applyTidyPreview,
  applyZoneMoves,
  buildTidyPreview,
  canMoveIntoFolder,
  desktopDirectory,
  fileNameOf,
  parentKey,
  pathKey,
  reorderItemOrder,
  resolveViewPrefs,
  zoneLabelKey,
  type DeleteConfirmState,
  type DragPlacement,
  type LocalToastState,
  type TidyPreviewState,
} from "./iconSurfaceModel";
import type { CabinZone } from "./cabin/cabinModel";

const TOAST_WITH_ACTION_MS = 10_000;
const TOAST_MS = 4500;

interface Options {
  files: DesktopFiles | null;
  onRefresh: () => void;
  onFiles?: (files: DesktopFiles) => void;
}

export function useIconFileActions({ files, onRefresh, onFiles }: Options) {
  const { t } = useLocale();
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<LocalToastState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
  const [tidyPreview, setTidyPreview] = useState<TidyPreviewState | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeq = useRef(0);

  const clearToastTimer = useCallback(() => {
    if (toastTimer.current != null) {
      clearTimeout(toastTimer.current);
      toastTimer.current = null;
    }
  }, []);

  const showToast = useCallback(
    (
      message: string,
      options: {
        kind?: LocalToastState["kind"];
        actionLabel?: string;
        onAction?: () => void;
      } = {},
    ) => {
      clearToastTimer();
      const id = toastSeq.current + 1;
      toastSeq.current = id;
      setToast({
        id,
        message,
        kind: options.kind ?? "info",
        actionLabel: options.actionLabel,
        onAction: options.onAction,
      });
      const duration = options.actionLabel ? TOAST_WITH_ACTION_MS : TOAST_MS;
      toastTimer.current = setTimeout(() => {
        setToast((current) => (current?.id === id ? null : current));
        toastTimer.current = null;
      }, duration);
    },
    [clearToastTimer],
  );

  const dismissToast = useCallback(() => {
    clearToastTimer();
    setToast(null);
  }, [clearToastTimer]);

  useEffect(() => () => clearToastTimer(), [clearToastTimer]);

  const applyFilesOrRefresh = useCallback(
    (next?: DesktopFiles) => {
      if (next && onFiles) onFiles(next);
      else onRefresh();
    },
    [onFiles, onRefresh],
  );

  // 重命名窗口成功提交后刷新桌面文件并提示新名称。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onDesktopLayerPromptResult((result) => {
      if (!alive) return;
      applyFilesOrRefresh();
      showToast(t("settings.desktopLayer.iconsRenamed", { name: fileNameOf(result.target) }), {
        kind: "success",
      });
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [applyFilesOrRefresh, showToast, t]);

  const runFileAction = useCallback(
    async (action: () => Promise<unknown>, operation: string) => {
      if (busy) return;
      setBusy(true);
      try {
        await action();
      } catch (cause) {
        showToast(errorMessage(cause), { kind: "error" });
        reportError(cause, { operation });
      } finally {
        setBusy(false);
      }
    },
    [busy, showToast, t],
  );

  function clipboardFailureText(result: DesktopClipboardWriteResult): string {
    switch (result.status) {
      case "protectedPath":
        return t("settings.desktopLayer.iconsClipboardProtected");
      case "changed":
        return t("settings.desktopLayer.iconsClipboardChanged");
      case "busy":
      case "timeout":
        return t("settings.desktopLayer.iconsClipboardBusy");
      case "unsupported":
        return t("settings.desktopLayer.iconsClipboardUnsupported");
      default:
        return t("settings.desktopLayer.iconsClipboardFailed");
    }
  }

  async function copyOrCut(paths: string[], cut: boolean) {
    const result = cut
      ? await desktopLayerClipboardWrite(paths, true)
      : await exportPathsToSystemClipboard(paths);
    if (result.status === "written") {
      showToast(
        t(
          cut ? "settings.desktopLayer.iconsCutDone" : "settings.desktopLayer.iconsCopied",
          { count: result.copied },
        ),
        { kind: "success" },
      );
      return;
    }
    showToast(clipboardFailureText(result), { kind: "error" });
  }

  async function undoDelete(jobId: string) {
    try {
      const started = await fsUndoDeleteJobStart(jobId);
      registerFileJob(started);
      const { job } = await finishFileJob(started.id);
      if (!job) throw new Error(t("settings.desktopLayer.iconsJobLost"));
      applyFilesOrRefresh();
      if (job.ok > 0) {
        showToast(t("settings.desktopLayer.iconsUndone", { count: job.ok }), { kind: "success" });
      } else {
        showToast(t("settings.desktopLayer.iconsUndoFailed"), { kind: "error" });
      }
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsUndoFailed") });
    }
  }

  async function confirmDelete() {
    const pending = deleteConfirm;
    if (!pending || busy) return;
    setDeleteConfirm(null);
    setBusy(true);
    try {
      const started = await fsDeleteJobStart(pending.paths, false);
      registerFileJob(started);
      const { job } = await finishFileJob(started.id);
      if (!job) throw new Error(t("settings.desktopLayer.iconsJobLost"));
      applyFilesOrRefresh();
      if (job.ok > 0 && job.canUndoDelete) {
        showToast(t("settings.desktopLayer.iconsDeleted", { count: job.ok }), {
          kind: "info",
          actionLabel: t("settings.desktopLayer.iconsUndo"),
          onAction: () => void undoDelete(job.id),
        });
      } else if (job.failed > 0) {
        showToast(t("settings.desktopLayer.iconsOpPartial", { ok: job.ok, failed: job.failed }), {
          kind: "warning",
        });
      }
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsDelete") });
    } finally {
      setBusy(false);
    }
  }

  async function pasteFiles(clipboard: ClipboardFilesForPaste) {
    const targetDir = desktopDirectory(files);
    if (!targetDir) throw new Error(t("settings.desktopLayer.iconsDesktopDirMissing"));
    const effect = clipboard.effect === "cut" ? "cut" : "copy";
    if (effect === "cut" && clipboard.files.every((path) => parentKey(path) === pathKey(targetDir))) {
      showToast(t("settings.desktopLayer.iconsPastedSameDir"), { kind: "info" });
      return;
    }
    const started =
      effect === "cut"
        ? await fsMoveJobStart(clipboard.files, targetDir, "rename")
        : await fsCopyJobStart(clipboard.files, targetDir, "rename");
    registerFileJob(started);
    const { job } = await finishFileJob(started.id);
    if (!job) throw new Error(t("settings.desktopLayer.iconsJobLost"));
    applyFilesOrRefresh();
    if (job.failed > 0) {
      showToast(t("settings.desktopLayer.iconsOpPartial", { ok: job.ok, failed: job.failed }), {
        kind: "warning",
      });
    } else if (job.ok > 0) {
      showToast(t("settings.desktopLayer.iconsPasted", { count: job.ok }), { kind: "success" });
    }
  }

  async function pasteImageFromClipboard() {
    try {
      const result = await desktopLayerClipboardPasteImage();
      if (result.status === "saved") {
        applyFilesOrRefresh();
        showToast(t("settings.desktopLayer.iconsImagePasted", { name: result.name }), {
          kind: "success",
        });
      } else if (result.status === "busy") {
        showToast(t("settings.desktopLayer.iconsImageClipboardBusy"), { kind: "warning" });
      } else {
        showToast(t("settings.desktopLayer.iconsImageClipboardEmpty"), { kind: "info" });
      }
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsImagePasteFailed") });
    }
  }

  /** Ctrl+V：文件剪贴板优先（沿用复制/剪切语义），否则尝试粘贴剪贴板图片。 */
  async function pasteShortcut() {
    if (busy) return;
    setBusy(true);
    try {
      const clipboard = await clipboardReadFilesForPaste();
      if (clipboard && clipboard.files.length > 0) {
        await pasteFiles(clipboard);
      } else {
        await pasteImageFromClipboard();
      }
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsPasteOpError") });
    } finally {
      setBusy(false);
    }
  }

  async function createFromNewMenu(session: string, id: number) {
    await fsWindowsNewMenuCreate(session, id);
    onRefresh();
  }

  async function movePathsToZone(paths: string[], zone: CabinZone) {
    const next = applyZoneMoves(files, files?.zone_overrides ?? {}, paths, zone);
    try {
      const updated = await desktopLayerZoneOverridesReplace(next);
      applyFilesOrRefresh(updated);
      showToast(t("settings.desktopLayer.iconsMovedZone", { zone: t(zoneLabelKey(zone)) }), {
        kind: "success",
      });
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsZoneOpError") });
    }
  }

  async function reorderItems(
    paths: string[],
    target: DesktopFileItem,
    placement: DragPlacement,
  ) {
    if (resolveViewPrefs(files).auto_arrange) return;
    await runFileAction(async () => {
      const next = reorderItemOrder(files, paths, target, placement);
      const updated = await desktopLayerItemOrderReplace(next);
      applyFilesOrRefresh(updated);
    }, t("settings.desktopLayer.iconsOrderOpError"));
  }

  async function setViewPrefs(patch: Partial<DesktopViewPrefs>) {
    const next = { ...resolveViewPrefs(files), ...patch };
    await runFileAction(async () => {
      const updated = await desktopLayerViewPrefsSet(next);
      applyFilesOrRefresh(updated);
    }, t("settings.desktopLayer.iconsViewOpError"));
  }

  async function moveToFolder(paths: string[], folder: DesktopFileItem) {
    if (!canMoveIntoFolder(paths, folder)) {
      showToast(t("settings.desktopLayer.iconsFolderInvalid"), { kind: "info" });
      return;
    }
    await runFileAction(async () => {
      const started = await fsMoveJobStart(paths, folder.path, "rename");
      registerFileJob(started);
      const { job } = await finishFileJob(started.id);
      if (!job) throw new Error(t("settings.desktopLayer.iconsJobLost"));
      applyFilesOrRefresh();
      if (job.failed > 0) {
        showToast(t("settings.desktopLayer.iconsOpPartial", { ok: job.ok, failed: job.failed }), {
          kind: "warning",
        });
      } else if (job.ok > 0) {
        showToast(
          t("settings.desktopLayer.iconsMovedToFolder", { count: job.ok, name: folder.name }),
          { kind: "success" },
        );
      }
    }, t("settings.desktopLayer.iconsFileOpError"));
  }

  async function addPathsToShelf(paths: string[]) {
    if (busy) return;
    setBusy(true);
    try {
      const report = await shelfAddPaths(paths, "reference", "drag");
      const added = report?.added?.length ?? 0;
      const failed = report?.failed?.length ?? 0;
      if (failed > 0) {
        showToast(t("settings.desktopLayer.iconsShelfPartial", { ok: added, failed }), {
          kind: "warning",
        });
      } else if (added > 0) {
        showToast(t("settings.desktopLayer.iconsShelfAdded", { count: added }), { kind: "success" });
      }
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsShelfOpError") });
    } finally {
      setBusy(false);
    }
  }

  async function dragOutPaths(paths: string[]) {
    try {
      await fsDragOut(paths);
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsDragOutError") });
    }
  }

  function openTidyPreview() {
    const preview = buildTidyPreview(files);
    if (!preview) return;
    setDeleteConfirm(null);
    setTidyPreview(preview);
  }

  async function undoZoneOverrides(previous: Record<string, string>, count: number) {
    try {
      const updated = await desktopLayerZoneOverridesReplace(previous);
      applyFilesOrRefresh(updated);
      showToast(t("settings.desktopLayer.iconsTidyUndone", { count }), { kind: "success" });
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsZoneOpError") });
    }
  }

  async function confirmTidy() {
    const preview = tidyPreview;
    if (!preview || busy) return;
    setTidyPreview(null);
    setBusy(true);
    const previous: Record<string, string> = { ...(files?.zone_overrides ?? {}) };
    const next = applyTidyPreview(previous, preview);
    const count = preview.entries.length;
    try {
      const updated = await desktopLayerZoneOverridesReplace(next);
      applyFilesOrRefresh(updated);
      showToast(t("settings.desktopLayer.iconsTidied", { count }), {
        kind: "success",
        actionLabel: t("settings.desktopLayer.iconsUndo"),
        onAction: () => void undoZoneOverrides(previous, count),
      });
    } catch (cause) {
      showToast(errorMessage(cause), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsZoneOpError") });
    } finally {
      setBusy(false);
    }
  }

  return {
    busy,
    toast,
    deleteConfirm,
    tidyPreview,
    showToast,
    dismissToast,
    setDeleteConfirm,
    setTidyPreview,
    runFileAction,
    copyOrCut,
    confirmDelete,
    pasteFiles,
    pasteImageFromClipboard,
    pasteShortcut,
    createFromNewMenu,
    movePathsToZone,
    reorderItems,
    setViewPrefs,
    moveToFolder,
    addPathsToShelf,
    dragOutPaths,
    openTidyPreview,
    confirmTidy,
  };
}