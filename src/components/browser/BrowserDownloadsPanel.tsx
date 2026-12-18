//! 下载记录侧栏：会话内下载记录（requested / finished / failed），支持打开文件、在文件夹中显示与清除。

import { X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n";
import { hostHintOf, useBrowserStore } from "./browserStore";
import type { BrowserDownloadRecord } from "../../lib/browser";

export interface BrowserDownloadsPanelProps {
  onClose: () => void;
}

type DownloadStateKey = "requested" | "finished" | "failed";

function stateKey(record: BrowserDownloadRecord): DownloadStateKey {
  if (record.state === "finished") return "finished";
  if (record.state === "failed") return "failed";
  return "requested";
}

const STATE_LABEL_KEYS: Record<DownloadStateKey, MessageKey> = {
  requested: "browser.downloadRequested",
  finished: "browser.downloadFinished",
  failed: "browser.downloadFailed",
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