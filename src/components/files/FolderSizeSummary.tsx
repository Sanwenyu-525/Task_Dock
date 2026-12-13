//! 目录详细信息和卷详情共用的只读大小统计；仅用户启动，离开时真实取消。

import { useEffect, useRef, useState } from "react";
import { resourceDiskAnalyze, resourceDiskCancel, type ResourceDiskScanReport } from "../../lib/bridge";
import { useLocale } from "../../hooks/useLocale";
import { localizedErrorMessage } from "../../i18n/errors";
import { formatBytes } from "../../lib/clipboardUi";
import "./folder-size-summary.css";

interface Props {
  path: string;
  active?: boolean;
}

export default function FolderSizeSummary({ path, active = true }: Props) {
  const { t, locale } = useLocale();
  const [snapshot, setSnapshot] = useState<{ path: string; report: ResourceDiskScanReport } | null>(null);
  const [loading, setLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const supported = /^[a-z]:[\\/]/i.test(path.trim());
  const report = snapshot?.path === path ? snapshot.report : null;

  useEffect(() => {
    setSnapshot(null);
    setError(null);
    setLoading(false);
    setCancelling(false);
    return () => {
      generationRef.current += 1;
      const id = pendingRef.current;
      pendingRef.current = null;
      // 卸载后无法再展示取消错误；后端仍受协作时间预算、条目和深度上限约束。
      if (id) void resourceDiskCancel(id).catch(() => undefined);
    };
  }, [path, active]);

  async function scan() {
    if (!active || !supported || pendingRef.current) return;
    const id = crypto.randomUUID();
    const generation = ++generationRef.current;
    pendingRef.current = id;
    setLoading(true);
    setCancelling(false);
    setSnapshot(null);
    setError(null);
    try {
      const result = await resourceDiskAnalyze(path, id);
      if (generation === generationRef.current) {
        setSnapshot({ path, report: result });
        setError(null);
      }
    } catch (reason) {
      if (generation === generationRef.current) setError(localizedErrorMessage(reason));
    } finally {
      if (generation === generationRef.current) {
        pendingRef.current = null;
        setLoading(false);
        setCancelling(false);
      }
    }
  }

  async function cancel() {
    const id = pendingRef.current;
    if (!id || cancelling) return;
    const generation = generationRef.current;
    setCancelling(true);
    setError(null);
    try {
      await resourceDiskCancel(id);
    } catch (reason) {
      if (generation === generationRef.current && pendingRef.current === id) {
        setCancelling(false);
        setError(localizedErrorMessage(reason));
      }
    }
  }

  const partial = report && (report.cancelled || report.truncated || report.skippedErrors > 0 || report.skippedLinks > 0 || (report.excludedProtected ?? 0) > 0);
  return (
    <section className="fw-folder-size" aria-label={t("fw.folderSize.title")} aria-busy={loading}>
      <div className="fw-folder-size-actions">
        <strong>{t("fw.folderSize.title")}</strong>
        {supported && (
          <button type="button" className="btn" disabled={!active || loading} onClick={() => void scan()}>
            {t(report ? "fw.folderSize.recalculate" : "fw.folderSize.calculate")}
          </button>
        )}
        {loading && (
          <button type="button" className="btn" disabled={cancelling} onClick={() => void cancel()}>
            {t(cancelling ? "fw.folderSize.cancelling" : "common.cancel")}
          </button>
        )}
      </div>
      <p className="fw-folder-size-hint">{t(supported ? "fw.folderSize.scope" : "fw.folderSize.unsupported")}</p>
      {loading && (
        <div className="fw-folder-size-progress">
          <progress aria-label={t("fw.folderSize.scanning")} />
          <span>{t("fw.folderSize.scanning")}</span>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <p role="status" className="fw-folder-size-result">
            {t(report.cancelled ? "fw.folderSize.cancelled" : partial ? "fw.folderSize.partial" : "fw.folderSize.complete")}
          </p>
          <dl className="fw-props">
            <div><dt>{t("fw.props.size")}</dt><dd>{formatBytes(report.totalBytes)} ({t("fw.folderSize.bytes", { count: report.totalBytes.toLocaleString(locale) })})</dd></div>
            <div><dt>{t("fw.folderSize.files")}</dt><dd>{report.totalFiles.toLocaleString(locale)}</dd></div>
            <div><dt>{t("fw.folderSize.directories")}</dt><dd>{report.totalDirs.toLocaleString(locale)}</dd></div>
            <div><dt>{t("fw.folderSize.inaccessible")}</dt><dd>{report.skippedErrors.toLocaleString(locale)}</dd></div>
            <div><dt>{t("fw.folderSize.links")}</dt><dd>{report.skippedLinks.toLocaleString(locale)}</dd></div>
          </dl>
          <p className="fw-folder-size-hint">{t("fw.folderSize.snapshot", { seconds: (report.elapsedMs / 1000).toFixed(1) })}</p>
          {(report.excludedProtected ?? 0) > 0 && <p className="fw-folder-size-hint">{t("fw.folderSize.protected")}</p>}
        </>
      )}
    </section>
  );
}
