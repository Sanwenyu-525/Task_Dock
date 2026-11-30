//! 组件详情里的交互预览工作区。
//!
//! 负责场景切换、受控值、尺寸/主题、完整预览入口与 Props Playground；
//! 真实渲染交给 PreviewStage，避免页面层复制组件逻辑。

import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import { t, type MessageKey } from "../../../i18n";
import {
  defaultEditableValues,
  initialEditableValues,
} from "../../../lib/componentLibrary/previewState";
import { Select, StatusBadge } from "../../ui";
import PropsPlayground from "../PropsPlayground";
import FullPreview from "./FullPreview";
import PreviewStage from "./PreviewStage";
import {
  PREVIEW_SIZE_OPTIONS,
  PREVIEW_THEME_OPTIONS,
  usePreviewTheme,
  type PreviewSize,
  type PreviewThemeMode,
} from "./PreviewHost";
import { findScenario, type PreviewRegistryEntry } from "./registry";

export default function PreviewWorkbench({
  component,
  entry,
}: {
  component: BuiltinComponentMeta;
  entry: PreviewRegistryEntry;
}) {
  const initialScenario = entry.scenarios[0];
  const [scenarioId, setScenarioId] = useState(initialScenario.scenarioId);
  const [values, setValues] = useState<Record<string, unknown>>(() =>
    initialEditableValues(component, initialScenario.initialProps),
  );
  const [size, setSize] = useState<PreviewSize>("auto");
  const [fullOpen, setFullOpen] = useState(false);
  const { mode: theme, setMode: setTheme } = usePreviewTheme("auto");

  const scenario = findScenario(entry, scenarioId);
  const previewProps = useMemo(
    () => ({ ...scenario.initialProps, ...values }),
    [scenario.initialProps, values],
  );

  const changeScenario = (nextId: string) => {
    const next = findScenario(entry, nextId);
    setScenarioId(next.scenarioId);
    setValues(initialEditableValues(component, next.initialProps));
  };

  const changeTheme = (next: string) => setTheme(next as PreviewThemeMode);
  const changeSize = (next: string) => setSize(next as PreviewSize);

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
            <select value={theme} onChange={(event) => changeTheme(event.target.value)} aria-label={t("cl.preview.themeAria")}>
              {PREVIEW_THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="cl-preview-control">
            <span>{t("cl.preview.size")}</span>
            <select value={size} onChange={(event) => changeSize(event.target.value)} aria-label={t("cl.preview.sizeAria")}>
              {PREVIEW_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn sm" onClick={() => setFullOpen(true)}>
            <Maximize2 size={14} aria-hidden="true" />
            {t("cl.preview.full")}
          </button>
        </div>
      </header>

      <div className="cl-scenario-bar">
        <div className="cl-scenario-select">
          <Select
            value={scenarioId}
            onChange={changeScenario}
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
          onPropChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))}
          size={size}
          theme={theme}
          showFeedback
        />
      )}

      {entry.playground ? (
        <PropsPlayground
          component={component}
          values={values}
          onChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))}
          onReset={() => setValues(defaultEditableValues(component, scenario.initialProps))}
          onResetScenario={() => setValues(initialEditableValues(component, scenario.initialProps))}
          scenarioTitle={scenario.title}
        />
      ) : null}

      {fullOpen ? (
        <FullPreview
          entry={entry}
          component={component}
          scenario={scenario}
          scenarioId={scenarioId}
          onScenarioChange={changeScenario}
          props={previewProps}
          onPropChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))}
          onReset={() => setValues(defaultEditableValues(component, scenario.initialProps))}
          onResetScenario={() => setValues(initialEditableValues(component, scenario.initialProps))}
          size={size}
          onSizeChange={setSize}
          theme={theme}
          onThemeChange={setTheme}
          onClose={() => setFullOpen(false)}
        />
      ) : null}
    </section>
  );
}
