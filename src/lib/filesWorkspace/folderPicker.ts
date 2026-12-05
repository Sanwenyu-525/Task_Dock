//! 原生目录选择（Windows 系统文件夹选择器）。
//!
//! 第三轮 P0：用户点「打开文件夹」必须能通过系统对话框浏览任意磁盘，而不是只能
//! 手输路径或点快捷位置。这里复用项目已接入的 `@tauri-apps/plugin-dialog`
//! （与 `DropTargetForm` / `ShelfWorkspace` 同一插件，不重复开发原生桥）。
//!
//! 失败与取消必须区分：
//! - 用户取消 → `cancelled`，**不得**改变当前标签或布局；
//! - 选中但目录已不存在/不是目录/无权限/网络不可达 → `invalid` + 明确原因，UI 提示且保持现状；
//! - 插件自身报错（非 Tauri 环境、IPC 失败）→ `invalid/error`，同样不改变现状。
//!
//! 2026-12-05 R2：`fs_stat` 会把「权限拒绝 / 网络不可达」一并折叠成 `exists:false`，
//! 无法区分原因。地址栏提交是事务，必须先拿到可分类的只读结论，因此改走
//! `fs_probe_directory`（同一 Rust 路径安全校验；不枚举、不写、不改导航）。

import { open } from "@tauri-apps/plugin-dialog";

import { fsProbeDirectory } from "../bridge";
import { normalizePath } from "./pathUtils";

/** 目录不可打开的稳定原因；供地址栏、目录选择器与手输对话框共用。 */
export type FolderInvalidReason =
  | "notFound"
  | "notDir"
  | "denied"
  | "unreachable"
  | "unreadable"
  | "invalid"
  | "error";

export type PickFolderResult =
  | { status: "ok"; path: string }
  | { status: "cancelled" }
  | {
      status: "invalid";
      reason: FolderInvalidReason;
      path: string;
      message?: string;
    };

/** 打开系统文件夹选择器（`multiple:false`，只返回单个目录）。 */
export async function pickFolder(options: {
  title?: string;
  defaultPath?: string;
} = {}): Promise<PickFolderResult> {
  let selected: string | string[] | null;
  try {
    selected = await open({
      directory: true,
      multiple: false,
      title: options.title,
      defaultPath: options.defaultPath || undefined,
    });
  } catch (e) {
    return {
      status: "invalid",
      reason: "error",
      path: "",
      message: e instanceof Error ? e.message : String(e),
    };
  }
  const raw = Array.isArray(selected) ? selected[0] : selected;
  if (!raw) return { status: "cancelled" };
  return validateFolderPath(raw);
}

/**
 * 校验用户选择/粘贴的目录是否可打开：绝对路径、存在、是目录、可读取。
 * 只读探测；不做目录枚举，不修改任何状态。调用方必须在本函数成功后才提交导航。
 */
export async function validateFolderPath(rawPath: string): Promise<PickFolderResult> {
  const path = normalizePath(rawPath);
  if (!path) {
    return { status: "invalid", reason: "invalid", path: "" };
  }
  try {
    const probe = await fsProbeDirectory(path);
    switch (probe.status) {
      case "ok":
        return { status: "ok", path };
      case "notFound":
        return { status: "invalid", reason: "notFound", path };
      case "notDir":
        return { status: "invalid", reason: "notDir", path };
      case "denied":
        return { status: "invalid", reason: "denied", path };
      case "unreachable":
        return { status: "invalid", reason: "unreachable", path };
      case "invalid":
        return { status: "invalid", reason: "invalid", path };
      case "unreadable":
        return { status: "invalid", reason: "unreadable", path, message: probe.message };
      default:
        // 未知状态不冒充成功，也不谎报为不存在。
        return { status: "invalid", reason: "error", path };
    }
  } catch (e) {
    // IPC 失败 / 非 Tauri 环境：可读错误，不改变现状。
    return {
      status: "invalid",
      reason: "error",
      path,
      message: e instanceof Error ? e.message : String(e),
    };
  }
}
