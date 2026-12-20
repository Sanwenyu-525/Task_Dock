//! 下载记录侧栏：进行中显示进度与取消，已结束支持打开/定位/清除，失败显示原因。

import { X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import { hostHintOf, useBrowserStore } from "./browserStore";
import type { BrowserDownloadRecord } from "../../lib/browser";
import {
  downloadPercent,
  formatBytes,
  interruptReasonKey,
  isActiveDownload,
} from "./downloadProgress";

export interface BrowserDownloadsPanelProps {
  onClose: () => void;
}

type DownloadStateKey = "requested" | "finished" | "failed" | "canceled";

function stateKey(record: BrowserDownloadRecord): DownloadStateKey {
  if (record.state === "finished") return "finished";
  if (record.state === "failed") return "failed";
  if (record.state === "canceled") return "canceled";
  return "requested";
}

const STATE_LABEL_KEYS: Record<DownloadStateKey, MessageKey> = {
  requested: "browser.downloadRequested",
  finished: "browser.downloadFinished",
  failed: "browser.downloadFailed",
  canceled: "browser.downloadCanceled",
};

export default function BrowserDownloadsPanel({ onClose }: BrowserDownloadsPanelProps) {
  const { t } = useLocale();
  const downloads = useBrowserStore((s) => s.downloads);
  const hasFinishedRecords = downloads.some((record) => record.state !== "requested");

  return (
    <aside className="browser-downloads-panel" aria-label={t("browser.downloadsTitle")}>
      <header className="browser-downloads-header">
        <h2 className="browser-downloads-title">{t("browser.downloadsTitle")}</h2>
        <button
          type="button"
          className="browser-icon-btn"
          aria-label={t("browser.downloadsClose")}
          title={t("browser.downloadsClose")}
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      {downloads.length === 0 ? (
        <p className="browser-downloads-empty">{t("browser.downloadsEmpty")}</p>
      ) : (
        <ul className="browser-downloads-list">
          {downloads.map((record) => {
            const state = stateKey(record);
            const active = isActiveDownload(record.state);
            const received = record.receivedBytes ?? 0;
            const total = record.totalBytes ?? 0;
            const percent = downloadPercent(record);
            const reasonKey = state === "failed" ? interruptReasonKey(record.interruptReason) : null;
            return (
              <li key={record.id} className="browser-download-item">
                <div className="browser-download-name" title={record.path || record.url}>
                  {record.fileName}
                </div>
                <div className="browser-download-meta">
                  <span className={`browser-download-state is-${state}`}>
                    {t(STATE_LABEL_KEYS[state])}
                  </span>
                  <span className="browser-download-host" title={record.url}>
                    {hostHintOf(record.url)}
                  </span>
                </div>
                {active && (
                  <div className="browser-download-progress-row">
                    <div
                      className={`browser-download-progress${percent === null ? " is-indeterminate" : ""}`}
                      role="progressbar"
                      aria-label={t("browser.downloadProgressAria")}
                      aria-valuemin={0}
                      aria-valuemax={percent === null ? undefined : total}
                      aria-valuenow={percent === null ? undefined : Math.min(received, total)}
                    >
                      <div
                        className="browser-download-progress-fill"
                        style={percent === null ? undefined : { width: `${percent}%` }}
                      />
                    </div>
                    <span className="browser-download-progress-text">
                      {percent === null
                        ? t("browser.downloadReceived", { size: formatBytes(received) })
                        : `${percent}% · ${formatBytes(received)} / ${formatBytes(total)}`}
                    </span>
                  </div>
                )}
                {reasonKey && (
                  <div className="browser-download-reason">{t(reasonKey)}</div>
                )}
                {active && (
                  <div className="browser-download-actions">
                    <button
                      type="button"
                      className="browser-text-btn browser-download-cancel"
                      onClick={() => void useBrowserStore.getState().cancelDownload(record.id)}
                    >
                      {t("browser.cancelDownload")}
                    </button>
                  </div>
                )}
                {state === "finished" && record.path && (
                  <div className="browser-download-actions">
                    <button
                      type="button"
                      className="browser-text-btn"
                      onClick={() => void useBrowserStore.getState().openDownload(record.path)}
                    >
                      {t("browser.openFile")}
                    </button>
                    <button
                      type="button"
                      className="browser-text-btn"
                      onClick={() => void useBrowserStore.getState().revealDownload(record.path)}
                    >
                      {t("browser.revealFile")}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {hasFinishedRecords && (
        <footer className="browser-downloads-footer">
          <button
            type="button"
            className="browser-text-btn"
            onClick={() => void useBrowserStore.getState().clearDownloads()}
          >
            {t("browser.clearDownloads")}
          </button>
        </footer>
      )}
    </aside>
  );
}