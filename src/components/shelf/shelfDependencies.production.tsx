//! Shelf 依赖的生产装配：唯一允许进入真实 bridge / 全局 Store / 系统集成的模块。
//!
//! `ShelfWorkspace` 与业务子组件只依赖 `ShelfDependencies` 接口；生产入口通过
//! `createProductionShelfDependencies()` 注入本文件实现。预览适配器禁止引用本文件。

import { lazy, Suspense } from "react";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import {
  SHELF_COLLECTED_EVENT,
  clipboardCopyText,
  clipboardView,
  dragPayloadCommitFolder,
  getSettings,
  quickCaptureSubmit,
  shelfCopyFiles,
  shelfCopyPaths,
  shelfDownloadFileToFolder,
  shelfDownloadImageToFolder,
  shelfDragOut,
  shelfDropPathsToFolder,
  shelfDropTargetOpen,
  shelfGetItem,
  shelfOpenItem,
  shelfList,
  shelfReadImage,
  shelfRecentDirPin,
  shelfRecentDirRemove,
  shelfRecentDirs,
  shelfRecycleExecute,
  shelfRecyclePreview,
  shelfRevealItem,
  shelfSendToDisable,
  shelfSendToEnable,
  shelfSendToStatus,
  updateSettings,
  workspaceProjectList,
  listTasks,
  type ShelfCollectedEvent,
  type ShelfItem,
  type ShelfKind,
  type ShelfRecentDir,
  type ShelfRecycleExpectation,
  type ShelfRecyclePreview,
  type ShelfRecycleReport,
} from "../../lib/bridge";
import { ensureDir, getDirState, loadMore, refreshDir, reloadIfChanged, subscribeDir } from "../../lib/filesWorkspace/dirCache";
import { searchPaneDirectory } from "../../lib/filesWorkspace/paneSearch";
import { openDirInFilesWorkspace } from "../../services/filesWorkspace/reveal";
import { shouldHandleShelfPaste } from "../../lib/pasteShortcut";
import { useShelfStore } from "../../store/useShelfStore";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import ShelfDetail from "./ShelfDetail";
import ShelfRulesDialog from "./ShelfRulesDialog";
import DropTargetManager from "./DropTargetManager";
import { deliverOperationToTarget, deliverToTarget } from "./shelfDeliver";
import type {
  ShelfClipboardProvider,
  ShelfDeliverResult,
  ShelfDependencies,
  ShelfDetailProvider,
  ShelfDirectoryBrowserProvider,
  ShelfDropTargetProvider,
  ShelfEventProvider,
  ShelfFileOperations,
  ShelfImageProvider,
  ShelfLocateProvider,
  ShelfRelationProvider,
  ShelfShortcutProvider,
  ShelfSystemProvider,
} from "./shelfDependencyTypes";

function imageProvider(): ShelfImageProvider {
  return {
    readImage: (itemId, fullResolution) => shelfReadImage(itemId, fullResolution),
  };
}

function recentDirectories(): ShelfFileOperations["recentDirectories"] {
  return {
    list: async (): Promise<ShelfRecentDir[]> => {
      const raw = await shelfRecentDirs();
      return Array.isArray(raw) ? raw : [];
    },
    pin: async (path, pinned) => {
      await shelfRecentDirPin(path, pinned);
    },
    remove: async (path) => {
      await shelfRecentDirRemove(path);
    },
    clearUnpinned: async () => {
      const list = await shelfRecentDirs();
      for (const dir of Array.isArray(list) ? list : []) {
        if (!dir.pinned) await shelfRecentDirRemove(dir.path);
      }
    },
  };
}

function fileOperations(): ShelfFileOperations {
  return {
    nativeDragOut: true,
    pickPaths: async (directories) => {
      const picked = await openDialog({
        multiple: true,
        directory: directories,
        title: directories ? "选择要暂存的文件夹" : "选择要暂存的文件",
      });
      if (!picked) return null;
      return Array.isArray(picked) ? picked : [picked];
    },
    pickPath: async (directories) => {
      const picked = await openDialog({
        multiple: false,
        directory: directories,
        title: directories ? "重新选择文件夹" : "重新选择文件",
      });
      return typeof picked === "string" ? picked : null;
    },
    pickDirectory: async (title) => {
      const picked = await openDialog({ directory: true, multiple: false, title });
      return typeof picked === "string" ? picked : null;
    },
    openItem: async (id) => {
      await shelfOpenItem(id);
    },
    revealItem: async (id) => {
      await shelfRevealItem(id);
    },
    copyPaths: async (ids) => {
      await shelfCopyPaths(ids);
    },
    copyFiles: async (ids) => {
      await shelfCopyFiles(ids);
    },
    copyTextContents: async (ids) => {
      const contents = await Promise.all(
        ids.map((id) => shelfGetItem(id).then((full) => full.content ?? "")),
      );
      await clipboardCopyText(contents.join("\n\n"));
    },
    getItem: (id) => shelfGetItem(id),
    downloadImageToDirectory: (directory, url, groupId) =>
      groupId
        ? shelfDownloadImageToFolder(directory, url, groupId)
        : shelfDownloadImageToFolder(directory, url),
    downloadFileToDirectory: (directory, url) => shelfDownloadFileToFolder(directory, url),
    dropPathsToDirectory: (directory, paths) => shelfDropPathsToFolder(directory, paths),
    commitPayloadToDirectory: (operationId, directory) =>
      dragPayloadCommitFolder(operationId, directory),
    recyclePreview: (paths): Promise<ShelfRecyclePreview> => shelfRecyclePreview(paths),
    recycleExecute: (paths, expected: ShelfRecycleExpectation[]): Promise<ShelfRecycleReport> =>
      shelfRecycleExecute(paths, expected),
    dragOut: (ids) => shelfDragOut(ids),
    recentDirectories: recentDirectories(),
  };
}

function dropTargetProvider(): ShelfDropTargetProvider {
  return {
    editable: true,
    list: async () => {
      await useDropTargetsStore.getState().load();
      return useDropTargetsStore.getState().targets;
    },
    subscribe: (listener) => {
      listener(useDropTargetsStore.getState().targets);
      return useDropTargetsStore.subscribe((state) => listener(state.targets));
    },
    openDirectory: async (id) => {
      await shelfDropTargetOpen(id);
    },
    deliver: (targetId, paths): Promise<ShelfDeliverResult> => deliverToTarget(targetId, paths),
    deliverOperation: (targetId, operationId, count) =>
      deliverOperationToTarget(targetId, operationId, count),
    saveImageTo: (targetId, url) => useDropTargetsStore.getState().saveImage(targetId, url),
    saveFileTo: (targetId, url) => useDropTargetsStore.getState().saveFile(targetId, url),
    subscribeManageRequest: (listener) => {
      let last = useDropTargetsStore.getState().manageRequest;
      if (last > 0) listener();
      return useDropTargetsStore.subscribe((state) => {
        if (state.manageRequest > last) {
          last = state.manageRequest;
          listener();
        }
      });
    },
    renderManager: (props) => <DropTargetManager {...props} />,
  };
}

function clipboardProvider(): ShelfClipboardProvider {
  return {
    list: async () => {
      const view = await clipboardView();
      return view.items.slice(0, 20).map((item) => ({
        id: item.id,
        kind: String(item.kind),
        preview:
          item.preview ||
          String(item.text || "").slice(0, 60) ||
          (item.file_paths && item.file_paths.length > 0
            ? item.file_paths.join("、").slice(0, 60)
            : "") ||
          (item.kind === "image" ? "图片" : "（无预览）"),
      }));
    },
    copyText: (text) => clipboardCopyText(text),
  };
}

function relationProvider(): ShelfRelationProvider {
  return {
    listProjects: async () => {
      const result = await workspaceProjectList("active");
      return result.projects.map((project) => ({ id: project.id, name: project.name }));
    },
    listTasks: async () => {
      const tasks = await listTasks({ view: "all", limit: 200 });
      return tasks.map((task) => ({ id: task.id, name: task.title }));
    },
  };
}

function systemProvider(): ShelfSystemProvider {
  return {
    collectRules: true,
    loadSettings: async () => {
      const settings = await getSettings();
      return {
        shelf_auto_cleanup_enabled: settings.shelf_auto_cleanup_enabled ?? false,
        shelf_retention_days: settings.shelf_retention_days ?? 30,
      };
    },
    updateSettings: async (patch) => {
      await updateSettings(patch);
    },
    sendToStatus: async () => {
      const status = await shelfSendToStatus();
      return { enabled: status.enabled };
    },
    sendToEnable: async () => {
      const status = await shelfSendToEnable();
      return { enabled: status.enabled };
    },
    sendToDisable: async () => {
      await shelfSendToDisable();
    },
    sendToInbox: async (item: ShelfItem) => {
      const full = await shelfGetItem(item.id);
      const content = (full.content ?? "").trim();
      if (!content) throw new Error("该条目缺少可转存的内容");
      const input =
        full.kind === "link"
          ? { client_id: crypto.randomUUID(), kind: "link" as const, content, url: content }
          : { client_id: crypto.randomUUID(), kind: "text" as const, content };
      await quickCaptureSubmit(input);
    },
    renderCollectRules: ({ open, onClose }) => (
      <ShelfRulesDialog open={open} onClose={onClose} />
    ),
  };
}

function eventProvider(): ShelfEventProvider {
  return {
    subscribeCollected: (listener) => {
      let disposed = false;
      let unlisten: (() => void) | undefined;
      try {
        void listen<ShelfCollectedEvent>(SHELF_COLLECTED_EVENT, (event) => {
          void useShelfStore.getState().loadRecent({ force: true }).catch(() => {});
          listener(event.payload);
        })
          .then((fn) => {
            if (disposed) fn();
            else unlisten = fn;
          })
          .catch(() => {
            // 浏览器/测试环境没有 Tauri 事件通道：静默降级。
          });
      } catch {
        // 同上传：不影响页面本身。
      }
      return () => {
        disposed = true;
        unlisten?.();
      };
    },
  };
}

function locateProvider(): ShelfLocateProvider {
  return {
    subscribe: (listener) => {
      listener(useGlobalSearchStore.getState().pendingLocate);
      return useGlobalSearchStore.subscribe((state) => listener(state.pendingLocate));
    },
    consume: () => useGlobalSearchStore.getState().consumeLocate(),
  };
}

function shortcutProvider(): ShelfShortcutProvider {
  return {
    registerPaste: (handler) => {
      const onKeyDown = (event: KeyboardEvent) => {
        if (!shouldHandleShelfPaste(event)) return;
        event.preventDefault();
        handler();
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    },
  };
}

function detailProvider(): ShelfDetailProvider {
  return {
    render: ({ item, onClose, onFileOp, onRelocate }) => (
      <ShelfDetail
        item={item}
        onClose={onClose}
        onFileOp={onFileOp}
        onRelocate={onRelocate}
      />
    ),
  };
}

const DirectoryQuickPreview = lazy(() => import("../files/QuickPreviewDialog"));

function directoryBrowserProvider(): ShelfDirectoryBrowserProvider {
  return {
    read: (path) => getDirState(path, false),
    subscribe: (path, listener) => subscribeDir(path, false, listener),
    load: (path) => ensureDir(path, false),
    poll: (path) => { reloadIfChanged(path, false); },
    refresh: (path) => refreshDir(path, false),
    loadMore: (path) => loadMore(path, false),
    search: searchPaneDirectory,
    renderPreview: (request, onClose) => request ? (
      <Suspense fallback={null}>
        <DirectoryQuickPreview request={request} onClose={onClose} allowDelete={false} />
      </Suspense>
    ) : null,
    openInFilesWorkspace: (path) => openDirInFilesWorkspace(path),
  };
}

let production: ShelfDependencies | null = null;

/** 生产缺省装配；模块级单例，避免每次渲染创建新 provider。 */
export function createProductionShelfDependencies(): ShelfDependencies {
  if (production) return production;
  production = {
    store: useShelfStore,
    listGroupFiles: (query) => shelfList({ ...query, kind: "files" as ShelfKind }),
    images: imageProvider(),
    files: fileOperations(),
    directoryBrowser: directoryBrowserProvider(),
    dropTargets: dropTargetProvider(),
    clipboard: clipboardProvider(),
    relations: relationProvider(),
    system: systemProvider(),
    events: eventProvider(),
    locate: locateProvider(),
    shortcuts: shortcutProvider(),
    detail: detailProvider(),
  } satisfies ShelfDependencies;
  return production;
}

/** 供测试重置单例（不影响生产语义）。 */
export function resetProductionShelfDependenciesForTests(): void {
  production = null;
}
