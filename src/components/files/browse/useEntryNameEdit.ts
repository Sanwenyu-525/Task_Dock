//! 新建文件夹 / 重命名的共享行内编辑状态机（胶囊文件面板与完整页共用）：
//! 单一编辑态（同时只开一处）+ 名称校验/写 IPC（`useBrowseWriteOps`）+ 成功/失败就地处理。
//!
//! 权限由 `BrowseCapabilities` 门控；提交前由调用方 `resolveDir()` 确认上下文仍有效
//! （目录/标签/项目未变），失效则静默丢弃编辑态，不把写入落到后来打开的目录。
//! 写操作成功后的通知与刷新由 `useBrowseWriteOps` 负责；重命名成功后的附加动作
//! （如完整页重映射标签路径）通过 `onRenamed` 回调交给调用方。

import { useCallback, useEffect, useState } from "react";
import type { FsEntry } from "../../../lib/contracts/models";
import { basename, parentOf, samePath } from "../../../lib/filesWorkspace/pathUtils";
import { isBrowseActionAllowed, type BrowseCapabilities } from "./capabilities";
import type { useBrowseWriteOps } from "./useBrowseWriteOps";

/** 行内命名编辑（新建文件夹 / 重命名共用一个编辑态，同时只开一处）。 */
export type EntryNameEditState =
  | { kind: "newFolder"; value: string; error: string | null }
  | { kind: "rename"; path: string; value: string; error: string | null };

type BrowseWrite = ReturnType<typeof useBrowseWriteOps>;

export interface UseEntryNameEditArgs {
  /** 视图键：切换目录/标签/窗格上下文时自动丢弃未提交编辑。 */
  viewKey: string;
  capabilities: BrowseCapabilities;
  /** 当前目录已载入条目（同目录重名校验用）。 */
  entries: readonly FsEntry[];
  browseWrite: BrowseWrite;
  /** 解析当前仍有效的目标目录；返回 null 表示上下文已变（不提交）。 */
  resolveDir: () => string | null;
  /** 额外禁用（如预演/冲突确认视图打开中）。 */
  disabled?: boolean;
  /** 重命名成功（且非「改回原名」无操作）时回调：oldPath, 新名称。 */
  onRenamed?: (oldPath: string, newName: string) => void;
}

export function useEntryNameEdit({
  viewKey,
  capabilities,
  entries,
  browseWrite,
  resolveDir,
  disabled = false,
  onRenamed,
}: UseEntryNameEditArgs) {
  const [nameEdit, setNameEdit] = useState<EntryNameEditState | null>(null);

  // 切换视图/目录时清空未提交的行内编辑，避免作用到新目录。
  useEffect(() => {
    setNameEdit(null);
  }, [viewKey]);

  const startNewFolder = useCallback(
    (initialName = "") => {
      if (disabled || !isBrowseActionAllowed("newFolder", capabilities)) return;
      setNameEdit({ kind: "newFolder", value: initialName, error: null });
    },
    [capabilities, disabled],
  );

  const startRename = useCallback(
    (path: string, name: string) => {
      if (disabled || !isBrowseActionAllowed("rename", capabilities)) return;
      setNameEdit({ kind: "rename", path, value: name, error: null });
    },
    [capabilities, disabled],
  );

  const cancelNameEdit = useCallback(() => setNameEdit(null), []);

  const setEditValue = useCallback((value: string) => {
    setNameEdit((cur) => (cur ? { ...cur, value, error: null } : cur));
  }, []);

  const submitNameEdit = useCallback(async () => {
    const edit = nameEdit;
    if (!edit) return;
    const dir = resolveDir();
    if (!dir) {
      // 上下文已失效：不 IPC，直接收起编辑态。
      setNameEdit(null);
      return;
    }
    if (edit.kind === "rename" && !samePath(parentOf(edit.path) ?? "", dir)) {
      setNameEdit(null);
      return;
    }
    const existingNames = entries.map((item) => item.name);
    const result =
      edit.kind === "newFolder"
        ? await browseWrite.createFolder(edit.value, { dir, existingNames })
        : await browseWrite.renameEntry(edit.value, {
            dir,
            path: edit.path,
            existingNames,
            currentName: basename(edit.path),
          });
    if (result.ok) {
      if (edit.kind === "rename" && !result.unchanged) onRenamed?.(edit.path, result.name);
      setNameEdit((cur) => (cur === edit ? null : cur));
      return;
    }
    // 校验不通过/写入失败：保留输入并就地提示原因，允许改名重试。
    setNameEdit((cur) => {
      if (!cur || cur.kind !== edit.kind) return cur;
      if (cur.kind === "rename" && edit.kind === "rename" && cur.path !== edit.path) return cur;
      return { ...cur, error: result.message };
    });
  }, [nameEdit, entries, browseWrite, resolveDir, onRenamed]);

  return {
    nameEdit,
    startNewFolder,
    startRename,
    cancelNameEdit,
    setEditValue,
    submitNameEdit,
  };
}