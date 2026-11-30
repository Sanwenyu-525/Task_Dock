//! Props Playground 的纯逻辑：初始值、默认值解析、受控回调绑定。
//!
//! 拆成纯函数是为了能单测：组件只负责渲染控件，这里不碰 DOM、不读全局状态。

import type { BuiltinComponentMeta, ComponentPropMeta } from "../../lib/componentLibrary/manifestTypes";

/** 不进入 Playground 的属性：结构性、可访问名或回调用。 */
const NON_EDITABLE = new Set([
  "children",
  "className",
  "style",
  "id",
  "testId",
  "ariaLabel",
  "trigger",
  "footer",
]);

export function isEditableProp(prop: ComponentPropMeta): boolean {
  if (prop.control === "readonly") return false;
  if (NON_EDITABLE.has(prop.name)) return false;
  if (prop.name.startsWith("aria-")) return false;
  if (/^on[A-Z]/.test(prop.name)) return false;
  return true;
}

/**
 * 解析源码里的默认值文本。
 *
 * 只接受字面量；`i18n("...")`、`Date.now()` 等表达式没有确定值，返回 `undefined`，
 * 由调用方回退到类型兜底。**不允许猜测**运行时结果。
 */
export function parseLiteralDefault(raw: string | null | undefined): unknown {
  if (raw == null) return undefined;
  const text = raw.trim();
  if (!text) return undefined;
  if (/^"(?:[^"\\]|\\.)*"$/.test(text)) return text.slice(1, -1);
  if (/^'(?:[^'\\]|\\.)*'$/.test(text)) return text.slice(1, -1);
  if (text === "true") return true;
  if (text === "false") return false;
  if (text === "null") return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (text === "[]") return [];
  return undefined;
}

/** Playground 初始值：场景夹具 > 真实字面量默认值；运行时表达式默认不覆盖。 */
export function initialEditableValues(
  component: BuiltinComponentMeta,
  fixture: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const prop of component.props) {
    if (!isEditableProp(prop)) continue;
    if (Object.prototype.hasOwnProperty.call(fixture, prop.name)) {
      values[prop.name] = fixture[prop.name];
      continue;
    }
    const parsed = parseLiteralDefault(prop.defaultValue);
    if (parsed !== undefined) values[prop.name] = parsed;
  }
  return values;
}

/**
 * 「恢复默认」使用真实组件默认值。
 *
 * 源码字面量默认优先；运行时表达式（如 i18n(...)）不猜测，直接省略该属性，
 * 让真实组件用自己的默认参数；场景夹具只补足缺失的必填值。
 */
export function defaultEditableValues(
  component: BuiltinComponentMeta,
  fixture: Record<string, unknown>,
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const prop of component.props) {
    if (!isEditableProp(prop)) continue;
    const parsed = parseLiteralDefault(prop.defaultValue);
    if (parsed !== undefined) {
      values[prop.name] = parsed;
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(fixture, prop.name)) {
      values[prop.name] = fixture[prop.name];
    }
  }
  return values;
}

export interface NumberRange {
  min?: number;
  max?: number;
  step?: number;
}

/** 已知数值属性的安全边界；未知属性不伪造上下限。 */
const NUMBER_RANGES: Record<string, NumberRange> = {
  "AgentIcon.size": { min: 12, max: 96, step: 2 },
  "PointerClickIcon.size": { min: 12, max: 96, step: 2 },
  "AgentIcon.strokeWidth": { min: 0.5, max: 4, step: 0.25 },
  "PointerClickIcon.strokeWidth": { min: 0.5, max: 4, step: 0.25 },
  "NumberInput.min": { min: -9999, max: 9999, step: 1 },
  "NumberInput.max": { min: -9999, max: 9999, step: 1 },
  "NumberInput.value": { min: -9999, max: 9999, step: 1 },
  "NumberInput.step": { min: 0.01, max: 100, step: 0.01 },
  "DateTimePicker.minuteStep": { min: 1, max: 60, step: 1 },
  "DataCard.loading": { min: 0, max: 1, step: 1 },
};

export function previewNumberRange(componentName: string, propName: string): NumberRange {
  return NUMBER_RANGES[`${componentName}.${propName}`] ?? {};
}

export interface PreviewHandlerOptions {
  component: BuiltinComponentMeta;
  values: Record<string, unknown>;
  setValue: (name: string, value: unknown) => void;
  /** 写入可见事件日志；未提供时仍更新受控值，但不产生反馈。 */
  log?: (message: string) => void;
}

function describeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value == null) return "null";
  return "[复杂值]";
}

/**
 * 把受控属性接到本地状态。
 *
 * 只处理「组件自身声明的回调 + 对应的值属性」组合；未声明的回调不注入，
 * 避免把无关函数塞进组件导致行为差异。所有注入的回调都会写事件日志，
 * 不允许空函数冒充交互。
 */
export function buildPreviewHandlers({ component, setValue, log }: PreviewHandlerOptions): Record<string, unknown> {
  const names = new Set(component.props.map((prop) => prop.name));
  const handlers: Record<string, unknown> = {};

  if (names.has("onChange")) {
    if (names.has("checked")) {
      handlers.onChange = (next: unknown) => {
        setValue("checked", next);
        log?.(`onChange → ${describeValue(next)}`);
      };
    } else if (names.has("value")) {
      handlers.onChange = (next: unknown) => {
        setValue("value", next);
        log?.(`onChange → ${describeValue(next)}`);
      };
    } else if (names.has("activeId")) {
      handlers.onChange = (next: unknown) => {
        setValue("activeId", next);
        log?.(`onChange → ${describeValue(next)}`);
      };
    }
  }
  if (names.has("onSelect") && names.has("activeId")) {
    handlers.onSelect = (next: unknown) => {
      setValue("activeId", next);
      log?.(`onSelect → ${describeValue(next)}`);
    };
  }
  if (names.has("onOpenChange") && names.has("open")) {
    handlers.onOpenChange = (next: unknown) => {
      setValue("open", Boolean(next));
      log?.(`onOpenChange → ${next ? "打开" : "关闭"}`);
    };
  }
  if (names.has("onClose") && names.has("open")) {
    handlers.onClose = () => {
      setValue("open", false);
      log?.("onClose → 关闭");
    };
  }
  if (names.has("onCancel") && names.has("open")) {
    handlers.onCancel = () => {
      setValue("open", false);
      log?.("onCancel → 取消");
    };
  }
  if (names.has("onConfirm") && names.has("open")) {
    handlers.onConfirm = () => {
      setValue("open", false);
      log?.("onConfirm → 确认");
    };
  }
  if (names.has("onClear") && names.has("value")) {
    handlers.onClear = () => {
      setValue("value", "");
      log?.("onClear → 已清空");
    };
  }
  if (names.has("onExpandedChange") && names.has("expanded")) {
    handlers.onExpandedChange = (next: unknown) => {
      setValue("expanded", Boolean(next));
      log?.(`onExpandedChange → ${next ? "展开" : "收起"}`);
    };
  }
  if (names.has("onQuickAction")) {
    handlers.onQuickAction = () => {
      log?.("onQuickAction → 已执行");
    };
  }
  return handlers;
}

/** 生成详情页的示例代码：只列必填属性，值用类型占位，不伪造业务语义。 */
export function buildUsageSnippet(component: BuiltinComponentMeta): string {
  const required = component.props.filter(
    (prop) => prop.required && prop.name !== "children" && !prop.name.startsWith("aria-"),
  );
  const attrs = required.map((prop) => `${prop.name}={${placeholderFor(prop)}}`);
  if (component.props.some((prop) => prop.name === "children")) attrs.push("children={...}");
  const head = attrs.length ? `<${component.name}\n  ${attrs.join("\n  ")}\n/>` : `<${component.name} />`;
  return `import { ${component.name} } from "@/components/ui";\n\n${head}`;
}

function placeholderFor(prop: ComponentPropMeta): string {
  if (prop.values && prop.values.length) return JSON.stringify(prop.values[0]);
  if (prop.control === "switch") return "false";
  if (prop.control === "number") return "0";
  if (prop.control === "text") return '""';
  return "...";
}
