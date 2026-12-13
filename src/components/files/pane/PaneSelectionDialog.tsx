//! 多选摘要对话框：数量、已知/未知大小、文件与文件夹数、类型分布。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：只消费选中摘要，不读磁盘。

import type { ComponentProps } from "react";
import { formatSize } from "../../../lib/filesWorkspace/fileMeta";
import { useLocale } from "../../../hooks/useLocale";
import DetailsSummary from "../DetailsSummary";
import { Dialog } from "../../ui/Dialog";
import { SELECTION_CATEGORY_LABEL_KEYS } from "./paneTypes";

export interface PaneSelectionDialogProps {
  open: boolean;
  summary: ComponentProps<typeof DetailsSummary>["summary"] & { types: [string, number][] };
  onClose: () => void;
}

export default function PaneSelectionDialog({ open, summary, onClose }: PaneSelectionDialogProps) {
  const { t, locale } = useLocale();
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("fw.props.selectionCount")}
      size="sm"
      ariaLabel={t("fw.props.selectionCount")}
      footer={
        <button type="button" className="btn" onClick={onClose}>
          {t("common.close")}
        </button>
      }
    >
      <dl className="fw-props">
        <div>
          <dt>{t("fw.props.selectionCount")}</dt>
          <dd>{summary.count}</dd>
        </div>
        <div>
          <dt>{t("fw.props.selectionSize")}</dt>
          <dd>
            {summary.unknownSizeCount === 0 ? (
              formatSize(summary.totalBytes)
            ) : (
              <>
                {summary.unknownSizeCount < summary.files && (
                  <>{t("fw.details.knownSize", { size: formatSize(summary.totalBytes) })} · </>
                )}
                {t("fw.details.unknownCount", { count: summary.unknownSizeCount })}
              </>
            )}
          </dd>
        </div>
        <div>
          <dt>{t("fw.props.selectionFiles")}</dt>
          <dd>
            {summary.files} / {summary.dirs}
          </dd>
        </div>
        <div>
          <dt>{t("fw.props.selectionTypes")}</dt>
          <dd>
            {summary.types.length > 0
              ? summary.types
                  .map(([category, count]) => {
                    const key = Object.prototype.hasOwnProperty.call(SELECTION_CATEGORY_LABEL_KEYS, category)
                      ? SELECTION_CATEGORY_LABEL_KEYS[category as keyof typeof SELECTION_CATEGORY_LABEL_KEYS]
                      : null;
                    return `${key ? t(key) : category} ${count}`;
                  })
                  .join(locale === "zh-CN" ? "、" : ", ")
              : "—"}
          </dd>
        </div>
      </dl>
    </Dialog>
  );
}
