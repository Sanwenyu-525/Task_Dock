//! 完整运行时预览：覆盖整个工作台窗口的独立大画布。
//!
//! 与详情共用同一份场景注册表和受控值，不维护第二套预览实现；这里只提供更大的
//! 布局空间、场景导航和事件日志。

import { createPortal } from "react-dom";
import { ArrowLeft, X } from "lucide-react";
import { useEffect, useRef } from "react";

import type { BuiltinComponentMeta } from "../../../lib/componentLibrary/manifestTypes";
import { useOverlayLayer } from "../../ui/overlay";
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
  size,
  onSizeChange,
  theme,
  onThemeChange,
  onClose,
}: FullPreviewProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);

  useOverlayLayer("dialog", true, onClose, rootRef);

  useEffect(() => {
    restoreRef.current = (document.activeElement as HTMLElement | null) ?? null;
    closeRef.current?.focus();
    return () => {
      const back = restoreRef.current;
      if (back?.isConnected) back.focus();
    };
  }, []);

  return createPortal(
    <div className="cl-full" role="dialog" aria-modal="true" aria-label={`${component.name} 完整预览`} ref={rootRef}>
      <header className="cl-full-head">
        <div className="cl-full-title">
          <button type="button" className="btn sm cl-ghost" onClick={onClose}>
            <ArrowLeft size={14} aria-hidden="true" />
            返回组件库
          </button>
          <div>
            <h2>{component.name}</h2>
            <p>{scenario.title}</p>
          </div>
        </div>
        <div className="cl-full-controls">
          <label className="cl-full-control">
            <span>主题</span>
            <select value={theme} onChange={(event) => onThemeChange(event.target.value as PreviewThemeMode)}>
              {PREVIEW_THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="cl-full-control">
            <span>尺寸</span>
            <select value={size} onChange={(event) => onSizeChange(event.target.value as PreviewSize)}>
              {PREVIEW_SIZE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <button ref={closeRef} type="button" className="btn sm cl-ghost cl-full-close" onClick={onClose} aria-label="关闭完整预览">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="cl-full-body">
        <aside className="cl-full-rail">
          <section className="cl-full-block">
            <h3>预览场景</h3>
            <div className="cl-full-scenarios" role="listbox" aria-label="预览场景">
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
                  {item.scenarioId === scenarioId ? <span className="cl-full-scenario-mark">当前</span> : null}
                </button>
              ))}
            </div>
          </section>

          <section className="cl-full-block">
            <h3>场景说明</h3>
            <p className="cl-full-desc">{scenario.description}</p>
          </section>

          <section className="cl-full-block">
            <h3>可尝试</h3>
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
              <p className="cl-muted">展示型场景：切换场景或 Props 查看视觉变体。</p>
            )}
          </section>

          <section className="cl-full-block">
            <h3>源码</h3>
            <code className="cl-path">{component.modulePath}</code>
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
              showFeedback
            />
          </div>
        </main>
      </div>
    </div>,
    document.body,
  );
}
