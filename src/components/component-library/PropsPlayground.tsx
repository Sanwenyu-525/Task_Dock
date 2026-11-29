//! Props Playground：按 Manifest 的控件类型生成受控表单。
//!
//! 只接受基础类型；函数、ReactNode、复杂对象保持只读，禁止通过输入框执行任意表达式。

import { NumberInput, Select, Switch } from "../ui";
import type { BuiltinComponentMeta, ComponentPropMeta } from "../../lib/componentLibrary/manifestTypes";
import { isEditableProp } from "../../lib/componentLibrary/previewState";

function Control({
  prop,
  value,
  onChange,
}: {
  prop: ComponentPropMeta;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  if (prop.control === "switch") {
    return (
      <Switch
        checked={Boolean(value)}
        onChange={(next) => onChange(next)}
        ariaLabel={prop.name}
      />
    );
  }
  if (prop.control === "number") {
    return (
      <NumberInput
        value={typeof value === "number" ? value : 0}
        onChange={(next) => onChange(next)}
        ariaLabel={prop.name}
        size="sm"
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
  onReset: () => void;
}

export default function PropsPlayground({ component, values, onChange, onReset }: PropsPlaygroundProps) {
  const editable = component.props.filter(isEditableProp);

  return (
    <section className="cl-playground" aria-label="属性调试">
      <header className="cl-section-head">
        <h4>属性调试</h4>
        <button type="button" className="btn sm cl-ghost" onClick={onReset}>
          恢复默认
        </button>
      </header>
      {editable.length === 0 ? (
        <p className="cl-muted">该组件没有可交互的基础类型属性；请查看下方 Props 清单。</p>
      ) : (
        <div className="cl-playground-grid">
          {editable.map((prop) => (
            <div className="cl-playground-row" key={prop.name}>
              <div className="cl-playground-label">
                <code>{prop.name}</code>
                {prop.required ? <span className="cl-required">必填</span> : null}
                <span className="cl-prop-type" title={prop.type}>
                  {prop.type}
                </span>
              </div>
              <Control prop={prop} value={values[prop.name]} onChange={(next) => onChange(prop.name, next)} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
