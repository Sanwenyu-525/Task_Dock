//! 搜索范围构造（纯函数）：已打开窗格 + 项目根 + 注册目录 + 固定/最近目录。
//!
//! 只做去重与稳定 ID 分配，不探测路径存在性；失效目录由搜索后端计入 failedDirs。
//! 按规范化路径去重并忽略大小写，保留首次出现的标签（已打开窗格的窗格名优先）。

import type { ProjectFolderBinding, WorkspaceFolder } from "./contracts";
import type { SearchSource } from "./contracts";
import { basename, normalizePath } from "./pathUtils";

export interface WorkspaceSearchSourceInput {
  /** 已打开窗格的活动目录（已有标签与 paneId）。 */
  paneSources: SearchSource[];
  project?: { id?: string | null; name: string; rootPath?: string | null } | null;
  /** 项目显式绑定的目录（`project_folders`，项目来源的最小依赖切片）。 */
  projectFolders?: ProjectFolderBinding[];
  workspaceFolders?: WorkspaceFolder[];
  pinnedDirs?: string[];
  recentDirs?: string[];
}

/** 构造搜索对话框的范围列表；同一路径只保留第一次出现（避免重复扫描）。 */
export function buildWorkspaceSearchSources(input: WorkspaceSearchSourceInput): SearchSource[] {
  const list: SearchSource[] = [];
  const seen = new Set<string>();

  const add = (paneId: string, label: string, path: string | null | undefined) => {
    if (!path) return;
    const key = normalizePath(path).toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ paneId, label: label.trim() || basename(path) || path, path });
  };

  for (const source of input.paneSources) add(source.paneId, source.label, source.path);

  if (input.project?.rootPath) {
    add(`project:${input.project.id ?? "current"}`, input.project.name, input.project.rootPath);
  }

  for (const binding of input.projectFolders ?? []) {
    add(
      `project-folder:${binding.projectId}:${binding.path}`,
      basename(binding.path) || binding.path,
      binding.path,
    );
  }

  for (const folder of input.workspaceFolders ?? []) {
    add(`workspace-folder:${folder.id}`, folder.label, folder.path);
  }

  for (const path of input.pinnedDirs ?? []) {
    add(`favorite:${path}`, basename(path) || path, path);
  }

  for (const path of input.recentDirs ?? []) {
    add(`recent:${path}`, basename(path) || path, path);
  }

  return list;
}
