//! 从 UserJunkSection 拆出的扫描类别勾选列表：临时文件/崩溃转储等类别的行、勾选框与状态统计。
//! 只渲染预览结果；勾选状态由父级编排 hook 持有，本组件不直接改状态。

import { Checkbox } from "../ui";
import type {
  ResourceJunkCategory,
  ResourceJunkCategoryPreview,
} from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";
import { useLocale } from "../../hooks/useLocale";
import {
  CATEGORIES,
  CATEGORY_INFO,
  errorKey,
  isUsable,
  statusKey,
} from "./UserJunkSection.junkModel";

export interface UserJunkCategoryListProps {
  rows: ResourceJunkCategoryPreview[];
  selection: ResourceJunkCategory[];
  busy: boolean;
  expired: boolean;
  onToggle: (category: ResourceJunkCategory, checked: boolean) => void;
}

export default function UserJunkCategoryList({
  rows,
  selection,
  busy,
  expired,
  onToggle,
}: UserJunkCategoryListProps) {
  const { t } = useLocale();
  const categoryName = (category: ResourceJunkCategory) => t(CATEGORY_INFO[category].title);

  return (
    <div className="resource-cleanup-categories">
      {CATEGORIES.map((category) => {
        const row = rows.find((candidate) => candidate.category === category);
        const info = CATEGORY_INFO[category];
        const Icon = info.icon;
        const selectable = Boolean(row && isUsable(row)) && !busy && !expired;
        const categoryError = row?.errorCode ? t(errorKey(row.errorCode)) : null;
        return (
          <div className="resource-cleanup-row" key={category}>
            <Checkbox
              className="resource-cleanup-checkbox"
              ariaLabel={categoryName(category)}
              checked={selection.includes(category)}
              disabled={!selectable}
              onChange={(checked) => onToggle(category, checked)}
              label={
                <span className="resource-cleanup-label">
                  <span className="resource-cleanup-title">
                    <Icon size={13} aria-hidden="true" />
                    {categoryName(category)}
                  </span>
                  <span className="resource-cleanup-description">
                    {t(info.description)}
                  </span>
                </span>
              }
            />
            <div className="resource-cleanup-category-stats">
              <strong>
                {row
                  ? t(
                      category === "recycle_bin"
                        ? "resource.junk.items"
                        : "resource.junk.files",
                      { count: row.candidates },
                    )
                  : t("settings.resourceCleanup.unavailable")}
              </strong>
              <span>
                {row
                  ? t("settings.resourceCleanup.estimated", {
                      bytes: formatBytes(row.estimatedBytes),
                    })
                  : t("settings.resourceCleanup.unavailable")}
              </span>
              {row && (
                <span className="resource-cleanup-row-status">
                  {t(statusKey(row.status))}
                  {row.protectedFiles > 0 &&
                    ` · ${t("resource.junk.protected", { count: row.protectedFiles })}`}
                  {row.skippedFiles > 0 &&
                    ` · ${t("settings.resourceCleanup.skipped", { count: row.skippedFiles })}`}
                </span>
              )}
              {categoryError && (
                <span className="resource-cleanup-error" role="status">
                  {categoryError}
                </span>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
