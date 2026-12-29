//! 桌面层图标视图的文件操作与分区状态 hook：重命名结果监听、复制/剪切/粘贴、
//! 回收站删除与撤销、分区 override 写入、一键整理与内嵌 Toast。
//! 组件只负责菜单 / 选择 / 拖拽 UI，不在渲染层堆叠异步业务流程。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopLayerClipboardPasteImage,
  desktopLayerClipboardWrite,
  desktopLayerPromptOpen,
  desktopLayerViewPrefsSet,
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
  fsCreateDir,
  fsDeleteJobStart,
  fsDragOut,
  fsMoveJobStart,
  fsUndoDeleteJobStart,
  fsWindowsNewMenuCreate,
} from "../lib/bridge/files";
import { shelfAddPaths } from "../lib/bridge/shelf";
import { exportPathsToSystemClipboard } from "../lib/filesWorkspace/systemFileClipboard";
import { settleDesktopFileJob, desktopFileJobAttention } from "./desktopFileJobOutcome";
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
  type DeleteConfirmState,
  type DragPlacement,
  type LocalToastState,
  type TidyPreviewState,
} from "./iconSurfaceModel";
import { partitionLabelFor } from "./partitionCatalog";
import type { CabinZone } from "./cabin/cabinModel";
import { replaceLayoutZones, replaceLayoutOrder, requireLayoutZone, layoutTicket, layoutUndoTicket, layoutReorderTicket, layoutWriteError, requireLayoutPaths,
  type DesktopLayoutTicket } from "./desktopLayoutContract";
import type { ApplyDesktopFiles } from "./useDesktopFilesSnapshot";

const TOAST_WITH_ACTION_MS = 10_000;
const TOAST_MS = 4500;
const MAX_UNDO_STACK = 20;

interface UndoEntry {
  id: number;
  run: () => Promise<void>;
}

interface Options {
  files: DesktopFiles | null;
  onRefresh: () => void;
  onFiles?: ApplyDesktopFiles;
}

export function useIconFileActions({ files, onRefresh, onFiles }: Options) {
  const { t } = useLocale();
  const latestFiles = useRef(files);
  latestFiles.current = files;
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<LocalToastState | null>(null);
  const [deleteConfirm, setDeleteConfirm] = useState<DeleteConfirmState | null>(null);
  const [pendingTidy, setPendingTidy] = useState<{ preview: TidyPreviewState; origin: DesktopFiles } | null>(null);
  const tidyPreview = pendingTidy?.preview ?? null;
  const setTidyPreview = useCallback((preview: TidyPreviewState | null) => {
    setPendingTidy(preview && files ? { preview, origin: files } : null);
  }, [files]);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastSeq = useRef(0);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const undoSeqRef = useRef(0);
  const [undoCount, setUndoCount] = useState(0);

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
    (next?: DesktopFiles, origin?: DesktopFiles) => {
      if (!next || !onFiles) onRefresh();
      else if (next.layout_revisions !== undefined || origin?.layout_revisions !== undefined) onFiles(next, origin);
      else onFiles(next);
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
    async (action: () => Promise<unknown>, operation: string, layoutWrite = false) => {
      if (busy) return;
      setBusy(true);
      try {
        await action();
      } catch (cause) {
        if (layoutWrite) onRefresh();
        showToast(layoutWrite ? layoutWriteError(cause, t) : errorMessage(cause), { kind: "error" });
        reportError(cause, { operation });
      } finally {
        setBusy(false);
      }
    },
    [busy, showToast, t, onRefresh],
  );

  const dropUndo = useCallback((id: number) => {
    const previous = undoStackRef.current;
    const next = previous.filter((entry) => entry.id !== id);
    if (next.length !== previous.length) {
      undoStackRef.current = next;
      setUndoCount(next.length);
    }
  }, []);

  const pushUndo = useCallback((run: () => Promise<void>) => {
    const entry: UndoEntry = { id: undoSeqRef.current + 1, run };
    undoSeqRef.current = entry.id;
    const next = [...undoStackRef.current, entry].slice(-MAX_UNDO_STACK);
    undoStackRef.current = next;
    setUndoCount(next.length);
    return entry;
  }, []);

  const executeUndoEntry = useCallback(
    async (entry: UndoEntry) => {
      // 已消费 / 忙碌的撤销不能重复发送；冲突后仅刷新，绝不换用新 token 自动重放。
      if (busy || !undoStackRef.current.some((candidate) => candidate.id === entry.id)) return;
      dropUndo(entry.id);
      setBusy(true);
      try {
        await entry.run();
      } catch (cause) {
        onRefresh();
        showToast(layoutWriteError(cause, t), { kind: "error" });
        reportError(cause, { operation: t("settings.desktopLayer.iconsUndo") });
      } finally {
        setBusy(false);
      }
    },
    [busy, dropUndo, showToast, t, onRefresh],
  );

  const undoLast = useCallback(() => {
    if (busy) return false;
    const entry = undoStackRef.current[undoStackRef.current.length - 1];
    if (!entry) return false;
    void executeUndoEntry(entry);
    return true;
  }, [busy, executeUndoEntry]);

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
      const job = await settleDesktopFileJob(() => fsUndoDeleteJobStart(jobId), onRefresh, t);
      const attention = desktopFileJobAttention(job, t);
      if (attention) showToast(attention.text, { kind: attention.kind });
      else showToast(t("settings.desktopLayer.iconsUndone", { count: job.ok }), { kind: "success" });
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
      const job = await settleDesktopFileJob(() => fsDeleteJobStart(pending.paths, false), onRefresh, t);
      const attention = desktopFileJobAttention(job, t);
      const text = attention?.text ?? t("settings.desktopLayer.iconsDeleted", { count: job.ok });
      if (job.ok > 0 && job.canUndoDelete) {
        const undoEntry = pushUndo(() => undoDelete(job.id));
        showToast(text, {
          kind: attention?.kind ?? "info",
          actionLabel: t("settings.desktopLayer.iconsUndo"),
          onAction: () => void executeUndoEntry(undoEntry),
        });
      } else showToast(text, { kind: attention?.kind ?? "success" });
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
    const job = await settleDesktopFileJob(() => effect === "cut"
      ? fsMoveJobStart(clipboard.files, targetDir, "rename")
      : fsCopyJobStart(clipboard.files, targetDir, "rename"), onRefresh, t);
    const attention = desktopFileJobAttention(job, t);
    if (attention) showToast(attention.text, { kind: attention.kind });
    else showToast(t("settings.desktopLayer.iconsPasted", { count: job.ok }), { kind: "success" });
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
    try {
      // Windows Shell New 菜单的现有契约只返回 void，不返回被创建对象的身份。
      // 即使二次枚举仅出现一个新增路径，也可能来自另一个进程；不要猜测重命名目标。
      // 确切返回新路径的 Ctrl+Shift+N 创建目录流程保持原行为。
      await fsWindowsNewMenuCreate(session, id);
    } finally {
      // 原生调用失败也可能已有副作用，只刷新，不自动重试或操作未知对象。
      onRefresh();
    }
  }

  /** 复制路径（图标右键菜单）；剪贴板不可用时抛真实错误。 */
  async function copyPath(path: string) {
    if (!navigator.clipboard?.writeText) {
      throw new Error(t("settings.desktopLayer.iconsCopyPathUnavailable"));
    }
    await navigator.clipboard.writeText(path);
    showToast(t("settings.desktopLayer.iconsPathCopied", { path }), { kind: "success" });
  }

  async function movePathsToZone(paths: string[], zone: CabinZone) {
    if (busy) return;
    setBusy(true);
    try {
      const ticket = layoutTicket(files, "zone_overrides");
      requireLayoutPaths(files, paths);
      requireLayoutZone(files, zone);
      const original = files!;
      const previous = { ...(original.zone_overrides ?? {}) };
      const next = applyZoneMoves(original, previous, paths, zone);
      const updated = await replaceLayoutZones(next, ticket);
      applyFilesOrRefresh(updated, original);
      const undo = layoutUndoTicket(ticket, updated, "zone_overrides");
      const message = t("settings.desktopLayer.iconsMovedZone", { zone: partitionLabelFor(files, zone, t) });
      if (!undo) {
        showToast(message + " · " + t("desktopLayer.layout.undoUnavailable"), { kind: "warning" });
        return;
      }
      const undoEntry = pushUndo(async () => {
        layoutTicket(latestFiles.current, "zone_overrides");
        const restored = await replaceLayoutZones(previous, undo);
        applyFilesOrRefresh(restored, updated);
        showToast(t("settings.desktopLayer.iconsUndoDone"), { kind: "success" });
      });
      showToast(message, {
        kind: "success",
        actionLabel: t("settings.desktopLayer.iconsUndo"),
        onAction: () => void executeUndoEntry(undoEntry),
      });
    } catch (cause) {
      onRefresh();
      showToast(layoutWriteError(cause, t), { kind: "error" });
      reportError(cause, { operation: t("settings.desktopLayer.iconsZoneOpError") });
    } finally {
      setBusy(false);
    }
  }

  async function reorderItems(
    paths: string[],
    target: DesktopFileItem,
    placement: DragPlacement,
  ) {
    if (resolveViewPrefs(files).auto_arrange) return;
    await runFileAction(async () => {
      const ticket = layoutReorderTicket(files);
      requireLayoutPaths(files, [...paths, target.path]);
      const original = files!;
      const previousOrder = [...(original.item_order ?? [])];
      const next = reorderItemOrder(original, paths, target, placement);
      const updated = await replaceLayoutOrder(next, ticket, "reorder");
      applyFilesOrRefresh(updated, original);
      const undo = layoutUndoTicket(ticket, updated, "item_order");
      if (!undo) { showToast(t("desktopLayer.layout.undoUnavailable"), { kind: "warning" }); return; }
      pushUndo(async () => {
        layoutTicket(latestFiles.current, "item_order");
        const restored = await replaceLayoutOrder(previousOrder, undo, "restore");
        applyFilesOrRefresh(restored, updated);
        showToast(t("settings.desktopLayer.iconsUndoDone"), { kind: "success" });
      });
    }, t("settings.desktopLayer.iconsOrderOpError"), true);
  }

  async function setViewPrefs(patch: Partial<DesktopViewPrefs>) {
    const previous = resolveViewPrefs(files);
    const next: DesktopViewPrefs = { ...previous, ...patch };
    if (
      patch.sort_by !== undefined &&
      patch.sort_by !== previous.sort_by &&
      patch.sort_desc === undefined
    ) {
      delete next.sort_desc;
    }
    await runFileAction(async () => {
      const ticket = layoutTicket(files, "view_prefs");
      const updated = await desktopLayerViewPrefsSet(next, ticket.expectedRevision);
      applyFilesOrRefresh(updated, files!);
      const undo = layoutUndoTicket(ticket, updated, "view_prefs");
      if (!undo) { showToast(t("desktopLayer.layout.undoUnavailable"), { kind: "warning" }); return; }
      pushUndo(async () => {
        layoutTicket(latestFiles.current, "view_prefs");
        const restored = await desktopLayerViewPrefsSet(previous, undo.expectedRevision);
        applyFilesOrRefresh(restored, updated);
        showToast(t("settings.desktopLayer.iconsUndoDone"), { kind: "success" });
      });
    }, t("settings.desktopLayer.iconsViewOpError"), true);
  }

  /** Ctrl+Shift+N：按 Windows 习惯在桌面新建文件夹，自动避让重名，创建后进入重命名。 */
  async function createNewFolder() {
    const targetDir = desktopDirectory(files);
    if (!targetDir) {
      showToast(t("settings.desktopLayer.iconsDesktopDirMissing"), { kind: "error" });
      return;
    }
    const dirKey = pathKey(targetDir);
    const existing = new Set(
      (files?.items ?? [])
        .filter((item) => parentKey(item.path) === dirKey)
        .map((item) => item.name.toLowerCase()),
    );
    const base = t("settings.desktopLayer.iconsNewFolder");
    let name = base;
    let suffix = 2;
    while (existing.has(name.toLowerCase())) {
      name = `${base} (${suffix})`;
      suffix += 1;
    }
    let createdPath: string | null = null;
    await runFileAction(async () => {
      createdPath = await fsCreateDir(targetDir, name);
      onRefresh();
      showToast(t("settings.desktopLayer.iconsNewFolderCreated", { name }), { kind: "success" });
    }, t("settings.desktopLayer.iconsNewFolder"));
    if (createdPath) {
      void desktopLayerPromptOpen(createdPath).catch((cause) => {
        reportError(cause, { operation: t("settings.desktopLayer.iconsRename") });
      });
    }
  }

  async function moveToFolder(paths: string[], folder: DesktopFileItem) {
    if (!canMoveIntoFolder(paths, folder)) {
      showToast(t("settings.desktopLayer.iconsFolderInvalid"), { kind: "info" });
      return;
    }
    await runFileAction(async () => {
      const job = await settleDesktopFileJob(() => fsMoveJobStart(paths, folder.path, "rename"), onRefresh, t);
      const attention = desktopFileJobAttention(job, t);
      if (attention) showToast(attention.text, { kind: attention.kind });
      else showToast(t("settings.desktopLayer.iconsMovedToFolder", { count: job.ok, name: folder.name }), { kind: "success" });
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

  async function undoZoneOverrides(previous: Record<string, string>, count: number, receipt: DesktopFiles, undo: DesktopLayoutTicket) {
    layoutTicket(latestFiles.current, "zone_overrides");
    const updated = await replaceLayoutZones(previous, undo);
    applyFilesOrRefresh(updated, receipt);
    showToast(t("settings.desktopLayer.iconsTidyUndone", { count }), { kind: "success" });
  }

  async function confirmTidy() {
    if (!pendingTidy || busy) return;
    const { preview, origin } = pendingTidy;
    setTidyPreview(null);
    setBusy(true);
    const previous: Record<string, string> = { ...(origin.zone_overrides ?? {}) };
    const next = applyTidyPreview(previous, preview);
    const count = preview.entries.length;
    try {
      layoutTicket(latestFiles.current, "zone_overrides");
      const ticket = layoutTicket(origin, "zone_overrides");
      requireLayoutPaths(files, preview.entries.map(({ item }) => item.path));
      const updated = await replaceLayoutZones(next, ticket);
      applyFilesOrRefresh(updated, origin);
      const undo = layoutUndoTicket(ticket, updated, "zone_overrides");
      const message = t("settings.desktopLayer.iconsTidied", { count });
      if (!undo) { showToast(message + " · " + t("desktopLayer.layout.undoUnavailable"), { kind: "warning" }); return; }
      const undoEntry = pushUndo(() => undoZoneOverrides(previous, count, updated, undo));
      showToast(message, {
        kind: "success",
        actionLabel: t("settings.desktopLayer.iconsUndo"),
        onAction: () => void executeUndoEntry(undoEntry),
      });
    } catch (cause) {
      onRefresh();
      showToast(layoutWriteError(cause, t), { kind: "error" });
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
    undoLast,
    canUndo: undoCount > 0,
    createNewFolder,
    copyPath,
  };
}