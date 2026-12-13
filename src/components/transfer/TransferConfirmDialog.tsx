//! 发送预览与确认：预览参数快照 + 执行一致性。
//!
//! 硬约束：
//! - 预览成功时记录 `ids / target / options / version`；
//! - 选择、目标、文本格式、合并模式、复制/移动、链接方式、冲突策略任一变化 → 快照失效；
//! - 只有当前参数与快照完全一致时「确认发送」才可用；
//! - 执行使用**快照参数**，不是当前表单状态；重新预览会重新校验目标目录。

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { Checkbox, Dialog, Select } from "../ui";
import { errorMessage } from "../../lib/errors";
import * as client from "../../lib/crossTab/transferClient";
import {
  createSnapshot,
  optionsKey,
  selectionKey,
  snapshotMatches,
  type PreviewSnapshot,
} from "../../lib/crossTab/previewSnapshot";
import type { TransferBatch, TransferOptions, TransferPreview, TransferTarget } from "../../lib/crossTab/types";
import { useTransferStore } from "../../store/useTransferStore";
import { useLocale } from "../../hooks/useLocale";
import type { Notify } from "./ActionDispatcher";

export interface TransferConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  ids: string[];
  target: TransferTarget | null;
  options: TransferOptions;
  onOptionsChange: (next: TransferOptions) => void;
  onNotify: Notify;
  onExecuted?: (batch: TransferBatch) => void;
}

export default function TransferConfirmDialog({
  open,
  onClose,
  ids,
  target,
  options,
  onOptionsChange,
  onNotify,
  onExecuted,
}: TransferConfirmDialogProps) {
  const { t } = useLocale();
  const [preview, setPreview] = useState<TransferPreview | null>(null);
  const [snapshot, setSnapshot] = useState<PreviewSnapshot | null>(null);
  const [previewError, setPreviewError] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [pending, setPending] = useState<"preview" | "confirm" | null>(null);
  const version = useRef(0);
  const activeRequest = useRef<symbol | null>(null);

  const selected = selectionKey(ids);
  const settings = optionsKey(options);
  const targetRef = target?.ref.trim();
  const fresh = !!target && snapshotMatches(snapshot, { ids, target, options });
  const reviewItems = preview?.reviewItems ?? [];
  const blocked = !preview?.targetValid || !fresh || !!pending || (reviewItems.length > 0 && !reviewed);

  // 按快照的参数语义失效，避免父组件重建等值对象打断请求。关闭、卸载也要丢弃迟到的校验。
  useLayoutEffect(() => {
    setPending(null);
    setReviewed(false);
    setSnapshot(null);
    if (!open) {
      setPreview(null);
      setPreviewError("");
    }
    return () => { activeRequest.current = null; };
  }, [open, selected, settings, target?.module, targetRef]);

  useEffect(() => {
    if (open) void run("preview");
    // 只在打开时自动预览一次；后续参数变化需要用户显式「更新预览」。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  function dismiss() {
    activeRequest.current = null;
    setPending(null);
    onClose();
  }

  async function run(action: "preview" | "confirm") {
    if (!open || activeRequest.current) return;
    if (action === "confirm" && blocked) {
      if (!fresh) onNotify(t("transfer.previewStale"), "warning");
      return;
    }
    const request = Symbol(action);
    activeRequest.current = request;
    setPending(action);
    setPreviewError("");
    if (action === "preview") setReviewed(false);
    try {
      if (!target || !targetRef) throw new Error(t("transfer.targetRequired"));
      if (!ids.length) throw new Error(t("transfer.emptySelectionHint"));
      const plan = action === "preview" ? createSnapshot({ ids, target, options }, ++version.current) : snapshot;
      if (!plan) return;
      const destination = { module: plan.targetModule, ref: plan.targetRef };
      // 目录可能被删除或改名，预览与确认都要校验同一份规范化参数。
      const validation = await client.validateTarget(destination);
      if (activeRequest.current !== request) return;
      if (!validation.valid) throw new Error(validation.message || t("transfer.targetInvalid"));
      if (action === "preview") {
        const result = await client.previewTransfer(plan.itemIds, destination, plan.options);
        if (activeRequest.current !== request) return;
        setPreview(result);
        setSnapshot(plan);
        return;
      }
      const batch = await useTransferStore.getState().send(plan.itemIds, destination, plan.options, preview?.previewKey);
      if (activeRequest.current !== request) return;
      onNotify(t("transfer.started", { count: batch.total }), "success");
      onExecuted?.(batch);
      onClose();
    } catch (error) {
      if (activeRequest.current !== request) return;
      const message = errorMessage(error);
      setPreview(null);
      setSnapshot(null);
      setPreviewError(message);
      if (action === "confirm") onNotify(message, "error");
    } finally {
      if (activeRequest.current === request) {
        activeRequest.current = null;
        setPending(null);
      }
    }
  }

  const previewing = pending === "preview";

  return (
    <Dialog
      open={open}
      onClose={dismiss}
      title={t("transfer.previewTitle")}
      size="md"
      footer={
        <>
          <button type="button" className="btn" disabled={!!pending} onClick={() => void run("preview")}>
            {previewing ? <Loader2 size={12} className="tp-spin" /> : null} {t("transfer.repreview")}
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={blocked}
            data-tip={preview && !fresh ? t("transfer.previewStale") : undefined}
            onClick={() => void run("confirm")}
          >
            {pending === "confirm" ? <Loader2 size={12} className="tp-spin" /> : null} {t("transfer.confirmSend")}
          </button>
          <button type="button" className="btn" onClick={dismiss}>
            {t("common.cancel")}
          </button>
        </>
      }
    >
      {previewError ? (
        <p className="tp-error" role="alert">{previewError}</p>
      ) : preview ? (
        <div className="tp-preview">
          <p className="tp-preview-target">
            {t("transfer.previewTarget")} <code>{preview.targetRef}</code>
          </p>
          {!preview.targetValid && (
            <p className="tp-error" role="alert">{preview.targetMessage || t("transfer.targetInvalid")}</p>
          )}
          <div className="tp-preview-options">
            <label>
              <span>{t("transfer.optionTextFormat")}</span>
              <Select
                disabled={!!pending}
                value={options.textFormat}
                options={[
                  { value: "txt", label: t("transfer.optionTxt") },
                  { value: "md", label: t("transfer.optionMarkdown") },
                ]}
                onChange={(value) => onOptionsChange({ ...options, textFormat: value as TransferOptions["textFormat"] })}
                ariaLabel={t("transfer.optionTextFormat")}
                block
                size="sm"
              />
            </label>
            <label>
              <span>{t("transfer.optionTextMode")}</span>
              <Select
                disabled={!!pending}
                value={options.textMode}
                options={[
                  { value: "separate", label: t("transfer.optionSeparate") },
                  { value: "merge", label: t("transfer.optionMerge") },
                ]}
                onChange={(value) => onOptionsChange({ ...options, textMode: value as TransferOptions["textMode"] })}
                ariaLabel={t("transfer.optionTextMode")}
                block
                size="sm"
              />
            </label>
            <label>
              <span>{t("transfer.optionFileOperation")}</span>
              <Select
                disabled={!!pending}
                value={options.fileOperation}
                options={[
                  { value: "copy", label: t("transfer.optionCopy") },
                  { value: "move", label: t("transfer.optionMove") },
                ]}
                onChange={(value) => onOptionsChange({ ...options, fileOperation: value as TransferOptions["fileOperation"] })}
                ariaLabel={t("transfer.optionFileOperation")}
                block
                size="sm"
              />
            </label>
            <label>
              <span>{t("transfer.optionUrlMode")}</span>
              <Select
                disabled={!!pending}
                value={options.urlMode}
                options={[
                  { value: "url", label: t("transfer.optionUrlFile") },
                  { value: "markdown", label: t("transfer.optionUrlMarkdown") },
                ]}
                onChange={(value) => onOptionsChange({ ...options, urlMode: value as TransferOptions["urlMode"] })}
                ariaLabel={t("transfer.optionUrlMode")}
                block
                size="sm"
              />
            </label>
            <label>
              <span>{t("transfer.optionConflict")}</span>
              <Select
                disabled={!!pending}
                value={options.conflict}
                options={[
                  { value: "rename", label: t("transfer.optionRename") },
                  { value: "skip", label: t("transfer.optionSkip") },
                  { value: "overwrite", label: t("transfer.optionOverwrite") },
                ]}
                onChange={(value) => onOptionsChange({ ...options, conflict: value as TransferOptions["conflict"] })}
                ariaLabel={t("transfer.optionConflict")}
                block
                size="sm"
              />
            </label>
          </div>
          <p className={`tp-preview-hint${fresh ? "" : " is-stale"}`} aria-live="polite">
            {fresh ? t("transfer.repreviewHint") : t("transfer.previewStale")}
          </p>
          {reviewItems.length > 0 && (
            <>
              <p className="tp-preview-warn">{t("transfer.reviewNotice")}</p>
              <ul className="tp-batch-entries" aria-label={t("transfer.reviewNotice")} tabIndex={0}>
                {reviewItems.map((item) => (
                  <li key={item.itemId}>
                    <strong className="tp-preview-target">{item.title || t("transfer.untitled")}</strong>
                    <span className="tp-batch-entry-msg">{item.reason}</span>
                    <span className="tp-batch-entry-msg">
                      {item.target
                        ? <>{t("transfer.reviewTarget")} <code>{item.target}</code></>
                        : t("transfer.reviewUnknown")}
                    </span>
                  </li>
                ))}
              </ul>
              <Checkbox
                checked={reviewed}
                disabled={!!pending || !fresh || !preview.targetValid}
                onChange={setReviewed}
                label={t("transfer.reviewConfirm")}
              />
            </>
          )}
          <div className="tp-preview-grid">
            <span>{t("transfer.previewText")}<b>{preview.counts.text + preview.counts.richtext}</b></span>
            <span>{t("transfer.previewImage")}<b>{preview.counts.image}</b></span>
            <span>{t("transfer.previewFile")}<b>{preview.counts.file + preview.counts.directory}</b></span>
            <span>{t("transfer.previewUrl")}<b>{preview.counts.url}</b></span>
            <span>{t("transfer.previewFiles")}<b>{preview.plannedFiles}</b></span>
            <span>{t("transfer.previewUnsupported")}<b>{preview.counts.unsupported}</b></span>
          </div>
          {preview.conflicts.length > 0 && (
            <div className="tp-preview-conflicts">
              <p className="tp-preview-warn">
                {t("transfer.previewConflicts", { count: preview.conflicts.length })}
              </p>
              <ul className="tp-preview-list">
                {preview.conflicts.slice(0, 6).map((entry) => (
                  <li key={entry.name}>
                    {entry.name}：{entry.resolution}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {preview.unsupported.length > 0 && (
            <>
              <p className="tp-preview-warn">{t("transfer.rejectedHint")}</p>
              <ul className="tp-preview-list">
                {preview.unsupported.map((entry, index) => (
                  <li key={`${entry.itemId}-${index}`}>
                    {entry.title}：{entry.reason}
                  </li>
                ))}
              </ul>
            </>
          )}
          {preview.warnings.map((warning) => (
            <p key={warning} className="tp-preview-warn">{warning}</p>
          ))}
        </div>
      ) : (
        <div className="tp-empty">
          {previewing ? <Loader2 size={15} className="tp-spin" /> : null}
          <p>{previewing ? t("common.loading") : t("transfer.previewHint")}</p>
        </div>
      )}
    </Dialog>
  );
}
