import { describe, expect, it } from "vitest";

import type { BuiltinComponentMeta, ComponentPropMeta } from "./manifestTypes";
import {
  buildPreviewHandlers,
  buildUsageSnippet,
  initialEditableValues,
  parseLiteralDefault,
} from "./previewState";

function prop(overrides: Partial<ComponentPropMeta> & { name: string }): ComponentPropMeta {
  return {
    type: "string",
    required: false,
    defaultValue: null,
    description: "",
    values: null,
    control: "text",
    ...overrides,
  };
}

function component(props: ComponentPropMeta[]): BuiltinComponentMeta {
  return {
    id: "Demo",
    name: "Demo",
    exportName: "Demo",
    exportKind: "default",
    modulePath: "src/components/ui/Demo.tsx",
    category: "basic",
    description: "",
    propsTypeName: "DemoProps",
    props,
    propsExtends: null,
    parseStatus: "complete",
    hasJSDoc: false,
  };
}

describe("parseLiteralDefault", () => {
  it("只接受字面量，表达式返回 undefined", () => {
    expect(parseLiteralDefault('"md"')).toBe("md");
    expect(parseLiteralDefault("'sm'")).toBe("sm");
    expect(parseLiteralDefault("true")).toBe(true);
    expect(parseLiteralDefault("false")).toBe(false);
    expect(parseLiteralDefault("12")).toBe(12);
    expect(parseLiteralDefault("[]")).toEqual([]);
    expect(parseLiteralDefault('i18n("x")')).toBeUndefined();
    expect(parseLiteralDefault("Date.now()")).toBeUndefined();
    expect(parseLiteralDefault(null)).toBeUndefined();
  });
});

describe("initialEditableValues", () => {
  it("优先真实默认值，跳过只读与结构性属性", () => {
    const values = initialEditableValues(
      component([
        prop({ name: "size", control: "select", values: ["sm", "md"], defaultValue: '"md"' }),
        prop({ name: "disabled", control: "switch", type: "boolean", defaultValue: "false" }),
        prop({ name: "onChange", control: "readonly" }),
        prop({ name: "className", control: "text" }),
        prop({ name: "label", control: "text", required: true }),
      ]),
      { label: "示例" },
    );
    expect(values).toEqual({ size: "md", disabled: false, label: "示例" });
  });

  it("fixture 优先于默认值，避免预览与演示冲突", () => {
    const values = initialEditableValues(
      component([prop({ name: "value", control: "text", defaultValue: '""' })]),
      { value: "已选中" },
    );
    expect(values.value).toBe("已选中");
  });
});

describe("buildPreviewHandlers", () => {
  it("按受控值属性绑定对应回调", () => {
    const calls: Array<[string, unknown]> = [];
    const setValue = (name: string, value: unknown) => calls.push([name, value]);

    const simple = buildPreviewHandlers({
      component: component([prop({ name: "value" }), prop({ name: "onChange", control: "readonly" })]),
      values: {},
      setValue,
    });
    (simple.onChange as (next: unknown) => void)("next");
    expect(calls).toEqual([["value", "next"]]);

    const toggle = buildPreviewHandlers({
      component: component([prop({ name: "checked", control: "switch" }), prop({ name: "onChange", control: "readonly" })]),
      values: {},
      setValue,
    });
    (toggle.onChange as (next: unknown) => void)(true);
    expect(calls[1]).toEqual(["checked", true]);
  });

  it("未声明的回调不注入", () => {
    const handlers = buildPreviewHandlers({
      component: component([prop({ name: "title" })]),
      values: {},
      setValue: () => undefined,
    });
    expect(handlers).toEqual({});
  });
});

describe("buildUsageSnippet", () => {
  it("只列必填属性，并保留组件真实名称", () => {
    const snippet = buildUsageSnippet(
      component([
        prop({ name: "value", required: true }),
        prop({ name: "onChange", required: true, control: "readonly" }),
        prop({ name: "size", values: ["sm", "md"], control: "select" }),
      ]),
    );
    expect(snippet).toContain('import { Demo } from "@/components/ui"');
    expect(snippet).toContain("value={\"\"}");
    expect(snippet).toContain("onChange={...}");
    expect(snippet).not.toContain("size=");
  });
});
