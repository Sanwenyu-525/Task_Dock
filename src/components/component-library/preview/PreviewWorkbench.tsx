//! 组件详情里的交互预览工作区。
//!
//! 负责场景切换、受控值、尺寸/主题、完整预览入口与 Props Playground；
//! 真实渲染交给 PreviewStage，避免页面层复制组件逻辑。

import { useMemo, useState } from "react";
import { Maximize2 } from "lucide-react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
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
    <section className="cl-detail-section cl-preview-workbench" aria-label={`${component.name} 交互预览`}>
      <header className="cl-section-head cl-preview-head">
        <div>
          <h4>交互预览</h4>
          <p className="cl-preview-sub">真实组件 · 真实 Token · 可操作</p>
        </div>
        <div className="cl-preview-head-actions">
          <label className="cl-preview-control">
            <span>主题</span>
            <select value={theme} onChange={(event) => changeTheme(event.target.value)} aria-label="预览主题">
              {PREVIEW_THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="cl-preview-control">
            <span>尺寸</span>
            <select value={size} onChange={(event) => changeSize(event.target.value)} aria-label="预览尺寸">
              {PREVIEW_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="btn sm" onClick={() => setFullOpen(true)}>
            <Maximize2 size={14} aria-hidden="true" />
            完整预览
          </button>
        </div>
      </header>

      <div className="cl-scenario-bar">
        <div className="cl-scenario-select">
          <Select
            value={scenarioId}
            onChange={changeScenario}
            options={entry.scenarios.map((item) => ({ value: item.scenarioId, label: item.title }))}
            ariaLabel="预览场景"
            size="sm"
            block
          />
        </div>
        <StatusBadge tone={entry.interaction === "interactive" ? "info" : "neutral"} size="sm">
          {entry.interaction === "interactive" ? `交互 · ${entry.scenarios.length} 场景` : `展示 · ${entry.scenarios.length} 变体`}
        </StatusBadge>
      </div>
      <p className="cl-scenario-desc">{scenario.description}</p>

      {scenario.expectedInteractions.length > 0 ? (
        <ul className="cl-try-list" aria-label="可尝试的操作">
          {scenario.expectedInteractions.map((interaction) => (
            <li key={interaction.id}>
              <span className="cl-chip">{interaction.kind}</span>
              {interaction.label}
            </li>
          ))}
        </ul>
      ) : (
        <p className="cl-muted cl-try-empty">展示型场景：用场景或 Props 切换查看视觉变体。</p>
      )}

      {fullOpen ? (
        <div className="cl-preview-full-hint">完整预览已打开；关闭后回到详情预览。</div>
      ) : (
        <PreviewStage
          key={`detail:${component.name}:${scenario.scenarioId}`}
          entry={entry}
          component={component}
          scenario={scenario}
          props={previewProps}
          onPropChange={(name, next) => setValues((prev) => ({ ...prev, [name]: next }))}
          size={size}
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
