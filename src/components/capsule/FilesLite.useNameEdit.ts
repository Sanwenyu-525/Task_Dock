//! 胶囊目录视图的行内命名编辑（新建文件夹 / 重命名）：
//! 核心状态机复用共享内核 `useEntryNameEdit`（与完整页同一套校验/写 IPC/失败保留输入），
//! 本文件只补胶囊特有的 F2 入口：焦点所在条目行进重命名。

import { useEffect } from "react";
import type { FsEntry } from "../../lib/contracts/models";
import { joinPath } from "../../lib/filesWorkspace/pathUtils";
import { CAPSULE_BROWSE, isBrowseActionAllowed } from "../files/browse/capabilities";
import { useEntryNameEdit } from "../files/browse/useEntryNameEdit";
import type { useBrowseWriteOps } from "../files/browse/useBrowseWriteOps";
import type { FilesView } from "./FilesLite.useExplorer";

/** 行内命名编辑（新建文件夹 / 重命名共用一个编辑态，同时只开一处）。 */
export type NameEditState =
  | { kind: "newFolder"; value: string; error: string | null }
  | { kind: "rename"; path: string; value: string; error: string | null };

type BrowseWrite = ReturnType<typeof useBrowseWriteOps>;

export interface UseFilesLiteNameEditArgs {
  view: FilesView;
  viewRef: { readonly current: FilesView };
  /** 层级键（`dir:path` 等）：切换目录时自动清掉未提交的编辑态。 */
  viewKey: string;
  /** 预演/冲突确认视图打开期间不接管 F2、不开始新编辑。 */
  dropPending: boolean;
  /** 当前已载入条目（用于同目录重名校验）。 */
  entries: readonly FsEntry[];
  browseWrite: BrowseWrite;
}

export function useFilesLiteNameEdit({
  view,
  viewRef,
  viewKey,
  dropPending,
  entries,
  browseWrite,
}: UseFilesLiteNameEditArgs) {
  const { nameEdit, startNewFolder, startRename, cancelNameEdit, setEditValue, submitNameEdit } =
    useEntryNameEdit({
      viewKey,
      capabilities: CAPSULE_BROWSE,
      entries,
      browseWrite,
      disabled: dropPending,
      resolveDir: () => {
        const current = viewRef.current;
        return current.kind === "dir" ? current.path : null;
      },
    });

  // F2：焦点所在条目行进入行内重命名；输入框/确认视图/非目录视图不接管。
  useEffect(() => {
    if (view.kind !== "dir" || dropPending || nameEdit) return;
    if (!isBrowseActionAllowed("rename", CAPSULE_BROWSE)) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "F2" || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.defaultPrevented || event.isComposing) return;
      const active = document.activeElement instanceof Element ? document.activeElement : null;
      const row = active?.closest?.("[data-fs-entry-path]") as HTMLElement | null;
      const path = row?.dataset?.fsEntryPath;
      if (!path) return;
      const entry = entries.find((item) => joinPath(view.path, item.name) === path);
      if (!entry) return;
      event.preventDefault();
      startRename(path, entry.name);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, dropPending, nameEdit, entries, startRename]);

  return {
    nameEdit,
    startNewFolder,
    startRename,
    cancelNameEdit,
    setEditValue,
    submitNameEdit,
  };
}