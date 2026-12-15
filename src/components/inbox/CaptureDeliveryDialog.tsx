//! 收集箱 → 暂存分区投递对话框。
//!
//! 目标分区由用户显式选择；同一条捕获重复投递到同一分区由后端幂等。
//! 走批量投递命令：结果按 新建 / 已投递 / 失败 分区展示，失败项可单独重试，
//! 重试只重发失败 id，已成功项不重跑。对话框只负责选择与结果汇总，不修改
//! 捕获正文或状态；附件仍留在原收集箱条目，不随投递迁移。

import { useEffect, useMemo, useState } from "react";
import { FolderInput, RotateCcw } from "lucide-react";
import Spinner from "../ui/Spinner";
import { Dialog, Select } from "../ui";
import { useLocale } from "../../hooks/useLocale";
import {
  shelfGroups,
  quickCaptureBatchDeliver,
  type CaptureBatchDeliveryReport,
  type ShelfGroup,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";

export interface CaptureDeliverySummary {
  delivered: number;
  duplicate: number;
  failed: number;
}

export interface CaptureDeliveryDialogProps {
  open: boolean;
  captureIds: string[];
  onClose: () => void;
  onDone?: (summary: CaptureDeliverySummary) => void;
}

function mergeReports(
  prev: CaptureBatchDeliveryReport | null,
  next: CaptureBatchDeliveryReport,
): CaptureBatchDeliveryReport {
  if (!prev) return next;
  const freshIds = new Set(next.items.map((item) => item.capture_id));
  const kept = prev.items.filter((item) => !freshIds.has(item.capture_id));
  const items = [...kept, ...next.items];
  return {
    requested: items.length,
    delivered: items.filter((item) => item.status === "delivered").length,
    duplicate: items.filter((item) => item.status === "duplicate").length,
    failed: items.filter((item) => item.status === "failed").length,
    items,
  };
}

export default function CaptureDeliveryDialog({
  open,
  captureIds,
  onClose,
  onDone,
}: CaptureDeliveryDialogProps) {
  const { t } = useLocale();
  const [groups, setGroups] = useState<ShelfGroup[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [groupId, setGroupId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<CaptureBatchDeliveryReport | null>(null);

  useEffect(() => {
    if (!open) return;
    setGroupId("");
    setBusy(false);
    setError(null);
    setReport(null);
    let cancelled = false;
    setLoadingGroups(true);
    shelfGroups()
      .then((loaded) => {
        if (cancelled) return;
        setGroups(loaded);
        if (loaded.length === 1) setGroupId(loaded[0].id);
      })
      .catch((e) => {
        if (cancelled) return;
        setError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setLoadingGroups(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const failedItems = useMemo(
    () => (report ? report.items.filter((item) => item.status === "failed") : []),
    [report],
  );

  const runBatch = async (ids: string[]) => {
    if (!groupId || ids.length === 0) return;
    setBusy(true);
    setError(null);
    try {
      const next = await quickCaptureBatchDeliver(ids, groupId);
      const merged = mergeReports(report, next);
      setReport(merged);
      if (merged.failed === 0) {
        onDone?.({ delivered: merged.delivered, duplicate: merged.duplicate, failed: 0 });
        onClose();
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const submit = async () => {
    await runBatch(captureIds);
  };

  const retryFailed = async () => {
    await runBatch(failedItems.map((item) => item.capture_id));
  };

  const summary: CaptureDeliverySummary = report
    ? { delivered: report.delivered, duplicate: report.duplicate, failed: report.failed }
    : { delivered: 0, duplicate: 0, failed: 0 };

  const handleClose = () => {
    // 已有投递结果时按汇总回调一次；未提交过直接关闭。
    if (report && report.requested > 0) onDone?.(summary);
    onClose();
  };

  return (
    <Dialog open={open} title={t("capture.deliver.title")} onClose={handleClose}>
      {loadingGroups ? (
        <p className="capture-deliver-loading">
          <Spinner size={14} /> {t("capture.focus.loadingMore")}
        </p>
      ) : groups.length === 0 ? (
        <p className="capture-deliver-empty">{t("capture.deliver.empty")}</p>
      ) : (
        <div className="capture-deliver-body">
          <p className="capture-deliver-hint">{t("capture.deliver.hint")}</p>
          <div className="capture-deliver-field">
            <span>{t("capture.deliver.target")}</span>
            {/* 目标分区用全局 Select：原生下拉在深色/预设下不可着色。 */}
            <Select
              block
              ariaLabel={t("capture.deliver.target")}
              placeholder={t("select.placeholder")}
              value={groupId}
              disabled={busy}
              options={groups.map((group) => ({ value: group.id, label: group.name }))}
              onChange={setGroupId}
            />
          </div>

          {report && (
            <div className="capture-deliver-result" role="status">
              <p>
                {t("capture.deliver.summary", {
                  delivered: report.delivered,
                  duplicate: report.duplicate,
                  failed: report.failed,
                })}
              </p>
              {failedItems.length > 0 && (
                <ul className="capture-deliver-failed">
                  {failedItems.map((item) => (
                    <li key={item.capture_id}>
                      <span className="capture-deliver-failed-id">{item.capture_id}</span>
                      {item.reason ? (
                        <span className="capture-deliver-failed-reason">{item.reason}</span>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {error && (
            <p className="capture-deliver-error" role="alert">
              {error}
            </p>
          )}

          <div className="capture-deliver-actions">
            {failedItems.length > 0 ? (
              <button
                type="button"
                className="btn primary sm"
                disabled={busy || !groupId}
                onClick={() => void retryFailed()}
              >
                <RotateCcw size={12} /> {t("capture.deliver.retry")}（{failedItems.length}）
              </button>
            ) : (
              <button
                type="button"
                className="btn primary sm"
                disabled={busy || !groupId}
                onClick={() => void submit()}
              >
                <FolderInput size={12} /> {t("capture.deliver.submit", { count: captureIds.length })}
              </button>
            )}
            <button type="button" className="btn sm" disabled={busy} onClick={handleClose}>
              {t("capture.deliver.cancel")}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
