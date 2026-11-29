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

function fallbackFor(prop: ComponentPropMeta): unknown {
  if (prop.values && prop.values.length) {
    const first = prop.values[0];
    return /^-?\d+$/.test(first) ? Number(first) : first;
  }
  switch (prop.control) {
    case "switch":
      return false;
    case "number":
      return 0;
    case "text":
      return "";
    default:
      return undefined;
  }
}

/** Playground 初始值：真实默认值 > fixture > 类型兜底。 */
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
    if (parsed !== undefined) {
      values[prop.name] = parsed;
      continue;
    }
    const fallback = fallbackFor(prop);
    if (fallback !== undefined) values[prop.name] = fallback;
  }
  return values;
}

export interface PreviewHandlerOptions {
  component: BuiltinComponentMeta;
  values: Record<string, unknown>;
  setValue: (name: string, value: unknown) => void;
}

/**
 * 把受控属性接到本地状态。
 *
 * 只处理「组件自身声明的回调 + 对应的值属性」组合；未声明的回调不注入，
 * 避免把无关函数塞进组件导致行为差异。
 */
export function buildPreviewHandlers({ component, setValue }: PreviewHandlerOptions): Record<string, unknown> {
  const names = new Set(component.props.map((prop) => prop.name));
  const handlers: Record<string, unknown> = {};

  if (names.has("onChange")) {
    if (names.has("checked")) handlers.onChange = (next: unknown) => setValue("checked", next);
    else if (names.has("value")) handlers.onChange = (next: unknown) => setValue("value", next);
    else if (names.has("activeId")) handlers.onChange = (next: unknown) => setValue("activeId", next);
  }
  if (names.has("onSelect") && names.has("activeId")) {
    handlers.onSelect = (next: unknown) => setValue("activeId", next);
  }
  if (names.has("onOpenChange") && names.has("open")) {
    handlers.onOpenChange = (next: unknown) => setValue("open", Boolean(next));
  }
  if (names.has("onClose") && names.has("open")) {
    handlers.onClose = () => setValue("open", false);
  }
  if (names.has("onCancel") && names.has("open")) {
    handlers.onCancel = () => setValue("open", false);
  }
  if (names.has("onConfirm") && names.has("open")) {
    handlers.onConfirm = () => setValue("open", false);
  }
  if (names.has("onQuickAction")) {
    handlers.onQuickAction = () => undefined;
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
