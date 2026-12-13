import {
  ArrowLeftRight,
  ClipboardCopy,
  Copy,
  Eye,
  ExternalLink,
  FolderOpen,
  ListChecks,
  Move,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

export type PaneEditKind = "text" | "docx" | "external";

type PaneSelectionActionsProps = {
  editKind: PaneEditKind | null;
  hasEditableEntry: boolean;
  single: boolean;
  multiple: boolean;
  singleIsDir: boolean;
  hideOpenPreview: boolean;
  totalPanes: number;
  onEdit: () => void;
  onOpen: () => void;
  onPreview: () => void;
  onReveal: () => void;
  onCopyPath: () => void;
  onSendToShelf: () => void;
  onPutClipboard: (mode: "copy" | "cut") => void;
  onCrossPane: (mode: "move") => void;
  onDeleteSelected: () => void;
  onBatchRename: () => void;
};

/** 选中操作条按钮组：按单选/多选与编辑可用性切换动作，容器与计数保留在调用方。 */
export default function PaneSelectionActions({
  editKind,
  hasEditableEntry,
  single,
  multiple,
  singleIsDir,
  hideOpenPreview,
  totalPanes,
  onEdit,
  onOpen,
  onPreview,
  onReveal,
  onCopyPath,
  onSendToShelf,
  onPutClipboard,
  onCrossPane,
  onDeleteSelected,
  onBatchRename,
}: PaneSelectionActionsProps) {
  const { t } = useLocale();

  return (
    <>
      {editKind && hasEditableEntry && (
        <button
          type="button"
          className="fw-selection-btn"
          aria-label={t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}
          data-tip={t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}
          onClick={onEdit}
        >
          <Pencil size={13} aria-hidden="true" />
          <span>{t(editKind === "external" ? "fw.action.editExternal" : "fw.action.edit")}</span>
        </button>
      )}

      {single && !hideOpenPreview && (
        <>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.open")}
            onClick={onOpen}
            data-tip={t("fw.action.open")}
          >
            <FolderOpen size={13} aria-hidden="true" />
            <span>{t("fw.action.open")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.preview")}
            disabled={singleIsDir}
            onClick={onPreview}
            data-tip={t("fw.action.preview")}
          >
            <Eye size={13} aria-hidden="true" />
            <span>{t("fw.action.preview")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.reveal")}
            onClick={onReveal}
            data-tip={t("fw.action.reveal")}
          >
            <ExternalLink size={13} aria-hidden="true" />
            <span>{t("fw.action.reveal")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.copyPath")}
            onClick={onCopyPath}
            data-tip={t("fw.action.copyPath")}
          >
            <ClipboardCopy size={13} aria-hidden="true" />
            <span>{t("fw.action.copyPath")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.toShelf")}
            onClick={onSendToShelf}
            data-tip={t("fw.action.toShelf")}
          >
            <Send size={13} aria-hidden="true" />
            <span>{t("fw.action.toShelf")}</span>
          </button>
        </>
      )}

      {multiple && (
        <>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.copy")}
            onClick={() => onPutClipboard("copy")}
            data-tip={t("fw.action.copy")}
          >
            <Copy size={13} aria-hidden="true" />
            <span>{t("fw.action.copy")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.cut")}
            onClick={() => onPutClipboard("cut")}
            data-tip={t("fw.action.cut")}
          >
            <Move size={13} aria-hidden="true" />
            <span>{t("fw.action.cut")}</span>
          </button>
          {totalPanes > 1 && (
            <button
              type="button"
              className="fw-selection-btn"
              aria-label={t("fw.action.moveTo")}
              onClick={() => onCrossPane("move")}
              data-tip={t("fw.action.moveTo")}
            >
              <ArrowLeftRight size={13} aria-hidden="true" />
              <span>{t("fw.action.moveTo")}</span>
            </button>
          )}
          <button
            type="button"
            className="fw-selection-btn is-danger"
            aria-label={t("fw.action.delete")}
            onClick={onDeleteSelected}
            data-tip={t("fw.action.delete")}
          >
            <Trash2 size={13} aria-hidden="true" />
            <span>{t("fw.action.delete")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.batchRename")}
            onClick={onBatchRename}
            data-tip={t("fw.action.batchRename")}
          >
            <ListChecks size={13} aria-hidden="true" />
            <span>{t("fw.action.batchRename")}</span>
          </button>
          <button
            type="button"
            className="fw-selection-btn"
            aria-label={t("fw.action.toShelf")}
            onClick={onSendToShelf}
            data-tip={t("fw.action.toShelf")}
          >
            <Send size={13} aria-hidden="true" />
            <span>{t("fw.action.toShelf")}</span>
          </button>
        </>
      )}
    </>
  );
}
