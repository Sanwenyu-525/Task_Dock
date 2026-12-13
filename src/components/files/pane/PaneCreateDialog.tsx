//! 新建目录 / 新建文件 / 重命名对话框。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：只负责命名事务的展示与输入，
//! 提交动作由窗格注入，避免对话框自己决定写入目录。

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
      open={dialog?.kind === "newDir" || dialog?.kind === "newFile" || dialog?.kind === "rename"}
      onClose={onClose}
      title={
        dialog?.kind === "newDir"
          ? t("fw.menu.newFolder")
          : dialog?.kind === "newFile"
            ? t("fw.menu.newFile")
            : t("fw.menu.rename")
      }
      size="sm"
      ariaLabel={dialog?.kind === "rename" ? t("fw.menu.rename") : t("fw.dialog.createTitle")}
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
        <span>{dialog?.kind === "rename" ? t("fw.dialog.newName") : t("fw.dialog.name")}</span>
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
