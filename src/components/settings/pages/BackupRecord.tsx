import { formatBytes } from "../../../lib/clipboardUi";
import { formatLocalStamp } from "../../../lib/format";
import { useLocale } from "../../../hooks/useLocale";
import type { MessageKey } from "../../../i18n";
import type { BackupEntry } from "../../../lib/contracts/models/data";

/** 备份类型只按后端元数据判断；未知值明确标未知，绝不猜测为完整。 */
function backupKindLabel(
  kind: string | null | undefined,
  t: (key: MessageKey) => string,
): string {
  if (kind === "quick") return t("settings.data.kind.quick");
  if (kind === "full") return t("settings.data.kind.full");
  if (!kind) return t("settings.data.kind.legacy");
  return t("settings.data.kind.unknown");
}

export default function BackupRecord({ entry }: { entry: BackupEntry }) {
  const { t } = useLocale();
  // 只展示真实 modified 元数据（含本地时区）；不从文件名推断时间。
  const stamp = formatLocalStamp(entry.modified);
  const truncatedTables = entry.truncated_tables ?? [];
  return (
    <div className="backup-item backup-record">
      <div className="backup-record-head">
        <span className="backup-record-kind">{backupKindLabel(entry.kind, t)}</span>
        <span className="backup-record-flags">
          {entry.partial && <span className="chip">{t("settings.data.partial")}</span>}
          {truncatedTables.length > 0 && (
            <span
              className="chip"
              title={t("settings.data.truncatedTitle", {
                tables: truncatedTables.join(t("settings.data.listSeparator")),
              })}
            >
              {t("settings.data.truncated", { count: truncatedTables.length })}
            </span>
          )}
          {entry.extended_modules && (
            <span className="chip">{t("settings.data.extended")}</span>
          )}
          {entry.config_included && (
            <span className="chip">{t("settings.data.configIncluded")}</span>
          )}
        </span>
        <span className="backup-record-size">{formatBytes(entry.size)}</span>
      </div>
      {entry.partial_reasons?.map((reason, index) => <p key={index}>{reason}</p>)}
      <div className="backup-record-sub">
        <span className="backup-record-time">
          {stamp
            ? t("settings.data.stamp", {
                date: stamp.date,
                time: stamp.time,
                zone: stamp.zone,
              })
            : t("settings.data.timeUnknown")}
        </span>
        <span className="backup-record-name" title={entry.name} dir="ltr">
          {entry.name}
        </span>
      </div>
    </div>
  );
}
