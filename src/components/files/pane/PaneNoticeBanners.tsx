import { RotateCcw } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";

type PaneSearchStatus = {
  error?: string | null;
  scanned: number;
  hitCount: number;
  truncated: boolean;
  failedDirs: number;
};

type PaneNoticeBannersProps = {
  pagingStalled: boolean;
  onRefresh: () => void;
  searchRunning: boolean;
  searchIncomplete: boolean;
  searchFailed: boolean;
  paneSearch: PaneSearchStatus;
  locale: string;
  onRetrySearch: () => void;
  onCancelSearch: () => void;
  limitReached: boolean;
  loadedCount: number;
  onFocusSearch: () => void;
  refreshError: string | null;
  onRetryRefresh: () => void;
};

/**
 * 窗格内容区顶部提示条：分页停滞、完整目录搜索状态（进行中/不完整/失败）、
 * 前端安全上限、手动刷新失败。全部不阻断列表，只如实提示并可重试。
 */
export default function PaneNoticeBanners({
  pagingStalled,
  onRefresh,
  searchRunning,
  searchIncomplete,
  searchFailed,
  paneSearch,
  locale,
  onRetrySearch,
  onCancelSearch,
  limitReached,
  loadedCount,
  onFocusSearch,
  refreshError,
  onRetryRefresh,
}: PaneNoticeBannersProps) {
  const { t } = useLocale();
  const zh = locale.startsWith("zh");

  return (
    <>
      {/* 分页停滞警示：不阻断列表与已有操作，仅提示目录未读完、可刷新重试。 */}
      {pagingStalled && (
        <div className="fw-paging-stalled" role="status" aria-live="polite">
          <span className="fw-paging-stalled-text">{t("fw.status.pagingStalled")}</span>
          <button
            type="button"
            className="fw-paging-stalled-refresh"
            onClick={onRefresh}
            data-tip={t("fw.pane.refresh")}
          >
            <RotateCcw size={12} aria-hidden="true" />
            {t("fw.menu.refresh")}
          </button>
        </div>
      )}

      {/* 完整目录搜索状态：进行中给进度与取消；不完整/失败如实提示，绝不静默截断。 */}
      {(searchRunning || searchIncomplete || searchFailed) && (
        <div className="fw-paging-stalled" role="status" aria-live="polite">
          <span className="fw-paging-stalled-text">
            {searchFailed
              ? zh
                ? `搜索未完成：${paneSearch.error ?? ""}`
                : `Search incomplete: ${paneSearch.error ?? ""}`
              : searchRunning
                ? zh
                  ? `正在搜索完整目录… 已扫描 ${paneSearch.scanned.toLocaleString()} 项`
                  : `Searching the full folder… ${paneSearch.scanned.toLocaleString()} scanned`
                : zh
                  ? paneSearch.truncated
                    ? `搜索结果不完整：已达到 ${paneSearch.hitCount.toLocaleString()} 条上限或目录未读完，请缩小搜索范围`
                    : `搜索结果不完整：${paneSearch.failedDirs} 个目录读取失败`
                  : paneSearch.truncated
                    ? `Incomplete results: reached ${paneSearch.hitCount.toLocaleString()} limit or folder not fully read`
                    : `Incomplete results: ${paneSearch.failedDirs} folders failed to read`}
          </span>
          <button type="button" className="fw-paging-stalled-refresh" onClick={searchFailed ? onRetrySearch : onCancelSearch}>
            {searchFailed ? t("common.retry") : zh ? "取消搜索" : "Cancel search"}
          </button>
        </div>
      )}

      {/* 达到前端安全上限：已加载内容保持不变，提供完整目录搜索入口。 */}
      {limitReached && (
        <div className="fw-paging-stalled" role="status" aria-live="polite">
          <span className="fw-paging-stalled-text">
            {zh
              ? `已加载 ${loadedCount.toLocaleString()} 项，达到前端安全上限；已加载内容保持不变，请用搜索查找其余文件。`
              : `Loaded ${loadedCount.toLocaleString()} entries (frontend limit); loaded items are kept — use search for the rest.`}
          </span>
          <button type="button" className="fw-paging-stalled-refresh" onClick={onFocusSearch}>
            {zh ? "搜索完整目录" : "Search this folder"}
          </button>
        </div>
      )}

      {/* 手动刷新失败：保留已有列表，行内给出错误与重试（不整块报错、不变空目录）。 */}
      {refreshError !== null && (
        <div className="fw-refresh-error" role="alert">
          <span className="fw-refresh-error-text">{t("fw.refresh.failed", { error: refreshError })}</span>
          <button type="button" className="btn sm" onClick={onRetryRefresh}>
            {t("common.retry")}
          </button>
        </div>
      )}
    </>
  );
}
