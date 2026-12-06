//! 组件详情里的交互预览工作区。
//!
//! 负责场景切换、受控值、尺寸/主题、完整预览入口与 Props Playground；
//! 真实渲染交给 PreviewStage，避免页面层复制组件逻辑。

import { Maximize2 } from "lucide-react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import { t, type MessageKey } from "../../../i18n";
import { Select, StatusBadge } from "../../ui";
import PropsPlayground from "../PropsPlayground";
import FullPreview from "./FullPreview";
import PreviewStage from "./PreviewStage";
import {
  PREVIEW_SIZE_OPTIONS,
  PREVIEW_THEME_OPTIONS,
} from "./PreviewHost";
import type { PreviewRegistryEntry } from "./registry";
import { usePreviewSession } from "./usePreviewSession";

export default function PreviewWorkbench({
  component,
  entry,
}: {
  component: BuiltinComponentMeta;
  entry: PreviewRegistryEntry;
}) {
  const session = usePreviewSession(component, entry);
  const { scenarioId, scenario, values, size, theme, fullOpen, previewProps } = session;

  return (
    <section className="cl-detail-section cl-preview-workbench" aria-label={`${component.name} ${t("cl.preview.title")}`}>
      <header className="cl-section-head cl-preview-head">
        <div>
          <h4>{t("cl.preview.title")}</h4>
          <p className="cl-preview-sub">{t("cl.preview.subtitle")}</p>
        </div>
        <div className="cl-preview-head-actions">
          <label className="cl-preview-control">
            <span>{t("cl.preview.theme")}</span>
            <Select value={theme} onChange={session.setTheme}
              options={PREVIEW_THEME_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey as MessageKey) }))}
              ariaLabel={t("cl.preview.themeAria")} size="sm" block />
          </label>
          <label className="cl-preview-control">
            <span>{t("cl.preview.size")}</span>
            <Select value={size} onChange={session.setSize}
              options={PREVIEW_SIZE_OPTIONS.map(option => ({ value: option.value, label: t(option.labelKey as MessageKey) }))}
              ariaLabel={t("cl.preview.sizeAria")} size="sm" block />
          </label>
          <button type="button" className="btn sm" onClick={() => session.setFullOpen(true)}>
            <Maximize2 size={14} aria-hidden="true" />
            {t("cl.preview.full")}
          </button>
        </div>
      </header>

      <div className="cl-scenario-bar">
        <div className="cl-scenario-select">
          <Select
            value={scenarioId}
            onChange={session.setScenario}
            options={entry.scenarios.map((item) => ({ value: item.scenarioId, label: item.title }))}
            ariaLabel={t("cl.preview.scenarioAria")}
            size="sm"
            block
          />
        </div>
        <StatusBadge tone={entry.interaction === "interactive" ? "info" : "neutral"} size="sm">
          {entry.interaction === "interactive"
            ? t("cl.preview.interactiveScenarios", { count: entry.scenarios.length })
            : t("cl.preview.displayVariants", { count: entry.scenarios.length })}
        </StatusBadge>
      </div>
      <p className="cl-scenario-desc">{scenario.description}</p>

      {scenario.expectedInteractions.length > 0 ? (
        <ul className="cl-try-list" aria-label={t("cl.preview.tryAria")}>
          {scenario.expectedInteractions.map((interaction) => (
            <li key={interaction.id}>
              <span className="cl-chip">{interaction.kind}</span>
              {interaction.label}
            </li>
          ))}
        </ul>
      ) : (
        <p className="cl-muted cl-try-empty">{t("cl.preview.displayHint")}</p>
      )}

      {fullOpen ? (
        <div className="cl-preview-full-hint">{t("cl.preview.openHint")}</div>
      ) : (
        <PreviewStage
          key={`detail:${component.name}:${scenario.scenarioId}`}
          entry={entry}
          component={component}
          scenario={scenario}
          props={previewProps}
          onPropChange={session.setValue}
          size={size}
          theme={theme}
          showFeedback
          events={session.events}
          onEvent={session.logEvent}
          onClearEvents={session.clearEvents}
        />
      )}

      {entry.playground ? (
        <PropsPlayground
          component={component}
          values={values}
          onChange={session.setValue}
          onReset={session.resetDefaults}
          onResetScenario={session.resetScenario}
          scenarioTitle={scenario.title}
        />
      ) : null}

      {fullOpen ? (
        <FullPreview
          entry={entry}
          component={component}
          scenario={scenario}
          scenarioId={scenarioId}
          onScenarioChange={session.setScenario}
          props={previewProps}
          onPropChange={session.setValue}
          onReset={session.resetDefaults}
          onResetScenario={session.resetScenario}
          size={size}
          onSizeChange={session.setSize}
          theme={theme}
          onThemeChange={session.setTheme}
          onClose={() => session.setFullOpen(false)}
          events={session.events}
          onEvent={session.logEvent}
          onClearEvents={session.clearEvents}
        />
      ) : null}
    </section>
  );
}
