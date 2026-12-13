//! 快速预览弹窗头部：标题 + 文件信息；序号单独作为头栏附属位。

import { useLocale } from "../../../hooks/useLocale";
import type { FsEntry } from "../../../lib/bridge";
import FileInfoHeader from "./FileInfoHeader";
import { FileBrowsePosition } from "../FileBrowseControls";

interface HeaderProps {
  current: FsEntry | null;
  effectiveEntry: FsEntry | null;
  currentPath: string;
  currentDir: string;
}

export function QuickPreviewHeader({ current, effectiveEntry, currentPath, currentDir }: HeaderProps) {
  const { t } = useLocale();

  return (
        current ? (
          <div className="fw-preview-heading">
            <h2 className="fw-preview-dialog-title">{t("fw.preview.title")}</h2>
            <FileInfoHeader
              entry={effectiveEntry ?? current}
              path={currentPath}
              dir={currentDir}
              variant="dialog"
            />
          </div>
        ) : (
          <h2 className="fw-preview-dialog-title">{t("fw.preview.title")}</h2>
        )
  );
}

interface FileIndexProps {
  label: string;
  fileName?: string;
}

export function QuickPreviewFileIndex({ label, fileName }: FileIndexProps) {
  return (
      <FileBrowsePosition className="fw-preview-file-index" label={label} fileName={fileName} />
  );
}
