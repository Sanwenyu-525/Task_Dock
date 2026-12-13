//! Props Playground：按 Manifest 的控件类型生成受控表单。
//!
//! 只接受基础类型；函数、ReactNode、复杂对象保持只读，禁止通过输入框执行任意表达式。
//! 数字控件在已知范围内提供 min/max/step，未知范围不伪造边界。

import { ChevronRight } from "lucide-react";
import { NumberInput, Select, Switch } from "../ui";
import type { BuiltinComponentMeta, ComponentPropMeta } from "../../lib/componentLibrary/manifestTypes";
import {
  isEditableProp,
  previewNumberRange,
  type NumberRange,
} from "../../lib/componentLibrary/previewState";

function Control({
  prop,
  value,
  bounds,
  onChange,
}: {
  prop: ComponentPropMeta;
  value: unknown;
  bounds: NumberRange;
  onChange: (next: unknown) => void;
}) {
  if (prop.control === "switch") {
    return <Switch checked={Boolean(value)} onChange={(next) => onChange(next)} ariaLabel={prop.name} />;
  }
  if (prop.control === "number") {
    const current = typeof value === "number" && Number.isFinite(value) ? value : 0;
    return (
      <NumberInput
        value={current}
        onChange={(next) => onChange(next)}
        ariaLabel={prop.name}
        size="sm"
        min={bounds.min}
        max={bounds.max}
        step={bounds.step}
      />
    );
  }
  if (prop.control === "select" && prop.values?.length) {
    return (
      <Select
        value={typeof value === "string" ? (value as never) : (prop.values[0] as never)}
        options={prop.values.map((item) => ({ value: item as never, label: item }))}
        onChange={(next) => onChange(next)}
        ariaLabel={prop.name}
        size="sm"
        block
      />
    );
  }
  return (
    <input
      className="cl-input"
      value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
      onChange={(event) => onChange(event.target.value)}
      aria-label={prop.name}
      spellCheck={false}
    />
  );
}

export interface PropsPlaygroundProps {
  component: BuiltinComponentMeta;
  values: Record<string, unknown>;
  onChange: (name: string, next: unknown) => void;
  /** 恢复组件源码默认值。 */
  onReset: () => void;
  /** 恢复当前场景的 initialProps。 */
  onResetScenario: () => void;
  scenarioTitle: string;
}

export default function PropsPlayground({
  component,
  values,
  onChange,
  onReset,
  onResetScenario,
  scenarioTitle,
}: PropsPlaygroundProps) {
  const editable = component.props.filter(isEditableProp);
  const fixed = component.props.filter((prop) => !isEditableProp(prop));

  return (
    <section className="cl-playground" aria-label="属性调试">
      <header className="cl-section-head">
        <div>
          <h4>属性调试</h4>
          <p className="cl-preview-sub">
            当前场景：{scenarioTitle} · 修改立即生效
          </p>
        </div>
        <div className="cl-playground-actions">
          <button type="button" className="btn sm cl-ghost" onClick={onResetScenario}>
            重置场景
          </button>
          <button type="button" className="btn sm cl-ghost" onClick={onReset}>
            恢复默认
          </button>
        </div>
      </header>
      {editable.length === 0 ? (
        <p className="cl-muted">该组件没有可编辑的基础类型属性；场景夹具负责函数、ReactNode 与复杂对象。</p>
      ) : (
        <div className="cl-playground-grid">
          {editable.map((prop) => {
            const bounds: NumberRange =
              prop.name === "value" && typeof values.min === "number" && typeof values.max === "number"
                ? { min: values.min, max: values.max, step: typeof values.step === "number" ? values.step : 1 }
                : previewNumberRange(component.name, prop.name);
            return (
              <div className="cl-playground-row" key={prop.name}>
                <div className="cl-playground-label">
                  <code>{prop.name}</code>
                  {prop.required ? <span className="cl-required">必填</span> : null}
                  <span className="cl-prop-type" title={prop.type}>
                    {prop.type}
                  </span>
                  {prop.defaultValue ? <span className="cl-muted cl-playground-default">默认 {prop.defaultValue}</span> : null}
                </div>
                <Control
                  prop={prop}
                  value={values[prop.name]}
                  bounds={bounds}
                  onChange={(next) => onChange(prop.name, next)}
                />
              </div>
            );
          })}
        </div>
      )}
      {fixed.length > 0 ? (
        <details className="cl-playground-fixed">
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span>由场景夹具提供（{fixed.length} 项）：函数、ReactNode、复杂对象不开放文本编辑</span>
          </summary>
          <ul>
            {fixed.map((prop) => (
              <li key={prop.name}>
                <code>{prop.name}</code>
                <span>{prop.type}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
