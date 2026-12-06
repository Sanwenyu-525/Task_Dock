import { useState } from "react";
import { Copy, Check, ShieldAlert } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { copyText } from "../../../lib/clipboard";
import { StatusBadge, Switch } from "../../ui";
import { rowScope, type SkillRow } from "./types";

const LOAD_STATE_KEY: Record<string, "unknown" | "loaded" | "notLoaded"> = {
  unknown: "unknown",
  loaded: "loaded",
  not_loaded: "notLoaded",
};

export default function SkillInstallationInfo({ row, onToggle, onRemove }: {
  row: SkillRow;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  const { t } = useLocale();
  const loadStateKey = row.agentLoadState
    ? LOAD_STATE_KEY[row.agentLoadState] ?? "unknown"
    : "unknown";
  return (
    <div className="sk-installation-info">
      <dl className="sk-kv">
        <dt>{t("cap.skill.metaAdapter")}</dt>
        <dd>{row.adapterName || row.adapterId || "—"}</dd>
        <dt>{t("cap.skill.metaSourceRoot")}</dt>
        <dd data-tip={row.sourcePath}>{row.sourcePath || "—"}</dd>
        <dt>{t("cap.skill.metaSourceScope")}</dt>
        <dd>{t(`cap.skill.scope.${rowScope(row)}` as "cap.skill.scope.user")}</dd>
        <dt>{t("cap.skill.metaPackageId")}</dt>
        <dd className="sk-kv-code">{row.packageId || "—"}</dd>
        <dt>{t("cap.skill.metaManifestHash")}</dt>
        <dd className="sk-kv-code">
          {row.manifestHash || "—"}
          {row.manifestHash ? <CopyHashButton text={row.manifestHash} /> : null}
        </dd>
        <dt>{t("cap.skill.metaPackageHash")}</dt>
        <dd className="sk-kv-code">
          {row.packageHash || "—"}
          {row.packageHash ? <CopyHashButton text={row.packageHash} /> : null}
        </dd>
        <dt>{t("cap.skill.metaLoadState")}</dt>
        <dd>
          <StatusBadge tone={loadStateKey === "loaded" ? "success" : "neutral"} size="sm">
            {t(`cap.skill.loadState.${loadStateKey}` as "cap.skill.loadState.unknown")}
          </StatusBadge>
        </dd>
        <dt>{t("cap.skill.metaAccess")}</dt>
        <dd>{accessLabel(row.accessStatus, t)}</dd>
      </dl>

      <div className="sk-overview-risk">
        <div className="sk-overview-risk-title">
          <ShieldAlert size={13} /> {t("cap.skill.riskNotes")}
        </div>
        {row.riskNotes.length === 0 ? (
          <p className="sk-muted">{t("cap.skill.riskNotesEmpty")}</p>
        ) : (
          row.riskNotes.map((note, index) => (
            <div key={`${note.kind}-${index}`} className="sk-risk-note">
              <strong>{note.kind}</strong> · {note.detail}（{note.file}）
            </div>
          ))
        )}
        <p className="sk-muted">{t("cap.skill.noExecution")}</p>
      </div>

      <div className="sk-overview-actions">
        <Switch
          checked={row.enabled}
          onChange={onToggle}
          label={t("cap.skill.lifecycleEnable")}
          ariaLabel={t("cap.skill.lifecycleEnable")}
        />
        {row.sourceKind === "imported" ? (
          <button type="button" className="btn sm danger" onClick={onRemove}>
            {t("cap.skill.lifecycleDelete")}
          </button>
        ) : (
          <span className="sk-muted">{t("cap.skill.lifecycleDeleteHint")}</span>
        )}
      </div>
    </div>
  );
}

function accessLabel(
  access: SkillRow["accessStatus"],
  t: (key: "cap.skill.access.ok" | "cap.skill.access.unreadable" | "cap.skill.access.permission_denied" | "cap.skill.access.unknown") => string,
): string {
  switch (access) {
    case "ok":
      return t("cap.skill.access.ok");
    case "unreadable":
      return t("cap.skill.access.unreadable");
    case "permission_denied":
      return t("cap.skill.access.permission_denied");
    default:
      return t("cap.skill.access.unknown");
  }
}

function CopyHashButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="sk-copy-btn"
      aria-label="copy"
      onClick={async () => {
        await copyText(text);
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      }}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
    </button>
  );
}
