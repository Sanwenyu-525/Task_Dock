//! 胶囊文件面板内的传输确认视图：递归预演门禁与同名冲突逐项决策。
//!
//! 为什么不用全局 `Dialog`：胶囊窗口是 Win32 `SetWindowRgn` 裁剪窗口，覆盖全屏的
//! 弹层会被裁掉；按 25 号规范「内容区二级视图」在面板内替换目录内容区展示，
//! 文案与决策语义复用完整面板同一批 `fw.opPreview.*` / `fw.conflict.*` 键。

import { useEffect, useRef, useState } from "react";
import { useLocale } from "../../hooks/useLocale";
import type { FsTransferDecision } from "../../lib/contracts/models/file-workspace";
import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { basename } from "../../lib/filesWorkspace/pathUtils";
import type { ConflictStrategy, TransferConflict } from "../../lib/filesWorkspace/transfer";
import type { FilesTransferPending } from "./FilesLite.useDrop";

/** 与完整面板 `TransferConflictDialog.canReplace` 同一判定。 */
function canReplace(c: TransferConflict): boolean {
  return c.targetKind === "file" && Boolean(c.targetIdentity) && !c.batchCollision;
}

export interface FilesTransferViewProps {
  pending: FilesTransferPending;
  onConfirmPreview: () => void;
  onCancelPreview: () => void;
  onConfirmConflict: (decisions: FsTransferDecision[]) => void;
  onCancelConflict: () => void;
}

function PreviewView({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: Extract<FilesTransferPending, { kind: "preview" }>;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const { preview } = pending;
  const incomplete = !preview.complete;
  const [ackIncomplete, setAckIncomplete] = useState(false);
  // 每次打开新预演都重置勾选：预演结果不同，风险提示必须重新确认。
  useEffect(() => {
    setAckIncomplete(false);
  }, [preview]);
  return (
    <div className="cap-fs-transfer" role="region" aria-label={t("fw.opPreview.title")}>
      <div className="cap-fs-transfer-scroll">
        <span className="cap-fs-transfer-title">{t("fw.opPreview.title")}</span>
        <p className="cap-fs-transfer-body">
          {t(preview.effect === "move" ? "fw.opPreview.willMove" : "fw.opPreview.willCopy", {
            items: preview.items,
            files: preview.files,
            dirs: preview.dirs,
            size: formatSize(preview.bytes),
          })}
        </p>
        {incomplete && (
          <div className="cap-fs-transfer-alert" role="alertgroup">
            <p className="cap-fs-transfer-alert-line" role="alert">
              {t("fw.opPreview.incomplete")}
            </p>
            <p className="cap-fs-transfer-hint">{t("fw.opPreview.gateBody")}</p>
            <label className="cap-fs-gate-ack">
              <input
                type="checkbox"
                checked={ackIncomplete}
                onChange={(event) => setAckIncomplete(event.target.checked)}
                aria-label={t("fw.opPreview.gateAck")}
              />
              <span>{t("fw.opPreview.gateAck")}</span>
            </label>
          </div>
        )}
        {preview.conflicts.length > 0 && (
          <div className="cap-fs-preview-conflicts">
            <p className="cap-fs-transfer-body">
              {t("fw.opPreview.conflicts", { count: preview.conflicts.length })}
            </p>
            <ul className="cap-fs-conflict-list">
              {preview.conflicts.slice(0, 6).map((conflict) => (
                <li
                  key={`${conflict.source}|${conflict.target}`}
                  className="cap-fs-conflict-item is-static"
                >
                  <span className="cap-fs-conflict-name">{basename(conflict.source)}</span>
                  <span className="cap-fs-conflict-kind">
                    {conflict.kind === "dir"
                      ? t("fw.conflict.kindDir")
                      : conflict.kind === "link"
                        ? t("fw.conflict.kindLink")
                        : t("fw.conflict.kindFile")}
                  </span>
                </li>
              ))}
            </ul>
            {preview.conflicts.length > 6 && (
              <p className="cap-fs-transfer-hint">
                {t("fw.opPreview.more", { count: preview.conflicts.length - 6 })}
              </p>
            )}
          </div>
        )}
        {preview.inaccessible.length > 0 && (
          <p className="cap-fs-transfer-alert-line">
            {t("fw.opPreview.inaccessible", { count: preview.inaccessible.length })}
          </p>
        )}
        {preview.duplicates.length > 0 && (
          <p className="cap-fs-transfer-hint">
            {t("fw.opPreview.duplicates", { count: preview.duplicates.length })}
          </p>
        )}
        {preview.warnings.length > 0 && (
          <ul className="cap-fs-preview-warnings">
            {preview.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="cap-fs-transfer-actions">
        {incomplete ? (
          <button
            type="button"
            className="cap-mini is-primary"
            disabled={!ackIncomplete}
            onClick={onConfirm}
          >
            {t("fw.opPreview.gateContinue")}
          </button>
        ) : (
          <button type="button" className="cap-mini is-primary" onClick={onConfirm}>
            {t("fw.opPreview.confirm")}
          </button>
        )}
        <button type="button" className="cap-mini" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

function ConflictView({
  pending,
  onConfirm,
  onCancel,
}: {
  pending: Extract<FilesTransferPending, { kind: "conflict" }>;
  onConfirm: (decisions: FsTransferDecision[]) => void;
  onCancel: () => void;
}) {
  const { t } = useLocale();
  const { conflicts, targetDir } = pending;
  const [choices, setChoices] = useState(new Map<string, ConflictStrategy>());
  const submitted = useRef(false);
  const supported = conflicts.every((c) => c.decisionVersion === 1);
  useEffect(() => {
    setChoices(new Map());
    submitted.current = false;
  }, [conflicts]);
  const applyAll = (value: ConflictStrategy) =>
    setChoices(
      new Map(
        conflicts.map((c) => [
          c.source,
          value === "overwrite" && !canReplace(c) ? "rename" : value,
        ]),
      ),
    );
  const setChoice = (source: string, value: ConflictStrategy) =>
    setChoices((current) => new Map(current).set(source, value));
  const confirm = () => {
    if (submitted.current || !supported) return;
    submitted.current = true;
    onConfirm(
      conflicts.map((c) => {
        const choice = choices.get(c.source) ?? "rename";
        const strategy = choice === "overwrite" && !canReplace(c) ? "rename" : choice;
        return {
          source: c.source,
          strategy,
          ...(strategy === "overwrite" ? { targetIdentity: c.targetIdentity } : {}),
        };
      }),
    );
  };
  const anyReplace = conflicts.some(canReplace);
  return (
    <div className="cap-fs-transfer" role="region" aria-label={t("fw.conflict.aria")}>
      <div className="cap-fs-transfer-scroll">
        <span className="cap-fs-transfer-title">
          {t("fw.conflict.title", { count: conflicts.length })}
        </span>
        <p className="cap-fs-transfer-body">{t("fw.conflict.body", { target: targetDir })}</p>
        {!supported && (
          <p className="cap-fs-transfer-alert-line" role="alert">
            {t("fw.conflict.versionRequired")}
          </p>
        )}
        <div
          className="cap-fs-transfer-bulk"
          role="group"
          aria-label={t("fw.conflict.applyAll")}
        >
          <button type="button" className="cap-mini" onClick={() => applyAll("rename")}>
            {t("fw.conflict.allKeep")}
          </button>
          <button type="button" className="cap-mini" onClick={() => applyAll("skip")}>
            {t("fw.conflict.allSkip")}
          </button>
          {anyReplace && (
            <button type="button" className="cap-mini" onClick={() => applyAll("overwrite")}>
              {t("fw.conflict.allEligibleReplace")}
            </button>
          )}
        </div>
        <p className="cap-fs-transfer-hint">{t("fw.conflict.safeReplaceHint")}</p>
        <ul className="cap-fs-conflict-list">
          {conflicts.map((c) => {
            const choice = choices.get(c.source) ?? "rename";
            return (
              <li key={c.source} className="cap-fs-conflict-item">
                <span className="cap-fs-conflict-name" title={c.source}>
                  {basename(c.source)} · {c.source}
                </span>
                <div
                  className="cap-fs-conflict-options"
                  role="group"
                  aria-label={t("fw.conflict.itemChoice", { path: c.source })}
                >
                  <button
                    type="button"
                    className="cap-mini"
                    aria-pressed={choice === "rename"}
                    onClick={() => setChoice(c.source, "rename")}
                  >
                    {t("fw.conflict.keepBoth")}
                  </button>
                  <button
                    type="button"
                    className="cap-mini"
                    aria-pressed={choice === "skip"}
                    onClick={() => setChoice(c.source, "skip")}
                  >
                    {t("fw.conflict.skip")}
                  </button>
                  {canReplace(c) && (
                    <button
                      type="button"
                      className="cap-mini"
                      aria-pressed={choice === "overwrite"}
                      onClick={() => setChoice(c.source, "overwrite")}
                    >
                      {t("fw.conflict.replace")}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      <div className="cap-fs-transfer-actions">
        <button
          type="button"
          className="cap-mini is-primary"
          disabled={!supported}
          onClick={confirm}
        >
          {t("fw.conflict.confirm")}
        </button>
        <button type="button" className="cap-mini" onClick={onCancel}>
          {t("common.cancel")}
        </button>
      </div>
    </div>
  );
}

export default function FilesTransferView({
  pending,
  onConfirmPreview,
  onCancelPreview,
  onConfirmConflict,
  onCancelConflict,
}: FilesTransferViewProps) {
  if (pending.kind === "preview") {
    return (
      <PreviewView pending={pending} onConfirm={onConfirmPreview} onCancel={onCancelPreview} />
    );
  }
  return (
    <ConflictView pending={pending} onConfirm={onConfirmConflict} onCancel={onCancelConflict} />
  );
}
