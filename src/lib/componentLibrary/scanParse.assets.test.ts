import { describe, expect, it } from "vitest";
import { createScanParseCache, parseScanFiles } from "./scanParse";
import type { ScanFilePayload } from "./ipc";

const file = (relativePath: string, content: string): ScanFilePayload => ({ relativePath, content, contentHash: content });

describe("外部项目资产契约", () => {
  it("按 tsconfig extends/paths 解析 Props，barrel 顺序不丢别名", async () => {
    const files = [
      file("src/index.ts", 'export { Widget as Renamed } from "./Widget";'),
      file("tsconfig.json", '{"extends":"./tsconfig.base.json"}'),
      file("tsconfig.base.json", '{"compilerOptions":{"baseUrl":".","paths":{"@/*":["src/*"]}}}'),
      file("src/types.ts", 'export interface Props { label: string; disabled?: boolean }'),
      file("src/Widget.tsx", 'import type { Props } from "@/types"; export function Widget(props: Props) { return <button>{props.label}</button> }'),
      file("src/Use.tsx", 'import { Renamed } from "./index"; export const Use = () => <Renamed label="ok" />;'),
    ];
    for (const input of [files, [...files].reverse()]) {
      const result = await parseScanFiles(input);
      const widget = result.components.find((asset) => asset.name === "Widget")!;
      expect(widget.props.map((prop) => prop.name)).toEqual(["label", "disabled"]);
      expect(widget.parseStatus).toBe("complete");
      expect(widget.aliases).toContain("Renamed");
      expect(widget.visibility).toBe("public");
      expect(widget.usageLocations).toEqual([{ path: "src/Use.tsx", line: 1 }]);
      expect(result.errors).toEqual([]);
    }
  });

  it("组件/Hook/CSS/Token 均有来源，createElement 组件与私有组件不漏扫", async () => {
    const result = await parseScanFiles([
      file("src/Widget.ts", 'import React from "react"; export function Widget() { return React.createElement("button", null, "ok") } export function useWidget() { return 1; } function Hidden() { return React.createElement("div") } function helper() { return 1 }'),
      file("src/style.css", ':root { --accent: red; }\n.btn { color: var(--accent); &:hover { color: blue; } }\n@media (width > 400px) { .btn { --accent: green; padding: 4px } }'),
    ]);
    expect(result.components.map((asset) => asset.assetType)).toEqual(expect.arrayContaining(["react-component", "hook", "style"]));
    expect(result.components.find((asset) => asset.name === "Hidden")?.visibility).toBe("private");
    expect(result.components.some((asset) => asset.name === "helper")).toBe(false);
    expect(result.tokens.map((token) => token.rawValue)).toEqual(["red", "green"]);
    expect(new Set(result.tokens.map((token) => token.definitionKey)).size).toBe(2);
    expect(result.components.find((asset) => asset.name === ".btn:hover")?.style?.states).toContain("hover");
    expect(result.components.every((asset) => asset.relativeFilePath && asset.lineStart)).toBe(true);
  });

  it("无法解析的 Props 保持 partial，不以类型注解存在冒充完整", async () => {
    const result = await parseScanFiles([file("src/Widget.tsx", 'import type { Props } from "@/missing"; export function Widget(props: Props) { return <button/> }')]);
    expect(result.components[0].parseStatus).toBe("partial");
    expect(result.components[0].diagnostics.length).toBeGreaterThan(0);
    expect(result.importsUnresolved).toBe(1);
  });

  it("缓存只复用文本 AST；配置变化重新建立 Checker，排除测试并报告语法错误", async () => {
    const cache = createScanParseCache();
    const component = file("src/Card.tsx", 'export const Card = () => <div />;');
    await parseScanFiles([component], { cache });
    const result = await parseScanFiles([component, file("src/Card.test.tsx", 'export const Test = () => <div/>;'), file("src/Bad.tsx", 'export function Bad( { return <div/>;')], { cache });
    expect(result.reusedFiles).toBeGreaterThan(0);
    expect(result.components.some((asset) => asset.name === "Test")).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    expect(result.skippedReasons.excluded).toBe(1);
  });

  it("嵌套私有同名组件按词法作用域区分，匿名默认导出也保留 barrel 别名", async () => {
    const result = await parseScanFiles([
      file("src/index.ts", 'export { default as AnonymousCard } from "./default";'),
      file("src/default.tsx", 'export default () => <div/>;'),
      file("src/nested.tsx", 'export function First() { function Item() { return <span/> } return <Item/> } export function Second() { function Item() { return <div/> } return <Item/> }'),
    ]);
    const items = result.components.filter((asset) => asset.name === "Item");
    expect(items).toHaveLength(2);
    expect(new Set(items.map((asset) => asset.id)).size).toBe(2);
    expect(items.every((asset) => asset.visibility === "private")).toBe(true);
    expect(result.components.find((asset) => asset.relativeFilePath === "src/default.tsx")?.aliases).toContain("AnonymousCard");
  });

  it("CSS 选择器与 Token 的源行号不包含前置空白行", async () => {
    const result = await parseScanFiles([file("src/lines.css", '\n\n.multi\n{\n  --local: red;\n  color: var(--local);\n}')]);
    expect(result.components[0].lineStart).toBe(3);
    expect(result.tokens[0].line).toBe(5);
  });

  it("返回 map JSX 的组件可发现，返回函数的工厂不当作 React 组件", async () => {
    const result = await parseScanFiles([file("src/list.tsx", 'export const List = () => [1,2].map(item => <span>{item}</span>); export const Factory = () => () => <div/>;')]);
    expect(result.components.some((asset) => asset.name === "List")).toBe(true);
    expect(result.components.some((asset) => asset.name === "Factory")).toBe(false);
  });

  it("forwardRef 泛型保留 Props，局部/全局与跨文件同名 Token 分别保留", async () => {
    const result = await parseScanFiles([
      file("src/Input.tsx", 'import { forwardRef } from "react"; interface Props { label:string; disabled?:boolean } export const Input = forwardRef<HTMLInputElement,Props>((props,ref)=><input ref={ref} aria-label={props.label}/>);'),
      file("a.css", ':root { --shared: red; } .local { --shared: blue; color:var(--shared); }'),
      file("b.css", ':root { --shared: green; }'),
    ]);
    expect(result.components.find((asset) => asset.name === "Input")?.props.map((prop) => prop.name)).toEqual(["label", "disabled"]);
    expect(result.tokens).toHaveLength(3);
    expect(new Set(result.tokens.map((token) => token.definitionKey)).size).toBe(3);
  });
});
