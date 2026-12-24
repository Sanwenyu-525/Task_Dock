//! 文件胶囊目录视图的轻量工具栏：本地筛选 + 排序切换 + 隐藏文件开关。
//!
//! 只做受控展示，不直接调 bridge / 改列表数据；状态全部由 `FilesLite` 持有。

import { ArrowUpDown, Eye, EyeOff, FolderPlus } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { SearchField } from "../ui";

export type FilesSortField = "name" | "modified" | "size";

/** 排序循环顺序：名称 → 时间 → 大小（目录始终优先由 sortDirEntries 保证）。 */
export const FILES_SORT_ORDER: readonly FilesSortField[] = ["name", "modified", "size"];

/** 时间/大小默认降序（最新/最大在前），名称默认升序。 */
export const FILES_SORT_ASC: Record<FilesSortField, boolean> = {
  name: true,
  modified: false,
  size: false,
};

type Translate = ReturnType<typeof useLocale>["t"];

function sortLabel(field: FilesSortField, t: Translate): string {
  switch (field) {
    case "name":
      return t("capsule.files.sortName");
    case "modified":
      return t("capsule.files.sortModified");
    case "size":
      return t("capsule.files.sortSize");
  }
}

export interface FilesDirToolbarProps {
  query: string;
  onQueryChange: (value: string) => void;
  sort: FilesSortField;
  onCycleSort: () => void;
  showHidden: boolean;
  onToggleHidden: () => void;
  /** 传入且具备写权限时显示「新建文件夹」行内入口；不传则工具栏保持只读形态。 */
  onNewFolder?: () => void;
}

export default function FilesDirToolbar({
  query,
  onQueryChange,
  sort,
  onCycleSort,
  showHidden,
  onToggleHidden,
  onNewFolder,
}: FilesDirToolbarProps) {
  const { t } = useLocale();
  const label = sortLabel(sort, t);
  const sortAria = t("capsule.files.sortAria", { field: label });
  const hiddenLabel = showHidden
    ? t("capsule.files.hideHidden")
    : t("capsule.files.showHidden");
  const newFolderLabel = t("capsule.files.newFolder");
  return (
    <div className="cap-fs-toolbar">
      <SearchField
        value={query}
        onChange={onQueryChange}
        placeholder={t("capsule.files.filterPlaceholder")}
        ariaLabel={t("capsule.files.filterAria")}
        clearLabel={t("capsule.files.filterClear")}
        size="compact"
        className="cap-search ui-search--capsule"
      />
      <button
        type="button"
        className="cap-fs-tool"
        aria-label={sortAria}
        data-tip={sortAria}
        onClick={onCycleSort}
      >
        <ArrowUpDown size={12} strokeWidth={2} aria-hidden="true" />
        <span className="cap-fs-tool-label">{label}</span>
      </button>
      <button
        type="button"
        className={`cap-fs-tool is-icon${showHidden ? " is-active" : ""}`}
        aria-label={hiddenLabel}
        aria-pressed={showHidden}
        data-tip={hiddenLabel}
        onClick={onToggleHidden}
      >
        {showHidden ? (
          <Eye size={14} strokeWidth={1.9} aria-hidden="true" />
        ) : (
          <EyeOff size={14} strokeWidth={1.9} aria-hidden="true" />
        )}
      </button>
      {onNewFolder && (
        <button
          type="button"
          className="cap-fs-tool is-icon"
          aria-label={newFolderLabel}
          data-tip={newFolderLabel}
          onClick={onNewFolder}
        >
          <FolderPlus size={14} strokeWidth={1.9} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
