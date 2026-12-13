//! 对比复制确认区：先展示将要复制的内容，确认后才执行。

import { useLocale } from "../../hooks/useLocale";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import type { CopyPreview, CopySelection } from "./folderCompareTypes";

interface Props {
  confirm: CopySelection;
  copying: boolean;
  loading: boolean;
  complete: boolean;
  copySelectionChanged: boolean;
  approvedPreview: CopyPreview | null;
  needsCopyPreview: boolean;
  matchesCopyContext: boolean;
  onExecuteCopy: () => void;
  onCancel: () => void;
}

export default function FolderCompareConfirm(props: Props) {
  const { t } = useLocale();
  const { confirm, copying, loading, complete, copySelectionChanged, approvedPreview, needsCopyPreview, matchesCopyContext, onExecuteCopy, onCancel } = props;

  return (
    <div className="fw-compare-confirm" role="alert">
      <p>
        {t("fw.compare.confirmBody", {
          left: confirm.leftToRight.length,
          right: confirm.rightToLeft.length,
        })}
      </p>
      {!copying && !loading && copySelectionChanged && <p>{t("fw.compare.copySelectionChanged")}</p>}
      {approvedPreview && <p>{t("fw.opPreview.willCopy", {
        items: approvedPreview.items,
        files: approvedPreview.files,
        dirs: approvedPreview.dirs,
        size: formatSize(approvedPreview.bytes),
      })}</p>}
      <div className="fw-compare-confirm-actions">
        <button type="button" className="btn primary" onClick={() => onExecuteCopy()} disabled={!matchesCopyContext || copying || loading || !complete || copySelectionChanged}>
          {copying ? t("fw.compare.copying") : t(needsCopyPreview && !approvedPreview ? "fw.opPreview.title" : "fw.compare.confirmCopy")}
        </button>
        <button type="button" className="btn" onClick={onCancel} disabled={copying}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}
