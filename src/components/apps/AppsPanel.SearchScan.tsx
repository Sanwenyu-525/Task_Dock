//! 完整应用中心 · 搜索无已配置匹配时的「扫描本机」区（视图层）。
//!
//! 与胶囊应用面板 `AppsLite.SearchScan` 共用 `hooks/useAppDiscoveryScan` 内核
//! （扫描状态 / 匹配口径 / 添加与恢复同一条路径），本文件只负责完整页面的
//! 样式结构与 Toast 反馈，不另写一套扫描或保存逻辑。

import { RefreshCw, Search } from "lucide-react";
import Spinner from "../ui/Spinner";
import AppIcon from "../ui/AppIcon";
import { EmptyState } from "../ui";
import { errorMessage } from "../../lib/errors";
import type { DiscoveredApp } from "../../lib/navigation";
import type { MessageKey, MessageParams } from "../../i18n";
import { useLocale } from "../../hooks/useLocale";
import { useAppDiscoveryScan } from "../../hooks/useAppDiscoveryScan";
import { useUiStore } from "../../store/useUiStore";
import type { ScanProgress } from "../../store/useNavigationStore";

export interface AppsPanelSearchScanProps {
  /** 当前搜索词（已保证非空）。 */
  query: string;
  onClearSearch: () => void;
}

function progressLabel(
  progress: ScanProgress,
  tr: (key: MessageKey, params?: MessageParams) => string,
): string {
  const found = tr("apps.scanProgressFound", { count: progress.discovered });
  if (progress.sourcesTotal <= 0) return found;
  return `${found}${tr("apps.scanProgressSources", {
    done: progress.sourcesDone,
    total: progress.sourcesTotal,
  })}`;
}

export default function AppsPanelSearchScan({ query, onClearSearch }: AppsPanelSearchScanProps) {
  const { t: tr } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  const scan = useAppDiscoveryScan(query);
  const {
    scanState,
    scanningNow,
    hasScanResult,
    resultIncomplete,
    scanError,
    scanCancelled,
    scanProgress,
    scanIssue,
    matched,
    shown,
    hiddenAdvanced,
    showAdvanced,
    toggleAdvanced,
    savedByKey,
    rowBusy,
    cancelBusy,
    startScan,
    cancelCurrent,
    addDiscovered,
  } = scan;

  async function add(app: DiscoveredApp) {
    const outcome = await addDiscovered(app);
    if (outcome.status === "busy") return;
    if (outcome.status === "failed") {
      showToast(
        tr("apps.scanAddFailed", { name: app.display_name, error: errorMessage(outcome.error) }),
        { kind: "error" },
      );
      return;
    }
    const name = outcome.target.display_name;
    const kind = outcome.refresh === "ok" ? "success" : "warning";
    if (outcome.effect === "restored") {
      showToast(
        outcome.refresh === "ok"
          ? tr("apps.scanRestored", { name })
          : tr("apps.scanRestoredStale", { name }),
        { kind },
      );
      return;
    }
    showToast(
      outcome.refresh === "ok"
        ? tr("apps.scanAdded", { name })
        : tr("apps.scanAddedStale", { name }),
      { kind },
    );
  }

  const trimmedQuery = query.trim();
  const progressText = scanProgress ? progressLabel(scanProgress, tr) : "";
  const rescanButton = (
    <button type="button" className="btn sm" onClick={() => void startScan()}>
      <RefreshCw size={12} aria-hidden="true" /> {tr("apps.scanRescan")}
    </button>
  );
  const clearButton = (
    <button type="button" className="btn sm" onClick={onClearSearch}>
      {tr("apps.scanClearSearch")}
    </button>
  );

  return (
    <section className="apps-scan" role="region" aria-label={tr("apps.scanRegion")}>
      {scanningNow && (
        <div className="apps-scan-status" role="status">
          <Spinner size={13} aria-hidden="true" />
          <span className="apps-scan-status-text">{tr("apps.scanning")}</span>
          {progressText && <span className="apps-scan-progress">{progressText}</span>}
          <button
            type="button"
            className="btn sm"
            disabled={cancelBusy}
            onClick={() => void cancelCurrent()}
          >
            {cancelBusy ? tr("apps.scanCancelling") : tr("apps.scanCancel")}
          </button>
        </div>
      )}

      {!scanningNow && scanError && (
        <div className="apps-scan-status is-error" role="alert">
          <span className="apps-scan-status-text">
            {tr("apps.scanFailed", { error: scanError })}
          </span>
          <button type="button" className="btn sm" onClick={() => void startScan()}>
            {hasScanResult ? tr("apps.scanRescan") : tr("apps.scanRetry")}
          </button>
          {!hasScanResult && clearButton}
        </div>
      )}

      {!scanningNow && !scanError && hasScanResult && resultIncomplete && matched.length > 0 && (
        <div className="apps-scan-status" role="status">
          <span className="apps-scan-status-text">
            {scanCancelled
              ? tr("apps.scanCancelled")
              : scanIssue || tr("apps.scanIncomplete")}
          </span>
          {rescanButton}
        </div>
      )}

      {!scanningNow && scanState === "unscanned" && (
        <EmptyState
          icon={<Search size={22} aria-hidden="true" />}
          title={tr("apps.scanNoMatchTitle", { query: trimmedQuery })}
          hint={tr("apps.scanIntro")}
          action={
            <div className="apps-scan-actions">
              <button
                type="button"
                className="btn primary sm"
                onClick={() => void startScan()}
              >
                <RefreshCw size={13} aria-hidden="true" /> {tr("apps.scanLocal")}
              </button>
              {clearButton}
            </div>
          }
        />
      )}

      {!scanningNow && scanCancelled && !hasScanResult && !scanError && (
        <div role="status">
          <EmptyState
            icon={<Search size={22} aria-hidden="true" />}
            title={tr("apps.scanCancelledEmpty")}
            action={
              <div className="apps-scan-actions">
                {rescanButton}
                {clearButton}
              </div>
            }
          />
        </div>
      )}

      {shown.length > 0 && (
        <div className="apps-scan-result">
          <div className="apps-scan-result-head">
            <span className="apps-scan-count" role="status">
              {tr("apps.scanFound", { count: matched.length })}
            </span>
            {hiddenAdvanced > 0 && (
              <button type="button" className="apps-scan-advanced" onClick={toggleAdvanced}>
                {showAdvanced
                  ? tr("apps.scanHideAdvanced")
                  : tr("apps.scanShowAdvanced", { count: hiddenAdvanced })}
              </button>
            )}
          </div>
          <div className="apps-scan-list">
            {shown.map((app) => {
              const saved = savedByKey.get(app.app_key);
              const already = Boolean(saved && !saved.hidden);
              const restore = Boolean(saved && saved.hidden);
              const busy = rowBusy === app.app_key;
              return (
                <div key={app.app_key} className="apps-scan-row">
                  <AppIcon appKey={app.app_key} name={app.display_name} size={28} />
                  <span className="apps-scan-name" data-tip={app.display_name}>
                    {app.display_name}
                  </span>
                  {already ? (
                    <span className="apps-scan-added">{tr("apps.scanAlreadyAdded")}</span>
                  ) : (
                    <button
                      type="button"
                      className={`btn sm${restore ? "" : " primary"}`}
                      disabled={rowBusy !== null}
                      aria-label={
                        restore
                          ? tr("apps.scanRestoreAria", { name: app.display_name })
                          : tr("apps.scanAddAria", { name: app.display_name })
                      }
                      onClick={() => void add(app)}
                    >
                      {busy
                        ? tr(restore ? "apps.scanRestoring" : "apps.scanAdding")
                        : tr(restore ? "apps.scanRestore" : "apps.scanAdd")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!scanningNow && !scanError && hasScanResult && matched.length === 0 && (
        <div role="status">
          <EmptyState
            icon={<Search size={22} aria-hidden="true" />}
            title={
              resultIncomplete
                ? tr("apps.scanNoMatchPartial", { query: trimmedQuery })
                : tr("apps.scanNoMatch", { query: trimmedQuery })
            }
            action={
              <div className="apps-scan-actions">
                {rescanButton}
                {clearButton}
              </div>
            }
          />
        </div>
      )}
    </section>
  );
}