import { Archive, File, Folder } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import { Dialog } from "../ui/Dialog";
import type { ZipExtractionPreview } from "./useFileArchiveActions";
import "./fileArchive.css";

interface Props {
  pending: ZipExtractionPreview | null;
  onClose: () => void;
  onConfirm: () => void;
}

/** ZIP 写入前的只读预览；目的目录最终名称由后台返回，重名保留两者。 */
export default function FileArchiveDialog({ pending, onClose, onConfirm }: Props) {
  const { t } = useLocale();
  if (!pending) return null;
  const archiveName = basename(pending.request.paths[0]);
  const folderName = archiveName.replace(/\.zip$/i, "");
  const { entries, entryCount, totalBytes } = pending.preview;
  return (
    <Dialog open title={t("fw.archive.confirmTitle")} onClose={onClose}
      footer={<>
        <button type="button" className="btn primary" onClick={onConfirm}>
          {t("fw.archive.confirm")}
        </button>
        <button type="button" className="btn" onClick={onClose}>{t("common.cancel")}</button>
      </>}>
      <div className="fw-archive-dialog-content">
        <div className="fw-archive-source">
          <span className="fw-archive-source-icon"><Archive size={18} aria-hidden="true" /></span>
          <div>
            <p className="fw-archive-name">{archiveName}</p>
            <p className="fw-archive-meta">{t("fw.archive.summary", { count: entryCount, size: formatSize(totalBytes) })}</p>
          </div>
        </div>
        <dl className="fw-archive-destination">
          <dt>{t("fw.archive.destinationLabel")}</dt>
          <dd className="fw-archive-path">{pending.parent}</dd>
          <dt>{t("fw.archive.newFolderLabel")}</dt>
          <dd className="fw-archive-path">{folderName || archiveName}</dd>
          <dd className="fw-archive-meta">{t("fw.archive.keepBoth")}</dd>
        </dl>
        <details className="fw-archive-contents" open>
          <summary>{t("fw.archive.preview")}</summary>
          {entries.length ? (
            <div className="fw-archive-scroll" role="region" aria-label={t("fw.archive.preview")} tabIndex={0}>
              <ul className="fw-archive-preview" role="list">
                {entries.map((entry, index) => {
                  const Icon = entry.endsWith("/") ? Folder : File;
                  return <li key={`${index}:${entry}`}><Icon size={14} aria-hidden="true" /><span>{entry}</span></li>;
                })}
              </ul>
            </div>
          ) : <p className="fw-archive-preview-note">{t("fw.archive.empty")}</p>}
          {entries.length < entryCount && <p className="fw-archive-preview-note">{t("fw.archive.more", { count: entryCount - entries.length })}</p>}
        </details>
      </div>
    </Dialog>
  );
}
