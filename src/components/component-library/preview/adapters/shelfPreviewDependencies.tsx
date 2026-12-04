//! Shelf 预览依赖装配：只创建内存 Store、演示数据与事件日志。
//!
//! 本文件禁止 import `lib/bridge`、生产 Store、Tauri 选择器或事件通道；
//! 预览业务组件拿到的所有能力都来自这里的内存实现。

import type { ReactNode } from "react";

import type {
  ShelfDropReport,
  ShelfDropTarget,
  ShelfRecentDir,
  ShelfRecyclePreview,
  ShelfRecycleReport,
} from "../../../../lib/contracts/models";
import type {
  ShelfDeliverResult,
  ShelfDependencies,
  ShelfFileOperations,
  ShelfPreviewEvent,
} from "../../../shelf/shelfDependencyTypes";
import ShelfPreviewDetail from "./ShelfPreviewDetail";
import { createShelfPreviewStore } from "./shelfPreviewStore";

const NOW = "2026-12-01T10:00:00Z";

/** 演示图片：内联 SVG，不读取真实文件，也不会触发文件桥。 */
const DEMO_IMAGE_URL = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#6f8cff"/><stop offset="1" stop-color="#2b3550"/>
    </linearGradient></defs>
    <rect width="320" height="200" rx="16" fill="url(#g)"/>
    <circle cx="88" cy="78" r="26" fill="#ffffff" fill-opacity="0.85"/>
    <rect x="132" y="58" width="130" height="14" rx="7" fill="#ffffff" fill-opacity="0.8"/>
    <rect x="132" y="84" width="96" height="12" rx="6" fill="#ffffff" fill-opacity="0.45"/>
    <rect x="52" y="140" width="216" height="12" rx="6" fill="#ffffff" fill-opacity="0.28"/>
  </svg>`,
)}`;

function demoReport(
  targetId: string,
  targetPath: string,
  op: "copy" | "move",
  count: number,
): ShelfDropReport {
  return {
    batch_id: `preview-drop-${targetId}`,
    target_id: targetId,
    target_path: targetPath,
    op,
    total: count,
    success: count,
    skipped: 0,
    failed: 0,
    partial: 0,
    entries: [],
  };
}

function demoTargets(): ShelfDropTarget[] {
  return [
    {
      id: "preview-target-design",
      name: "演示 · 设计交付",
      path: "D:/Demo/交付/设计",
      sort_order: 1,
      show_in_capsule: true,
      op_mode: "copy",
      conflict: "rename",
      available: true,
      last_used_at: NOW,
      created_at: NOW,
      updated_at: NOW,
    },
    {
      id: "preview-target-archive",
      name: "演示 · 归档目录",
      path: "D:/Demo/归档",
      sort_order: 2,
      show_in_capsule: false,
      op_mode: "move",
      conflict: "skip",
      available: true,
      last_used_at: NOW,
      created_at: NOW,
      updated_at: NOW,
    },
  ];
}

function demoRecentDirs(): ShelfRecentDir[] {
  return [
    { path: "D:/Demo/导出", pinned: true, last_used_at: NOW, available: true },
    { path: "D:/Demo/归档", pinned: false, last_used_at: NOW, available: true },
  ];
}

function memoryFiles(
  emit: ShelfPreviewEvent,
  store: ReturnType<typeof createShelfPreviewStore>,
): ShelfFileOperations {
  let recent = demoRecentDirs();
  const report = (
    message: string,
    targetId = "preview-target-design",
    targetPath = "D:/Demo/导出",
    op: "copy" | "move" = "copy",
    count = 1,
  ) => {
    emit(`预览事件 · ${message}`);
    return demoReport(targetId, targetPath, op, count);
  };
  return {
    nativeDragOut: false,
    pickPaths: async (directories) => {
      const path = directories ? "D:/Demo/预览添加/新文件夹" : "D:/Demo/预览添加/新文件.txt";
      emit(`预览事件 · 选择${directories ? "文件夹" : "文件"} ${path}（不打开系统选择器）`);
      return [path];
    },
    pickPath: async (directories) => {
      const path = directories ? "D:/Demo/重新定位/演示文件夹" : "D:/Demo/重新定位/演示文件.txt";
      emit(`预览事件 · 重新选择${directories ? "文件夹" : "文件"} ${path}（不打开系统选择器）`);
      return path;
    },
    pickDirectory: async (title) => {
      emit(`预览事件 · 选择目标目录（${title}，不打开系统选择器）`);
      return "D:/Demo/导出/预览选择";
    },
    openItem: async (id) => {
      emit(`预览事件 · 打开条目 ${id}（不调用系统程序）`);
    },
    revealItem: async (id) => {
      emit(`预览事件 · 定位条目 ${id}（不打开资源管理器）`);
    },
    copyPaths: async (ids) => {
      emit(`预览事件 · 复制 ${ids.length} 项路径（不写系统剪贴板）`);
    },
    copyFiles: async (ids) => {
      emit(`预览事件 · 复制 ${ids.length} 个文件（不写系统剪贴板）`);
    },
    copyTextContents: async (ids) => {
      emit(`预览事件 · 复制 ${ids.length} 条文本/链接内容（不写系统剪贴板）`);
    },
    getItem: async (id) => {
      const item = store.getState().items.find((entry) => entry.id === id);
      if (!item) throw new Error("预览条目不存在");
      return item;
    },
    downloadImageToDirectory: async (directory, _url) => {
      emit(`预览事件 · 保存图片到 ${directory || "暂存架"}（不访问网络/文件）`);
      return report("保存演示图片", "preview-target-download", directory || "D:/Demo");
    },
    downloadFileToDirectory: async (directory, _url) => {
      emit(`预览事件 · 下载文件到 ${directory}（不访问网络/文件）`);
      return report("下载演示文件", "preview-target-download", directory);
    },
    dropPathsToDirectory: async (directory, paths) => {
      emit(`预览事件 · 复制 ${paths.length} 项到文件夹 ${directory}（不访问真实文件）`);
      return report(`复制 ${paths.length} 项到文件夹`, "preview-target-folder", directory);
    },
    commitPayloadToDirectory: async (operationId, directory) => {
      emit(`预览事件 · 提交拖入会话 ${operationId} 到 ${directory}（仅内存）`);
      return report("提交拖入会话", "preview-target-folder", directory);
    },
    recyclePreview: async (paths): Promise<ShelfRecyclePreview> => {
      const entries = paths.map((path) => ({
        path,
        name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
        is_dir: false,
        byte_size: 1024,
        modified_ms: Date.parse(NOW),
        status: "ready" as const,
        reason: null,
      }));
      return { entries, ready: entries.length, blocked: 0, has_dirs: false, total_bytes: 1024 * entries.length };
    },
    recycleExecute: async (paths): Promise<ShelfRecycleReport> => {
      emit(`预览事件 · 移入回收站 ${paths.length} 项（不触碰真实文件）`);
      return {
        deleted: paths.length,
        skipped: 0,
        failed: 0,
        entries: paths.map((path) => ({
          path,
          name: path.split(/[\\/]/).filter(Boolean).at(-1) ?? path,
          status: "ok" as const,
          reason: null,
        })),
      };
    },
    dragOut: async (ids) => {
      emit(`预览事件 · 拖出 ${ids.length} 项（预览不进入原生 OLE 拖拽）`);
      return { effect: "copy", count: ids.length, missing_ids: [] };
    },
    recentDirectories: {
      list: async () => recent,
      pin: async (path, pinned) => {
        recent = recent.map((dir) => (dir.path === path ? { ...dir, pinned } : dir));
        emit(`预览事件 · ${pinned ? "固定" : "取消固定"}演示目录 ${path}`);
      },
      remove: async (path) => {
        recent = recent.filter((dir) => dir.path !== path);
        emit(`预览事件 · 移除演示目录 ${path}`);
      },
      clearUnpinned: async () => {
        recent = recent.filter((dir) => dir.pinned);
        emit("预览事件 · 清空演示最近目录（固定项保留）");
      },
    },
  };
}

/** 演示文件内容的只读索引：随预览 Store 当前可见条目更新。 */
function previewItemIndex(store: ReturnType<typeof createShelfPreviewStore>) {
  return {
    find: (id: string) => store.getState().items.find((entry) => entry.id === id),
  };
}

function memoryDropTargets(emit: ShelfPreviewEvent, targets: ShelfDropTarget[]) {
  return {
    editable: false,
    list: async () => targets,
    subscribe: (listener: (items: ShelfDropTarget[]) => void) => {
      listener(targets);
      return () => {};
    },
    openDirectory: async (id: string) => {
      const target = targets.find((item) => item.id === id);
      emit(`预览事件 · 打开目标目录 ${target?.name ?? id}（不打开资源管理器）`);
    },
    deliver: async (targetId: string, paths: string[]): Promise<ShelfDeliverResult> => {
      const target = targets.find((item) => item.id === targetId);
      if (!target) return { kind: "blocked", reason: "预览目标不存在" };
      emit(`预览事件 · 投递 ${paths.length} 项到「${target.name}」（仅修改预览内存）`);
      return {
        kind: "delivered",
        report: demoReport(target.id, target.path, target.op_mode, paths.length),
        targetName: target.name,
      };
    },
    deliverOperation: async (
      targetId: string,
      operationId: string,
      count: number,
    ): Promise<ShelfDeliverResult> => {
      const target = targets.find((item) => item.id === targetId);
      if (!target) return { kind: "blocked", reason: "预览目标不存在" };
      emit(
        `预览事件 · 提交拖入会话 ${operationId}（${count} 项）到「${target.name}」（仅内存）`,
      );
      return {
        kind: "delivered",
        report: demoReport(target.id, target.path, target.op_mode, count),
        targetName: target.name,
      };
    },
    subscribeManageRequest: () => () => {},
    saveImageTo: async (targetId: string, _url: string) => {
      const target = targets.find((item) => item.id === targetId);
      emit(`预览事件 · 保存图片到「${target?.name ?? targetId}」（不访问网络/文件）`);
      return demoReport(targetId, target?.path ?? "D:/Demo", "copy", 1);
    },
    saveFileTo: async (targetId: string, _url: string) => {
      const target = targets.find((item) => item.id === targetId);
      emit(`预览事件 · 下载文件到「${target?.name ?? targetId}」（不访问网络/文件）`);
      return demoReport(targetId, target?.path ?? "D:/Demo", "copy", 1);
    },
    renderManager: (): ReactNode => null,
  };
}

/**
 * 创建仅属于当前预览实例的依赖装配。
 *
 * @param mode empty 表示空架，filled 表示受控演示条目。
 * @param emit 预览事件上报；Adapter 用它写入可见事件面板。
 */
export function createShelfPreviewDependencies(
  mode: "empty" | "filled",
  emit: ShelfPreviewEvent,
): ShelfDependencies {
  const store = createShelfPreviewStore(mode, (message) => emit(message));
  const targets = demoTargets();
  const files = memoryFiles(emit, store);
  const itemIndex = previewItemIndex(store);

  return {
    store,
    listGroupFiles: store.listGroupFiles,
    images: {
      readImage: async (itemId, fullResolution) => {
        const item = itemIndex.find(itemId);
        if (!item || item.kind !== "image") return null;
        emit(
          `预览事件 · 读取演示图片 ${item.display_name}${fullResolution ? "（原图）" : "（缩略图）"}`,
        );
        return DEMO_IMAGE_URL;
      },
    },
    files,
    dropTargets: memoryDropTargets(emit, targets),
    clipboard: {
      list: async () => {
        emit("预览事件 · 打开演示剪贴板选择器（不读取系统剪贴板）");
        return [
          {
            id: "preview-clip-text",
            kind: "text",
            preview: "预览剪贴板文本（不读取系统剪贴板）",
          },
          { id: "preview-clip-file", kind: "files", preview: "预览文件列表 · 2 个路径" },
        ];
      },
      copyText: async (text) => {
        emit(`预览事件 · 复制 ${text.length} 字到系统剪贴板（预览不写入）`);
      },
    },
    relations: {
      listProjects: async () => [{ id: "preview-project", name: "演示项目 · 组件库" }],
      listTasks: async () => [{ id: "preview-task", name: "演示任务 · 整理验收证据" }],
    },
    system: {
      collectRules: false,
      loadSettings: async () => ({
        shelf_auto_cleanup_enabled: false,
        shelf_retention_days: 30,
      }),
      updateSettings: async (patch) => {
        emit(`预览事件 · 更新演示设置 ${JSON.stringify(patch)}（不写入真实设置）`);
      },
      sendToStatus: async () => ({ enabled: false }),
      sendToEnable: async () => {
        emit("预览事件 · 启用资源管理器右键发送（不写系统注册表）");
        return { enabled: false };
      },
      sendToDisable: async () => {
        emit("预览事件 · 停用资源管理器右键发送（不写系统注册表）");
      },
      sendToInbox: async (item) => {
        emit(`预览事件 · 添加到收集箱 ${item.display_name}（不调用生产 IPC）`);
      },
      renderCollectRules: () => null,
    },
    events: { subscribeCollected: () => () => {} },
    locate: { subscribe: () => () => {}, consume: () => {} },
    shortcuts: { registerPaste: () => () => {} },
    detail: {
      render: ({ item, onClose }) => (
        <ShelfPreviewDetail item={item} onClose={onClose} onEvent={emit} />
      ),
    },
  };
}
