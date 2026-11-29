//! 文件窗格底部常驻摘要：单选显示名称/类型/大小/修改时间，多选显示数量、
//! 文件/目录独立计数与「已知大小」。未知大小与目录不计入总大小，并明确标注，
//! 不用 `size ?? 0` 把未知大小伪装成完整合计。

import { Info } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { CATEGORY_LABEL, formatModified, formatSize } from "../../lib/filesWorkspace/fileMeta";
import type { FsEntry } from "../../lib/bridge";
import type { SelectionMetadata } from "../../lib/filesWorkspace/contracts";

interface Props {
  entry: FsEntry | null;
  summary: SelectionMetadata;
  onOpenDetails: () => void;
  /** 选中操作条已单独展示数量时，底部摘要不再重复同一句“已选 N 项”。 */
  omitSelectedCount?: boolean;
}

function categoryLabel(entry: FsEntry): string {
  if (entry.kind === "dir") return CATEGORY_LABEL.folder;
  if (entry.kind === "link") return CATEGORY_LABEL.link;
  const label = CATEGORY_LABEL[entry.category as keyof typeof CATEGORY_LABEL];
  return label ?? entry.category;
}

export default function DetailsSummary({ entry, summary, onOpenDetails, omitSelectedCount = false }: Props) {
  const { t } = useLocale();
  const count = summary.count;
  const hasUnknown = summary.unknownSizeCount > 0;
  const hasDirs = summary.dirs > 0;
  const sizeLabel =
    hasUnknown || hasDirs
      ? t("fw.details.knownSize", { size: formatSize(summary.totalBytes) })
      : t("fw.details.totalSize", { size: formatSize(summary.totalBytes) });

  return (
    <div className="fw-details-summary" role="group" aria-label={t("fw.details.title")}>
      <Info size={12} aria-hidden="true" />
      {count === 0 ? (
        <span className="fw-details-empty">{t("fw.details.empty")}</span>
      ) : count > 1 || !entry ? (
        <>
          {!omitSelectedCount && (
            <span className="fw-details-name">
              {t("fw.details.selected", { count })}
            </span>
          )}
          <span className="fw-details-meta">
            {t("fw.details.breakdown", { files: summary.files, dirs: summary.dirs })}
          </span>
          <span className="fw-details-meta">{sizeLabel}</span>
          {hasUnknown && (
            <span className="fw-details-meta is-warning">
              {t("fw.details.unknownCount", { count: summary.unknownSizeCount })}
            </span>
          )}
          {hasDirs && (
            <span className="fw-details-meta is-warning">
              {t("fw.details.dirsExcluded")}
            </span>
          )}
        </>
      ) : (
        <>
          <span className="fw-details-name" title={entry.name}>
            {entry.name}
          </span>
          <span className="fw-details-meta">{categoryLabel(entry)}</span>
          <span className="fw-details-meta">
            {entry.kind === "dir" || entry.size === null
              ? "—"
              : formatSize(entry.size)}
          </span>
          <span className="fw-details-meta">
            {entry.modifiedMs ? formatModified(entry.modifiedMs) : "—"}
          </span>
        </>
      )}
      {count > 0 && (
        <button
          type="button"
          className="fw-details-open"
          onClick={onOpenDetails}
          data-tip={t("fw.details.open")}
        >
          {t("fw.details.open")}
        </button>
      )}
    </div>
  );
}
