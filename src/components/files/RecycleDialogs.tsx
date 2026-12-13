//! 回收站的三类破坏性/可逆操作确认：恢复（同名冲突策略）、永久删除（按实际语义分级）、清空（逐卷 + 二次确认）。
//!
//! 只负责「问」不负责「做」：确认后一律回调调用方执行，避免把任务启动逻辑放进弹层；
//! 措辞必须区分「完整删除 / 只移出索引 / 混合」，异常项不能被读成安全。

import { useMemo } from "react";

import { formatSize } from "../../lib/filesWorkspace/fileMeta";
import { useLocale } from "../../hooks/useLocale";
import { Checkbox, ConfirmDialog, Dialog } from "../ui";

import type { PurgeScope } from "./recycleMeta";

/** 弹层当前在问哪一件事；null 表示没有弹层。 */
export type RecycleConfirm =
  | { kind: "restore"; ids: string[] }
  | { kind: "purge"; ids: string[]; scope: PurgeScope }
  | { kind: "empty" };

export type RestoreConflict = "skip" | "rename";

export interface RecycleDialogsProps {
  confirm: RecycleConfirm | null;
  onClose: () => void;
  restoreConflict: RestoreConflict;
  onRestoreConflict: (value: RestoreConflict) => void;
  onRestore: (ids: string[], conflict: RestoreConflict) => Promise<void>;
  onPurge: (ids: string[]) => Promise<void>;
  onEmpty: (volumes: string[]) => Promise<void>;
  actionsBusy: boolean;
  emptySelected: ReadonlyArray<{ volume: string; items: number; knownBytes: number }>;
  emptyVolumes: ReadonlySet<string>;
  onChangeEmptyVolumes: (next: Set<string>) => void;
  allVolumes: ReadonlyArray<{ volume: string; items: number; knownBytes: number }>;
  emptyAck: boolean;
  onEmptyAck: (checked: boolean) => void;
  emptyScopeText: string;
  emptyItemCount: number;
  emptyKnownBytes: number;
  emptyScopeCaveat: string | null;
}

export default function RecycleDialogs({
  confirm,
  onClose,
  restoreConflict,
  onRestoreConflict,
  onRestore,
  onPurge,
  onEmpty,
  actionsBusy,
  emptySelected,
  emptyVolumes,
  onChangeEmptyVolumes,
  allVolumes,
  emptyAck,
  onEmptyAck,
  emptyScopeText,
  emptyItemCount,
  emptyKnownBytes,
  emptyScopeCaveat,
}: RecycleDialogsProps) {
  const { t, locale } = useLocale();
  const numberOf = useMemo(() => new Intl.NumberFormat(locale), [locale]);
  return (
    <>
      {/* 恢复确认：同名冲突策略必须显式选择 */}
      <Dialog
        open={confirm?.kind === "restore"}
        onClose={onClose}
        title={t("fw.recycle.restoreTitle", { count: confirm?.kind === "restore" ? confirm.ids.length : 0 })}
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn primary"
              onClick={() => {
                if (confirm?.kind !== "restore") return;
                const ids = confirm.ids;
                onClose();
                void onRestore(ids, restoreConflict);
              }}
            >
              {t("fw.recycle.restoreConfirm")}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <p className="rc-dialog-note">{t("fw.recycle.restoreBody")}</p>
        <div className="rc-radio-list">
          <label className="rc-radio">
            <input
              type="radio"
              name="rc-conflict"
              checked={restoreConflict === "skip"}
              onChange={() => onRestoreConflict("skip")}
            />
            <span>
              <strong>{t("fw.recycle.conflictSkip")}</strong>
              <em>{t("fw.recycle.conflictSkipHint")}</em>
            </span>
          </label>
          <label className="rc-radio">
            <input
              type="radio"
              name="rc-conflict"
              checked={restoreConflict === "rename"}
              onChange={() => onRestoreConflict("rename")}
            />
            <span>
              <strong>{t("fw.recycle.conflictRename")}</strong>
              <em>{t("fw.recycle.conflictRenameHint")}</em>
            </span>
          </label>
        </div>
      </Dialog>

      {/* 永久删除确认：异常项只移出索引，说明必须在操作前讲清 */}
      <ConfirmDialog
        open={confirm?.kind === "purge"}
        title={
          confirm?.kind === "purge" && confirm.scope === "indexOnly"
            ? t("fw.recycle.purgeIndexOnlyTitle", { count: confirm.ids.length })
            : t("fw.recycle.purgeTitle", { count: confirm?.kind === "purge" ? confirm.ids.length : 0 })
        }
        detail={
          confirm?.kind === "purge" && confirm.scope === "indexOnly"
            ? t("fw.recycle.purgeBodyIndexOnly")
            : confirm?.kind === "purge" && confirm.scope === "mixed"
              ? t("fw.recycle.purgeBodyMixed")
              : t("fw.recycle.purgeBody")
        }
        confirmLabel={
          confirm?.kind === "purge" && confirm.scope === "indexOnly"
            ? t("fw.recycle.purgeIndexOnly")
            : t("fw.recycle.purgeConfirm")
        }
        danger
        onCancel={onClose}
        onConfirm={() => {
          if (confirm?.kind !== "purge") return;
          const ids = confirm.ids;
          onClose();
          void onPurge(ids);
        }}
      />

      {/* 清空回收站：二次确认 + 逐卷选择 + 明确不可恢复 */}
      <Dialog
        open={confirm?.kind === "empty"}
        onClose={onClose}
        title={t("fw.recycle.emptyTitle", { scope: emptyScopeText })}
        size="sm"
        footer={
          <>
            <button
              type="button"
              className="btn danger"
              disabled={actionsBusy || !emptyAck || emptySelected.length === 0}
              onClick={() => {
                const volumes = emptySelected.map((v) => v.volume);
                onClose();
                void onEmpty(volumes);
              }}
            >
              {t("fw.recycle.emptyConfirm")}
            </button>
            <button type="button" className="btn" onClick={onClose}>
              {t("common.cancel")}
            </button>
          </>
        }
      >
        <p className="rc-dialog-note rc-danger-note">
          {emptySelected.length === 0
            ? t("fw.recycle.emptyBodyNone")
            : t("fw.recycle.emptyBody", {
                scope: emptyScopeText,
                items: numberOf.format(emptyItemCount),
                bytes: formatSize(emptyKnownBytes),
              })}
        </p>
        {emptyScopeCaveat && <p className="rc-dialog-note">{emptyScopeCaveat}</p>}
        <div className="rc-volume-list">
          {allVolumes.map((v) => (
            <Checkbox
              key={v.volume}
              checked={emptyVolumes.has(v.volume)}
              disabled={v.items === 0}
              ariaLabel={t("fw.recycle.volumeCheck", { volume: v.volume })}
              onChange={(checked) => {
                const next = new Set(emptyVolumes);
                if (checked) next.add(v.volume);
                else next.delete(v.volume);
                onChangeEmptyVolumes(next);
              }}
              label={`${v.volume} · ${t("fw.recycle.volumeSummary", {
                items: v.items,
                bytes: formatSize(v.knownBytes),
              })}`}
            />
          ))}
        </div>
        <Checkbox
          checked={emptyAck}
          onChange={onEmptyAck}
          ariaLabel={t("fw.recycle.emptyAck")}
          label={t("fw.recycle.emptyAck")}
        />
      </Dialog>
    </>
  );
}
