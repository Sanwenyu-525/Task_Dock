//! 胶囊应用面板 · 搜索无已配置匹配时的「扫描本机」区（视图层）。
//!
//! 用户搜索的应用没出现在已配置快捷应用里时，不必先跳到完整「添加应用」页：
//! 在这里点「扫描本机应用」→ 看真实进度 / 可取消 → 从扫描结果里直接添加
//! （或恢复已隐藏的目标）。扫描状态、匹配口径与添加/恢复逻辑走共享内核
//! `hooks/useAppDiscoveryScan`（完整应用中心的同名兜底也消费它），本文件只负责
//! 胶囊样式与底部 flash 文案。

import { RefreshCw, Search } from "lucide-react";
import Spinner from "../ui/Spinner";
import AppIcon from "../ui/AppIcon";
import { errorMessage } from "../../lib/errors";
import type { DiscoveredApp } from "../../lib/navigation";
import type { MessageKey, MessageParams } from "../../i18n";
import { useLocale } from "../../hooks/useLocale";
import { useAppDiscoveryScan } from "../../hooks/useAppDiscoveryScan";
import type { ScanProgress } from "../../store/useNavigationStore";

export interface AppsLiteSearchScanProps {
  /** 当前搜索词（已保证非空）。 */
  query: string;
  /** 与一级面板共用的底部 flash 提示。 */
  onNotice: (message: string) => void;
}

function progressLabel(
  progress: ScanProgress,
  tr: (key: MessageKey, params?: MessageParams) => string,
): string {
  const found = tr("capsule.apps.scanProgressFound", { count: progress.discovered });
  if (progress.sourcesTotal <= 0) return found;
  return `${found}${tr("capsule.apps.scanProgressSources", {
    done: progress.sourcesDone,
    total: progress.sourcesTotal,
  })}`;
}

export default function AppsLiteSearchScan({ query, onNotice }: AppsLiteSearchScanProps) {
  const { t } = useLocale();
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
      onNotice(
        t("capsule.apps.scanAddFailed", {
          name: app.display_name,
          error: errorMessage(outcome.error),
        }),
      );
      return;
    }
    const name = outcome.target.display_name;
    if (outcome.effect === "restored") {
      onNotice(
        outcome.refresh === "ok"
          ? t("capsule.apps.restored", { name })
          : t("capsule.apps.restoredStale"),
      );
      return;
    }
    onNotice(
      outcome.refresh === "ok"
        ? t("capsule.apps.scanAdded", { name })
        : t("capsule.apps.scanAddedStale", { name }),
    );
  }

  const trimmedQuery = query.trim();
  const progressText = scanProgress ? progressLabel(scanProgress, t) : "";

  return (
    <div className="cap-scan" role="region" aria-label={t("capsule.apps.scanRegion")}>
      {scanningNow && (
        <div className="cap-scan-status" role="status">
          <Spinner size={13} aria-hidden="true" />
          <span className="cap-scan-status-text">{t("capsule.apps.scanningLocal")}</span>
          {progressText && <span className="cap-scan-progress">{progressText}</span>}
          <button
            type="button"
            className="cap-mini"
            disabled={cancelBusy}
            onClick={() => void cancelCurrent()}
          >
            {cancelBusy ? t("capsule.apps.scanCancelling") : t("capsule.apps.scanCancel")}
          </button>
        </div>
      )}

      {!scanningNow && scanError && (
        <div className="cap-scan-status is-error" role="alert">
          <span className="cap-scan-status-text">
            {t("capsule.apps.scanFailed", { error: scanError })}
          </span>
          <button type="button" className="cap-mini" onClick={() => void startScan()}>
            {hasScanResult ? t("capsule.apps.scanRescan") : t("capsule.apps.scanRetry")}
          </button>
        </div>
      )}

      {!scanningNow && !scanError && hasScanResult && resultIncomplete && matched.length > 0 && (
        <div className="cap-scan-status" role="status">
          <span className="cap-scan-status-text">
            {scanCancelled
              ? t("capsule.apps.scanCancelled")
              : scanIssue || t("capsule.apps.scanIncomplete")}
          </span>
          <button type="button" className="cap-mini" onClick={() => void startScan()}>
            {t("capsule.apps.scanRescan")}
          </button>
        </div>
      )}

      {!scanningNow && scanState === "unscanned" && (
        <div className="cap-empty cap-empty--centered">
          <Search size={20} strokeWidth={1.6} aria-hidden="true" />
          <p>{t("capsule.apps.emptySearch")}</p>
          <button type="button" className="cap-mini is-primary" onClick={() => void startScan()}>
            <RefreshCw size={12} aria-hidden="true" />
            {t("capsule.apps.scanLocal")}
          </button>
        </div>
      )}

      {!scanningNow && scanCancelled && !hasScanResult && !scanError && (
        <div className="cap-empty cap-empty--centered" role="status">
          <Search size={20} strokeWidth={1.6} aria-hidden="true" />
          <p>{t("capsule.apps.scanCancelledEmpty")}</p>
          <button type="button" className="cap-mini" onClick={() => void startScan()}>
            <RefreshCw size={12} aria-hidden="true" />
            {t("capsule.apps.scanRescan")}
          </button>
        </div>
      )}

      {shown.length > 0 && (
        <div className="cap-scan-result">
          <div className="cap-scan-result-head">
            <span className="cap-scan-count" role="status">
              {t("capsule.apps.scanFound", { count: matched.length })}
            </span>
            {hiddenAdvanced > 0 && (
              <button
                type="button"
                className="cap-link cap-scan-advanced"
                onClick={toggleAdvanced}
              >
                {showAdvanced
                  ? t("capsule.apps.scanHideAdvanced")
                  : t("capsule.apps.scanShowAdvanced", { count: hiddenAdvanced })}
              </button>
            )}
          </div>
          <div className="cap-scan-list">
            {shown.map((app) => {
              const saved = savedByKey.get(app.app_key);
              const already = Boolean(saved && !saved.hidden);
              const restore = Boolean(saved && saved.hidden);
              const busy = rowBusy === app.app_key;
              return (
                <div key={app.app_key} className="cap-card cap-scan-row">
                  <AppIcon appKey={app.app_key} name={app.display_name} size={24} />
                  <span className="cap-scan-name" data-tip={app.display_name}>
                    {app.display_name}
                  </span>
                  {already ? (
                    <span className="cap-scan-added">{t("capsule.apps.scanAlreadyAdded")}</span>
                  ) : (
                    <button
                      type="button"
                      className={`cap-mini${restore ? "" : " is-primary"}`}
                      disabled={rowBusy !== null}
                      aria-label={
                        restore
                          ? t("capsule.apps.restoreAria", { name: app.display_name })
                          : t("capsule.apps.scanAddAria", { name: app.display_name })
                      }
                      onClick={() => void add(app)}
                    >
                      {busy
                        ? t(restore ? "capsule.apps.restoring" : "capsule.apps.scanAdding")
                        : t(restore ? "capsule.apps.scanRestore" : "capsule.apps.scanAdd")}
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {!scanningNow && !scanError && hasScanResult && matched.length === 0 && (
        <div className="cap-empty cap-empty--centered" role="status">
          <Search size={20} strokeWidth={1.6} aria-hidden="true" />
          <p>
            {resultIncomplete
              ? t("capsule.apps.scanNoMatchPartial", { query: trimmedQuery })
              : t("capsule.apps.scanNoMatch", { query: trimmedQuery })}
          </p>
          <button type="button" className="cap-mini" onClick={() => void startScan()}>
            <RefreshCw size={12} aria-hidden="true" />
            {t("capsule.apps.scanRescan")}
          </button>
        </div>
      )}
    </div>
  );
}