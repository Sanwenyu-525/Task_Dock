//! 分区级投递对话框：选择已有投递目标 → 后端预览逐项判定 → 确认投递 → 分组展示结果，
//! 仅失败项可按子集重试（不重跑成功项）。
//!
//! 安全边界：前端只传 groupId/targetId/失败项 id 子集；目录、操作模式、冲突策略、
//! removeAfter 一律由后端按目标配置解析，前端不参与决策。

import { useEffect, useMemo, useState } from "react";
import { Loader2, Send } from "lucide-react";
import type { MessageKey } from "../../i18n";
import {
  shelfGroupDeliver,
  shelfGroupDeliveryPreview,
  type GroupDeliveryPreview,
  type ShelfDropTarget,
  type ShelfOpReport,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { useLocale } from "../../hooks/useLocale";
import { useDropTargetsStore } from "../../store/useDropTargetsStore";
import { Dialog, Select } from "../ui";

export interface ShelfGroupDeliveryDialogProps {
  open: boolean;
  groupId: string;
  groupName?: string;
  onClose: () => void;
  /** 外层切换到投递目标管理视图。 */
  onManageTargets: () => void;
  /** 投递产生真实文件操作后回调（外层静默刷新列表/统计）。 */
  onDone?: () => void;
}

type ResultStatus = "ok" | "skipped" | "failed" | "partial";

const RESULT_STATUS_ORDER: ResultStatus[] = ["ok", "partial", "skipped", "failed"];

function statusLabelKey(status: ResultStatus): MessageKey {
  switch (status) {
    case "ok":
      return "shelf.delivery.resultOk";
    case "skipped":
      return "shelf.delivery.resultSkipped";
    case "failed":
      return "shelf.delivery.resultFailed";
    case "partial":
      return "shelf.delivery.resultPartial";
  }
}

export default function ShelfGroupDeliveryDialog({
  open,
  groupId,
  groupName,
  onClose,
  onManageTargets,
  onDone,
}: ShelfGroupDeliveryDialogProps) {
  const { t } = useLocale();
  const targets = useDropTargetsStore((s) => s.targets);
  const targetsLoading = useDropTargetsStore((s) => s.loading);
  const loadTargets = useDropTargetsStore((s) => s.load);

  const [targetId, setTargetId] = useState("");
  const [preview, setPreview] = useState<GroupDeliveryPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [deliverBusy, setDeliverBusy] = useState(false);
  const [deliverError, setDeliverError] = useState("");
  const [result, setResult] = useState<ShelfOpReport | null>(null);

  // 打开时复位状态并拉取目标列表。
  useEffect(() => {
    if (!open) return;
    setTargetId("");
    setPreview(null);
    setPreviewError("");
    setDeliverError("");
    setResult(null);
    void loadTargets();
  }, [open, loadTargets]);

  useEffect(() => {
    let current = true;
    setPreview(null);
    setPreviewError("");
    setResult(null);
    if (!open || !targetId) {
      setPreviewBusy(false);
      return;
    }
    setPreviewBusy(true);
    void (async () => {
      try {
        const next = await shelfGroupDeliveryPreview(groupId, targetId);
        if (current) setPreview(next);
      } catch (e) {
        if (current) setPreviewError(errorMessage(e));
      } finally {
        if (current) setPreviewBusy(false);
      }
    })();
    return () => { current = false; };
  }, [groupId, open, targetId]);

  const selectedTarget: ShelfDropTarget | undefined = targets.find((t) => t.id === targetId);
  const unavailable = Boolean(selectedTarget && !selectedTarget.available);

  const entriesByStatus = useMemo(() => {
    const map = new Map<ResultStatus, NonNullable<ShelfOpReport["entries"]>>();
    for (const status of RESULT_STATUS_ORDER) map.set(status, []);
    for (const entry of result?.entries ?? []) {
      const bucket = map.get(entry.status as ResultStatus);
      if (bucket) bucket.push(entry);
    }
    return map;
  }, [result]);

  const failedIds = useMemo(
    () => (entriesByStatus.get("failed") ?? []).map((e) => e.id),
    [entriesByStatus],
  );

  const canConfirm =
    preview?.group_id === groupId &&
    preview?.target_id === targetId &&
    !previewBusy &&
    !deliverBusy &&
    !preview?.over_batch_limit &&
    (preview?.eligible ?? 0) > 0 &&
    preview?.available !== false &&
    !unavailable;

  const runDeliver = async (ids: string[] | null) => {
    if (!targetId || deliverBusy || !canConfirm) return;
    setDeliverBusy(true);
    setDeliverError("");
    try {
      const report = await shelfGroupDeliver(groupId, targetId, ids ?? undefined);
      setResult(report);
      onDone?.();
    } catch (e) {
      setDeliverError(errorMessage(e));
    } finally {
      setDeliverBusy(false);
    }
  };

  const submit = () => void runDeliver(null);

  const retryFailed = () => {
    if (failedIds.length === 0) return;
    // 只传失败项子集：成功项不在其中，不会被重跑。
    void runDeliver(failedIds);
  };

  const modeLabel =
    preview?.operation === "move" ? t("shelf.delivery.modeMove") : t("shelf.delivery.modeCopy");
  const conflictLabel =
    preview?.conflict_strategy === "rename"
      ? t("shelf.delivery.conflictRename")
      : t("shelf.delivery.conflictSkip");

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("shelf.delivery.title")}
      size="md"
      ariaLabel={t("shelf.delivery.title")}
      footer={
        <>
          {result ? (
            failedIds.length > 0 ? (
              <button
                type="button"
                className="btn primary"
                onClick={retryFailed}
                disabled={deliverBusy}
              >
                {deliverBusy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : null}
                {t("shelf.delivery.retryFailed")}
              </button>
            ) : null
          ) : (
            <button
              type="button"
              className="btn primary"
              onClick={submit}
              disabled={!canConfirm}
            >
              {deliverBusy || previewBusy ? (
                <Loader2 size={14} className="spin" aria-hidden="true" />
              ) : (
                <Send size={14} aria-hidden="true" />
              )}
              {t("shelf.delivery.confirm", { count: preview?.eligible ?? 0 })}
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={deliverBusy}>
            {t("shelf.delivery.cancel")}
          </button>
        </>
      }
    >
      <div className="shelf-batch-link">
        {groupName && <p className="shelf-batch-link-hint">{groupName}</p>}
        <Select
          value={targetId}
          options={targets.map((target) => ({
            value: target.id,
            label: target.available
              ? target.name
              : `${target.name}（${t("shelf.delivery.targetUnavailable")}）`,
          }))}
          onChange={setTargetId}
          placeholder={
            targetsLoading
              ? t("shelf.delivery.previewLoading")
              : t("shelf.delivery.targetPlaceholder")
          }
          disabled={deliverBusy || targetsLoading || targets.length === 0}
          ariaLabel={t("shelf.delivery.targetLabel")}
          size="sm"
          align="start"
          menuMinWidth={240}
        />

        {targets.length === 0 && !targetsLoading && (
          <button type="button" className="btn sm" onClick={onManageTargets}>
            {t("shelf.delivery.manageTargets")}
          </button>
        )}

        {previewError && (
          <p className="shelf-links-status is-error" role="alert">
            {t("shelf.delivery.previewFailed", { error: previewError })}
          </p>
        )}
        {deliverError && (
          <p className="shelf-links-status is-error" role="alert">
            {t("shelf.delivery.runFailed", { error: deliverError })}
          </p>
        )}

        {preview && !result && (
          <>
            <p className="shelf-batch-link-hint">
              {t("shelf.delivery.summary", {
                path: preview.target_path,
                mode: modeLabel,
                conflict: conflictLabel,
              })}
            </p>
            {preview.over_batch_limit && (
              <p className="shelf-links-status is-error" role="alert">
                {t("shelf.delivery.overLimit", { total: preview.total, max: preview.max_batch })}
              </p>
            )}
            {!preview.available && (
              <p className="shelf-links-status is-error" role="alert">
                {t("shelf.delivery.targetUnavailable")}
              </p>
            )}

            <div className="shelf-tag-list" role="list" aria-label={t("shelf.delivery.listAria")}>
              <span className="chip">{t("shelf.delivery.statEligible", { count: preview.eligible })}</span>
              <span className="chip">{t("shelf.delivery.statUnsupported", { count: preview.unsupported })}</span>
              <span className="chip">{t("shelf.delivery.statMissing", { count: preview.missing })}</span>
              <span className="chip">{t("shelf.delivery.statManagedMove", { count: preview.managed_move_blocked })}</span>
            </div>

            <ul className="shelf-tag-list" aria-label={t("shelf.delivery.listAria")}>
              {preview.entries.map((entry) => (
                <li key={entry.id} className="shelf-links-status">
                  {entry.display_name}
                  {entry.reason ? ` — ${entry.reason}` : ""}
                </li>
              ))}
            </ul>
            {preview.eligible === 0 && !preview.over_batch_limit && (
              <p className="shelf-batch-link-hint">{t("shelf.delivery.emptyEligible")}</p>
            )}
          </>
        )}

        {result && (
          <div role="group" aria-label={t("shelf.delivery.resultTitle")}>
            {RESULT_STATUS_ORDER.map((status) => {
              const entries = entriesByStatus.get(status) ?? [];
              if (entries.length === 0) return null;
              return (
                <div key={status}>
                  <p className="shelf-batch-link-hint">
                    {t(statusLabelKey(status), { count: entries.length })}
                  </p>
                  <ul className="shelf-tag-list">
                    {entries.map((entry) => (
                      <li key={entry.id} className="shelf-links-status">
                        {entry.display_name}
                        {entry.reason ? ` — ${entry.reason}` : ""}
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}

      </div>
    </Dialog>
  );
}
