//! 桌面层图标视图的内嵌弹层：删除确认、一键整理确认与带撤销动作的 Toast。

import { useLocale } from "../hooks/useLocale";
import type { DeleteConfirmState, LocalToastState, TidyPreviewState } from "./iconSurfaceModel";

interface Props {
  deleteConfirm: DeleteConfirmState | null;
  tidyPreview: TidyPreviewState | null;
  toast: LocalToastState | null;
  busy: boolean;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
  onCancelTidy: () => void;
  onConfirmTidy: () => void;
  onToastAction: () => void;
  onDismissToast: () => void;
}

export default function DesktopIconDialogs(props: Props) {
  const { t } = useLocale();
  const { deleteConfirm, tidyPreview, toast, busy } = props;
  return (
    <>
      {tidyPreview ? (
        <div
          className="dli-confirm"
          role="alertdialog"
          aria-modal="true"
          data-testid="desktop-layer-tidy-confirm"
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <div className="dli-confirm-title">
            {t("settings.desktopLayer.iconsTidyConfirmTitle", {
              count: tidyPreview.entries.length,
            })}
          </div>
          <div className="dli-confirm-note" data-testid="desktop-layer-tidy-summary">
            {t("settings.desktopLayer.iconsTidyConfirmNote", {
              dev: tidyPreview.counts.dev,
              docs: tidyPreview.counts.docs,
              apps: tidyPreview.counts.apps,
            })}
          </div>
          <div className="dli-confirm-actions">
            <button type="button" className="dli-confirm-btn" onClick={props.onCancelTidy}>
              {t("settings.desktopLayer.cancel")}
            </button>
            <button
              type="button"
              className="dli-confirm-btn is-primary"
              data-testid="desktop-layer-tidy-confirm-btn"
              disabled={busy}
              onClick={props.onConfirmTidy}
            >
              {t("settings.desktopLayer.iconsTidyConfirm")}
            </button>
          </div>
        </div>
      ) : null}

      {deleteConfirm ? (
        <div
          className="dli-confirm"
          role="alertdialog"
          aria-modal="true"
          data-testid="desktop-layer-delete-confirm"
          onClick={(event) => event.stopPropagation()}
          onContextMenu={(event) => {
            event.preventDefault();
            event.stopPropagation();
          }}
        >
          <div className="dli-confirm-title">
            {t("settings.desktopLayer.iconsDeleteConfirmTitle", {
              count: deleteConfirm.paths.length,
            })}
          </div>
          <div className="dli-confirm-note">
            {t("settings.desktopLayer.iconsDeleteConfirmNote")}
          </div>
          <div className="dli-confirm-actions">
            <button type="button" className="dli-confirm-btn" onClick={props.onCancelDelete}>
              {t("settings.desktopLayer.cancel")}
            </button>
            <button
              type="button"
              className="dli-confirm-btn is-danger"
              data-testid="desktop-layer-delete-confirm-btn"
              disabled={busy}
              onClick={props.onConfirmDelete}
            >
              {t("settings.desktopLayer.iconsDeleteConfirm")}
            </button>
          </div>
        </div>
      ) : null}

      {toast ? (
        <div
          className="dli-toast"
          role="status"
          data-testid="desktop-layer-toast"
          data-kind={toast.kind}
          onClick={(event) => event.stopPropagation()}
        >
          <span className="dli-toast-text">{toast.message}</span>
          {toast.actionLabel && toast.onAction ? (
            <button
              type="button"
              className="dli-toast-action"
              data-testid="desktop-layer-toast-action"
              onClick={props.onToastAction}
            >
              {toast.actionLabel}
            </button>
          ) : null}
          <button
            type="button"
            className="dli-toast-close"
            aria-label={t("settings.desktopLayer.iconsToastClose")}
            onClick={props.onDismissToast}
          >
            ×
          </button>
        </div>
      ) : null}
    </>
  );
}