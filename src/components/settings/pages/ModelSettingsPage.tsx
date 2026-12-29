//! Model settings visual entry. The provider service is intentionally fail-closed until
//! secure storage and a connection-testing IPC are available.
import { useState } from "react";
import { Cpu, Plug, Eye, Circle } from "lucide-react";
import { useLocale } from "../../../hooks/useLocale";
import { WorkbenchDetailFacts } from "../../../workbench/pageDetail";
import SettingsPageLayout from "../SettingsPageLayout";
import SettingsGroup from "../SettingsGroup";
import "./model-settings.css";

export function ModelSettingsSummary() {
  const { t } = useLocale();
  return <>
    <WorkbenchDetailFacts rows={[
      { label: t("settings.model.provider"), value: t("settings.model.compatible") },
      { label: t("settings.model.modelName"), value: "—" },
      { label: t("settings.model.connection"), value: t("settings.model.unavailable") },
    ]} />
    <div className="setting-note">{t("settings.model.summaryNote")}</div>
  </>;
}

export default function ModelSettingsPage() {
  const { t } = useLocale();
  const [baseUrl, setBaseUrl] = useState("");
  const [modelName, setModelName] = useState("");
  const dirty = Boolean(baseUrl || modelName);
  return (
    <SettingsPageLayout icon={Cpu} title={t("settings.section.model")} description={t("settings.model.desc")}>
      <SettingsGroup title={t("settings.model.configuration")} className="model-settings-group">
        <div className="setting-row">
          <div className="setting-label"><span>{t("settings.model.provider")}</span><small>{t("settings.model.providerNote")}</small></div>
          <div className="model-setting-control is-short">
            <select aria-label={t("settings.model.provider")} value="openai-compatible" disabled>
              <option value="openai-compatible">{t("settings.model.compatible")}</option>
            </select>
          </div>
        </div>
        <div className="setting-row">
          <div className="setting-label"><label htmlFor="model-base-url">{t("settings.model.baseUrl")}</label></div>
          <div className="model-setting-control"><input id="model-base-url" type="url" spellCheck={false} autoComplete="off"
            placeholder="https://api.openai.com/v1" value={baseUrl} onChange={e => setBaseUrl(e.target.value)} /></div>
        </div>
        <div className="setting-row">
          <div className="setting-label"><label htmlFor="model-name">{t("settings.model.modelName")}</label></div>
          <div className="model-setting-control"><input id="model-name" type="text" spellCheck={false} autoComplete="off"
            placeholder={t("settings.model.modelPlaceholder")} value={modelName} onChange={e => setModelName(e.target.value)} /></div>
        </div>
        <div className="setting-row">
          <div className="setting-label"><label htmlFor="model-key">{t("settings.model.apiKey")} <span className="model-setting-key-state">{t("settings.model.notConfigured")}</span></label></div>
          <div className="model-setting-control model-setting-key">
            <input id="model-key" type="password" autoComplete="off" disabled placeholder={t("settings.model.keyUnavailable")} />
            <Eye size={14} aria-hidden="true" />
          </div>
        </div>
      </SettingsGroup>
      <SettingsGroup title={t("settings.model.connection")} className="model-settings-group">
        <div className="model-setting-test-row">
          <div className="model-setting-status" role="status">
            <Circle size={10} aria-hidden="true" />
            <div><strong>{t("settings.model.unavailable")}</strong><span>{t("settings.model.unavailableNote")}</span></div>
          </div>
          <button type="button" className="btn" disabled><Plug size={14} aria-hidden="true" />{t("settings.model.test")}</button>
        </div>
      </SettingsGroup>
      <div className="model-setting-save">
        <span>{dirty ? t("settings.model.draft") : t("settings.model.unavailable")}</span>
        <div className="settings-inline-controls">
          <button type="button" className="btn ghost" disabled={!dirty} onClick={() => {setBaseUrl("");setModelName("");}}>{t("settings.model.revert")}</button>
          <button type="button" className="btn primary" disabled>{t("settings.model.save")}</button>
        </div>
      </div>
    </SettingsPageLayout>
  );
}
