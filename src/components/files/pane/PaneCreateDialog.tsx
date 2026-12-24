//! 新建文件对话框（仅 newFile）。
//! 新建文件夹 / 重命名已迁到与胶囊共用的行内编辑状态机（`useEntryNameEdit` +
//! `EntryNameInput`），不再走对话框；本组件只保留「新建文件」及其模板名输入。

import type { RefObject } from "react";
import { useLocale } from "../../../hooks/useLocale";
import { Dialog } from "../../ui/Dialog";
import type { PendingOp } from "./paneTypes";

export interface PaneCreateDialogProps {
  dialog: PendingOp | null;
  input: string;
  error: string | null;
  busy: boolean;
  nameRef: RefObject<HTMLInputElement | null>;
  onInput: (value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
}

export default function PaneCreateDialog({
  dialog,
  input,
  error,
  busy,
  nameRef,
  onInput,
  onSubmit,
  onClose,
}: PaneCreateDialogProps) {
  const { t } = useLocale();
  return (
    <Dialog
      open={dialog?.kind === "newFile"}
      onClose={onClose}
      title={t("fw.menu.newFile")}
      size="sm"
      ariaLabel={t("fw.dialog.createTitle")}
      footer={
        <>
          <button type="button" className="btn primary" disabled={busy || !input.trim()} onClick={onSubmit}>
            {t("common.confirm")}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      <label className="fw-dialog-field">
        <span>{t("fw.dialog.name")}</span>
        <input
          ref={nameRef}
          className="ws-input"
          value={input}
          disabled={busy}
          aria-invalid={Boolean(error)}
          autoFocus
          data-autofocus
          onChange={(e) => onInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) onSubmit();
          }}
        />
      </label>
      {error && <p className="fw-pick-error" role="alert">{error}</p>}
    </Dialog>
  );
}