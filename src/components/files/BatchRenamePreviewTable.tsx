//! 批量重命名预览表：旧名/新名/状态，只展示前若干项并说明截断。

import { Check, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { BatchRenamePreviewItem } from "../../lib/filesWorkspace/batchRename";

interface Props {
  basePreview: BatchRenamePreviewItem[];
  previewLimited: BatchRenamePreviewItem[];
}

export default function BatchRenamePreviewTable({ basePreview, previewLimited }: Props) {
  const { t } = useLocale();

  const statusLabel = (item: BatchRenamePreviewItem) => {
    if (item.status === "invalid") return t("fw.batch.statusInvalid");
    if (item.status === "conflict") return t("fw.batch.statusConflict");
    if (item.status === "unchanged") return t("fw.batch.statusUnchanged");
    return t("fw.batch.statusOk");
  };

  return (
  <div className="fw-batch-preview" role="table" aria-label={t("fw.batch.previewAria")}>
    <div className="fw-batch-preview-head" role="row">
      <span role="columnheader">{t("fw.batch.columnOld")}</span>
      <span role="columnheader">{t("fw.batch.columnNew")}</span>
      <span role="columnheader">{t("fw.batch.columnStatus")}</span>
    </div>
    {previewLimited.map((item) => (
      <div
        key={item.path}
        className={`fw-batch-preview-row is-${item.status}`}
        role="row"
        title={item.reason ?? item.target}
      >
        <span className="fw-batch-old" role="cell">
          {item.oldName}
        </span>
        <span className="fw-batch-new" role="cell">
          {item.newName}
        </span>
        <span className="fw-batch-status" role="cell">
          {item.status === "ok" ? (
            <Check size={11} aria-hidden="true" />
          ) : item.status === "unchanged" ? null : (
            <X size={11} aria-hidden="true" />
          )}
          {statusLabel(item)}
        </span>
      </div>
    ))}
    {basePreview.length > previewLimited.length && (
      <div className="fw-batch-more">{t("fw.batch.previewLimited", { count: basePreview.length - previewLimited.length })}</div>
    )}
  </div>
  );
}
