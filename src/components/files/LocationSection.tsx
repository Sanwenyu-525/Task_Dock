//! 分区壳：标题 + 刷新/额外动作 + 加载/部分/空/错误四态，行渲染交给调用方。

import { useId, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import type { QueryState } from "./openFolderLocationText";

export default function LocationSection<T>({
  title, loading, error, empty, retryLabel, state, retry, showRefresh, partial, renderRow, extraActions, notice,
}: {
  title: MessageKey;
  loading: MessageKey;
  error: MessageKey;
  empty: MessageKey;
  retryLabel: MessageKey;
  state: QueryState<readonly T[]>;
  retry: () => void;
  showRefresh?: boolean;
  partial?: boolean;
  extraActions?: ReactNode;
  notice?: ReactNode;
  renderRow: (row: T) => ReactNode;
}) {
  const { t } = useLocale();
  const heading = useId();
  return (
    <section className="fw-dir-section" aria-labelledby={heading} aria-busy={state.status === "loading"}>
      <div className="fw-location-section-head">
        <span className="fw-empty-label" id={heading}>{t(title)}</span>
        <div className="fw-volume-actions">
          {extraActions}
          {showRefresh && state.status === "ready" && (
            <button type="button" className="btn" onClick={() => retry()}>{t("fw.dialog.refreshVolumes")}</button>
          )}
        </div>
      </div>
      {notice}
      {state.status === "loading" && <p className="fw-location-message" role="status">{t(loading)}</p>}
      {state.status === "ready" && (
        <>
          {partial && (
            <p className="fw-location-message fw-location-notice" role="status">
              <AlertTriangle size={12} aria-hidden="true" />{t("fw.dialog.volumesPartial")}
            </p>
          )}
          {state.data.length > 0 ? state.data.map(renderRow) : !partial && (
            <p className="fw-location-message">{t(empty)}</p>
          )}
        </>
      )}
      {state.status === "error" && (
        <div className="fw-location-error">
          <p className="fw-pick-error" role="alert"><AlertTriangle size={12} aria-hidden="true" />{t(error)}</p>
          <button type="button" className="btn" onClick={() => retry()}>{t(retryLabel)}</button>
        </div>
      )}
    </section>
  );
}
