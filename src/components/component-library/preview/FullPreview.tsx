//! 完整运行时预览：覆盖整个工作台窗口的独立大画布。
//!
//! 与详情共用同一份场景注册表和受控值，不维护第二套预览实现；这里只提供更大的
//! 布局空间、场景导航和事件日志。

import { createPortal } from "react-dom";
import { ArrowLeft, RotateCcw, X } from "lucide-react";
import { useRef } from "react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import { t, type MessageKey } from "../../../i18n";
import { buildUsageExampleFrom } from "../catalogModel";
import { useFocusTrap, useOverlayLayer } from "../../ui/overlay";
import PropsPlayground from "../PropsPlayground";
import type { PreviewRegistryEntry } from "./registry";
import type { PreviewScenario } from "./types";
import {
  PREVIEW_SIZE_OPTIONS,
  PREVIEW_THEME_OPTIONS,
  type PreviewSize,
  type PreviewThemeMode,
} from "./PreviewHost";
import PreviewStage from "./PreviewStage";

export interface FullPreviewProps {
  entry: PreviewRegistryEntry;
  component: BuiltinComponentMeta;
  scenario: PreviewScenario;
  scenarioId: string;
  onScenarioChange: (scenarioId: string) => void;
  props: Record<string, unknown>;
  onPropChange: (name: string, value: unknown) => void;
  onReset: () => void;
  onResetScenario: () => void;
  size: PreviewSize;
  onSizeChange: (size: PreviewSize) => void;
  theme: PreviewThemeMode;
  onThemeChange: (theme: PreviewThemeMode) => void;
  onClose: () => void;
}

export default function FullPreview({
  entry,
  component,
  scenario,
  scenarioId,
  onScenarioChange,
  props,
  onPropChange,
  onReset,
  onResetScenario,
  size,
  onSizeChange,
  theme,
  onThemeChange,
  onClose,
}: FullPreviewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useOverlayLayer("dialog", true, onClose, rootRef);
  useFocusTrap(true, rootRef, { initial: closeRef });

  return createPortal(
    <div className="cl-full" role="dialog" aria-modal="true" aria-label={t("cl.full.aria", { name: component.name })} ref={rootRef}>
      <header className="cl-full-head">
        <div className="cl-full-title">
          <button type="button" className="btn sm cl-ghost" onClick={onClose}>
            <ArrowLeft size={14} aria-hidden="true" />
            {t("cl.full.back")}
          </button>
          <div>
            <h2>{component.name}</h2>
            <p>{scenario.title}</p>
          </div>
        </div>
        <div className="cl-full-controls">
          <label className="cl-full-control">
            <span>{t("cl.full.theme")}</span>
            <select value={theme} onChange={(event) => onThemeChange(event.target.value as PreviewThemeMode)}>
              {PREVIEW_THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="cl-full-control">
            <span>{t("cl.full.size")}</span>
            <select value={size} onChange={(event) => onSizeChange(event.target.value as PreviewSize)}>
              {PREVIEW_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.labelKey as MessageKey)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn sm cl-ghost" onClick={onResetScenario}>
            <RotateCcw size={14} aria-hidden="true" />
            {t("cl.full.resetScenario")}
          </button>
          <button type="button" className="btn sm cl-ghost" onClick={onReset}>
            {t("cl.full.resetDefaults")}
          </button>
          <button ref={closeRef} type="button" className="btn sm cl-ghost cl-full-close" onClick={onClose} aria-label={t("cl.full.close")}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="cl-full-body">
        <aside className="cl-full-rail">
          <section className="cl-full-block">
            <h3>{t("cl.full.scenarios")}</h3>
            <div className="cl-full-scenarios" role="listbox" aria-label={t("cl.full.scenarios")}>
              {entry.scenarios.map((item) => (
                <button
                  key={item.scenarioId}
                  type="button"
                  role="option"
                  aria-selected={item.scenarioId === scenarioId}
                  className={`cl-full-scenario ${item.scenarioId === scenarioId ? "is-active" : ""}`}
                  onClick={() => onScenarioChange(item.scenarioId)}
                >
                  <span>{item.title}</span>
                  {item.scenarioId === scenarioId ? <span className="cl-full-scenario-mark">{t("cl.full.current")}</span> : null}
                </button>
              ))}
            </div>
          </section>

          <section className="cl-full-block">
            <h3>{t("cl.full.scenarioDescription")}</h3>
            <p className="cl-full-desc">{scenario.description}</p>
          </section>

          <section className="cl-full-block">
            <h3>{t("cl.full.try")}</h3>
            {scenario.expectedInteractions.length > 0 ? (
              <ul className="cl-full-interactions">
                {scenario.expectedInteractions.map((interaction) => (
                  <li key={interaction.id}>
                    <span className="cl-chip">{interaction.kind}</span>
                    {interaction.label}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cl-muted">{t("cl.full.displayOnly")}</p>
            )}
          </section>

          <section className="cl-full-block">
            <h3>{t("cl.full.props")}</h3>
            {entry.playground ? (
              <PropsPlayground
                component={component}
                values={props}
                onChange={onPropChange}
                onReset={onReset}
                onResetScenario={onResetScenario}
                scenarioTitle={scenario.title}
              />
            ) : (
              <p className="cl-muted">{t("cl.full.noProps")}</p>
            )}
          </section>

          <section className="cl-full-block">
            <h3>{t("cl.full.source")}</h3>
            <code className="cl-path">{component.modulePath}</code>
            <h3>{t("cl.full.example")}</h3>
            <pre className="cl-code">
              {buildUsageExampleFrom({
                modulePath: component.modulePath,
                name: component.name,
                exportName: component.exportName,
                exportKind: component.exportKind,
                visibility: component.visibility,
              })}
            </pre>
          </section>
        </aside>

        <main className="cl-full-main">
          <div className="cl-full-canvas">
            <PreviewStage
              key={`full:${component.name}:${scenario.scenarioId}`}
              entry={entry}
              component={component}
              scenario={scenario}
              props={props}
              onPropChange={onPropChange}
              size={size}
              theme={theme}
              showFeedback
            />
          </div>
        </main>
      </div>
    </div>,
    document.body,
  );
}
