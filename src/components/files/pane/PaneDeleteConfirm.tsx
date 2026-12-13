//! 删除确认对话框：回收站删除与永久删除共用一套确认，文案随永久标记切换。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：只负责确认界面，
//! 实际删除与撤销登记由窗格执行。

import { useLocale } from "../../../hooks/useLocale";
import { basename } from "../../../lib/filesWorkspace/pathUtils";
import { ConfirmDialog } from "../../ui/Dialog";
import type { PendingOp } from "./paneTypes";

export interface PaneDeleteConfirmProps {
  dialog: PendingOp | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export default function PaneDeleteConfirm({ dialog, onCancel, onConfirm }: PaneDeleteConfirmProps) {
  const { t } = useLocale();
  return (
    <ConfirmDialog
      open={dialog?.kind === "delete"}
      title={
        dialog?.permanent
          ? t("fw.dialog.deletePermanentTitle", { count: dialog?.paths?.length ?? 0 })
          : t("fw.dialog.deleteTitle", { count: dialog?.paths?.length ?? 0 })
      }
      detail={
        dialog?.deletePreview ? (
          <>
            <strong>{basename(dialog.paths?.[0] ?? "")}</strong><br />
            {t("fw.dialog.deleteBody")}
          </>
        ) : dialog?.permanent ? (
          t("fw.dialog.deletePermanentBody")
        ) : (
          t("fw.dialog.deleteBody")
        )
      }
      confirmLabel={dialog?.permanent ? t("fw.dialog.deletePermanentConfirm") : t("fw.dialog.deleteConfirm")}
      danger
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
