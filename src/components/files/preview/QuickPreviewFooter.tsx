//! 快速预览底栏：快捷键提示 + 返回面板/编辑/默认打开/删除。

import { ExternalLink, Keyboard, PanelRightOpen, Pencil, Trash2 } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

interface Props {
  shortcutHint: string;
  canReturn: boolean;
  returning: boolean;
  canEdit: boolean;
  editing: boolean;
  busy: boolean;
  hasCurrent: boolean;
  allowDelete: boolean;
  deleting: boolean;
  onReturn: () => void;
  onEdit: () => void;
  onOpenDefault: () => void;
  onDelete: () => void;
}

export default function QuickPreviewFooter(props: Props) {
  const { t } = useLocale();
  const {
    shortcutHint,
    canReturn,
    returning,
    canEdit,
    editing,
    busy,
    hasCurrent,
    allowDelete,
    deleting,
    onReturn,
    onEdit,
    onOpenDefault,
    onDelete,
  } = props;

  return (
        <>
  <p
    className="fw-preview-shortcut-help"
    data-tip={shortcutHint}
  >
    <Keyboard size={13} aria-hidden="true" />
    <span className="fw-preview-shortcut-text">{shortcutHint}</span>
  </p>
  <div className="fw-preview-actions">
    {canReturn ? (
      <button
        type="button"
        className="btn"
        onClick={onReturn}
        disabled={busy}
        aria-busy={returning}
      >
        <PanelRightOpen size={13} aria-hidden="true" />
        {t(returning ? "fw.preview.returning" : "fw.preview.backToPanel")}
      </button>
    ) : null}
    {canEdit ? (
      <button type="button" className="btn" onClick={onEdit} disabled={busy} aria-busy={editing}>
        <Pencil size={13} aria-hidden="true" />
        {t("fw.action.edit")}
      </button>
    ) : null}
    <button
      type="button"
      className="btn"
      onClick={onOpenDefault}
      disabled={!hasCurrent || busy}
    >
      <ExternalLink size={13} aria-hidden="true" />
      {t("fw.preview.openDefault")}
    </button>
    {allowDelete && (
      <button
        type="button"
        className="btn danger"
        onClick={onDelete}
        disabled={!hasCurrent || busy}
        aria-busy={deleting}
      >
        <Trash2 size={13} aria-hidden="true" />
        {t("fw.action.delete")}
      </button>
    )}
  </div>
        </>
  );
}
