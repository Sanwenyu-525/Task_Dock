//! 对比摘要：逐状态计数、扫描进度、哈希对数与不完整提示。

import { useLocale } from "../../hooks/useLocale";
import type { CompareStatus, compareFolders } from "../../lib/filesWorkspace/folderCompare";
import { COMPARE_STATUS_ORDER, STATUS_KEY } from "./folderCompareTypes";

interface Props {
  counts: Record<CompareStatus, number>;
  loading: boolean;
  progress: { dirsVisited: number; filesScanned: number } | null;
  hashedPairs: number;
  complete: boolean;
  scanLimit: Awaited<ReturnType<typeof compareFolders>>["limit"];
  failedDirs: number;
}

export default function FolderCompareSummary(props: Props) {
  const { counts, loading, progress, hashedPairs, complete, scanLimit, failedDirs } = props;
  const { t } = useLocale();

  return (
    <>
    <div className="fw-compare-stats" role="status">
      {!loading && COMPARE_STATUS_ORDER.map(
        (status) =>
          counts[status] > 0 && (
            <span key={status} className={`fw-compare-stat is-${status}`}>
              {t(STATUS_KEY[status])} {counts[status]}
            </span>
          ),
      )}
      {progress && loading && (
        <span className="fw-compare-stat is-progress">
          {t("fw.compare.progress", { dirs: progress.dirsVisited, files: progress.filesScanned })}
        </span>
      )}
      {!loading && hashedPairs > 0 && (
        <span className="fw-compare-stat is-hashed">{t("fw.compare.hashedPairs", { count: hashedPairs })}</span>
      )}
    </div>

    {!complete && !loading && (
      <p className="fw-template-hint fw-compare-incomplete" role="alert">
        {t(scanLimit === "caseConflict" ? "fw.compare.caseConflict" : "fw.compare.incomplete")}
        {failedDirs > 0 ? ` · ${t("fw.compare.failedDirs", { count: failedDirs })}` : ""}
        {scanLimit === "budget" ? ` · ${t("fw.compare.truncated")}` : ""}
      </p>
    )}
    <p className="fw-template-hint">{t("fw.compare.safeCopyHint")}</p>
    </>
  );
}
