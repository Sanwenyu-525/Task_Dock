import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import ts from "typescript";
import { buildDataContract } from "./component-data-contract.mjs";

function contract(source, name, kind = "component", dependencies = {}) {
  const filename = resolve("__contract_fixture__.tsx");
  const files = new Map([[filename, source], ...Object.entries(dependencies).map(([path, text]) => [resolve(path), text])]);
  const options = { strict: true, target: ts.ScriptTarget.ES2022, moduleResolution: ts.ModuleResolutionKind.Node10, jsx: ts.JsxEmit.React };
  const host = ts.createCompilerHost(options);
  const getSourceFile = host.getSourceFile;
  host.getSourceFile = (path, version, ...args) => files.has(resolve(path))
    ? ts.createSourceFile(path, files.get(resolve(path)), version, true) : getSourceFile(path, version, ...args);
  const fileExists = host.fileExists;
  host.fileExists = (path) => files.has(resolve(path)) || fileExists(path);
  const program = ts.createProgram([...files.keys()], options, host);
  const checker = program.getTypeChecker();
  const file = program.getSourceFile(filename);
  let node;
  const visit = (statement) => {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) node = statement;
    ts.forEachChild(statement, visit);
  };
  ts.forEachChild(file, visit);
  assert.ok(node, `fixture missing ${name}`);
  const signatures = checker.getTypeAtLocation(node.name).getCallSignatures();
  const parameter = signatures[0].getParameters()[0];
  const propsType = parameter && checker.getTypeOfSymbolAtLocation(parameter, parameter.valueDeclaration);
  return buildDataContract(checker, { name, node, propsType, signatures, kind });
}

function assertSelfContained(declaration) {
  assert.doesNotMatch(declaration, /import\(|from ["']|\/src\/|__contract_fixture__/);
  const file = ts.createSourceFile("contract.ts", declaration, ts.ScriptTarget.Latest, true);
  assert.deepEqual(file.parseDiagnostics.map((entry) => entry.messageText), []);
}

test("命名数据、嵌套数组、元组、可选字段与回调参数和返回值均可离线使用", () => {
  const result = contract(`
    type Located = { sourceHeading?: string };
    interface SkillPrincipleGuide {
      title: string;
      ruleGroups: (Located & { title: string; headers: [string, string]; pairs: { rule: string; alternative: string }[] })[];
      applicability: { choices: { label: string; referencePath?: string }[] } | null;
    }
    type OpenPrincipleSource = (path: string, origin: HTMLButtonElement, heading?: string) => void;
    interface Props { model: SkillPrincipleGuide; root: SkillPrincipleGuide; onOpen: OpenPrincipleSource; onUse?: (rule: string) => Promise<boolean>; }
    export function SkillPrincipleRules(props: Props) { return null; }
  `, "SkillPrincipleRules");
  assertSelfContained(result.declaration);
  for (const field of ["SkillPrincipleGuide", "sourceHeading?", "ruleGroups", "alternative: string", "referencePath?", "headers: [string, string]", "path: string", "origin: HTMLButtonElement", "heading?", "Promise<boolean>"]) {
    assert.ok(result.declaration.includes(field), field + " missing from " + result.declaration);
  }
  assert.equal(result.declaration.match(/type SkillPrincipleGuide =/g)?.length, 1);
  assert.ok(result.unresolved.some((item) => item.includes("HTMLButtonElement") && item.includes("真实对象")));
});

test("模块对象按传入字段标记，不暴露开发机的声明路径", () => {
  const result = contract(`
    import type * as Editor from "./external-editor";
    export function Toolbar(props: { editor: typeof Editor }) { return null; }
  `, "Toolbar", "component", { "external-editor.d.ts": "export declare function save(): void;" });
  assert.ok(result.unresolved.some(item => item.includes("editor") && item.includes("外部依赖")));
  assert.doesNotMatch(result.unresolved.join("\n"), /external-editor|[A-Z]:[\\/]|[\\"']\//i);
});

test("公共泛型保留约束、默认值与数组元素结构，不退回 SelectOption[]", () => {
  const result = contract(`
    interface SelectOption<T extends string = string> { value: T; label: string; disabled?: boolean }
    interface SelectProps<T extends string = string> { value: T | null; options: ReadonlyArray<SelectOption<T>>; onChange: (value: T) => void }
    export function Select<T extends string = string>(props: SelectProps<T>) { return null; }
  `, "Select");
  assertSelfContained(result.declaration);
  assert.match(result.declaration, /type SelectProps<T extends string = string>/);
  assert.match(result.declaration, /ReadonlyArray<SelectOption<T>>/);
  assert.match(result.declaration, /type SelectOption<T extends string = string> = \{ value: T; label: string;/);
  assert.match(result.declaration, /onChange: \(\(value: T\) => void\)/);
  assert.deepEqual(result.unresolved, []);
});

test("Hook 导出全部参数和返回状态，支持泛型与重载", () => {
  const result = contract(`
    interface Result<T> { value: T; setValue: (value: T) => void; pending?: boolean }
    export function useValue<T extends string = string>(initial: T, options?: { delayed?: boolean }): Result<T>;
    export function useValue(initial: number): Result<number>;
    export function useValue(initial: unknown, options?: unknown): unknown { return initial; }
  `, "useValue", "hook");
  assertSelfContained(result.declaration);
  assert.match(result.declaration, /<T extends string = string>\(initial: T, options\?/);
  assert.match(result.declaration, /\(initial: number\) => Result<number>/);
  assert.match(result.declaration, /type Result<T> = \{ value: T; setValue:/);
  assert.deepEqual(result.unresolved, []);
});

test("非泛型别名保留自身参数个数，Pick 仅展开需要的成员", () => {
  const result = contract(`
    interface Source<T> { read(): T }
    type Current = Source<string>;
    interface Files { copy: (id: number) => void; unused: (path: string) => void }
    export function Panel(props: { current: Current; files: Pick<Files, "copy"> }) { return null; }
  `, "Panel");
  assert.match(result.declaration, /current: Current;/);
  assert.match(result.declaration, /type Current = \{ read: \(\(\) => string\)/);
  assert.match(result.declaration, /files: \{ copy: \(\(id: number\) => void\)/);
  assert.doesNotMatch(result.declaration, /Current<|unused|Pick</);
});

test("外部对象和未解析依赖明确要求调用侧提供，有限字面量仍可展开", () => {
  const result = contract(`
    import type { ThirdPartyState, Placement } from "./__contract_vendor__";
    interface Props { external: ThirdPartyState; placement?: Placement; unresolved: MissingModel; data: unknown }
    export function View(props: Props) { return null; }
  `, "View", "component", { "__contract_vendor__.d.ts": `export interface ThirdPartyState { secret: string }; export type Placement = "top" | "bottom";` });
  assertSelfContained(result.declaration);
  assert.match(result.declaration, /external: unknown/);
  assert.doesNotMatch(result.declaration, /secret/);
  assert.match(result.declaration, /"top" \| "bottom"/);
  assert.ok(result.unresolved.some((item) => item.includes("ThirdPartyState") && item.includes("调用侧")));
  assert.ok(result.unresolved.some((item) => item.includes("unresolved")));
  assert.ok(result.unresolved.some((item) => item.includes("data")));
});

test("递归数据通过命名引用闭合，过大联合不会被伪装为完整契约", () => {
  const result = contract(`
    interface Tree { label: string; children?: Tree[] }
    type GiantUnion = ${Array.from({ length: 50 }, (_, index) => `"key${index}"`).join(" | ")};
    interface Props { tree: Tree; key: GiantUnion }
    export function View(props: Props) { return null; }
  `, "View");
  assertSelfContained(result.declaration);
  assert.equal(result.declaration.match(/type Tree =/g)?.length, 1);
  assert.match(result.declaration, /Array<Tree>/);
  assert.ok(result.unresolved.some((item) => item.includes("联合") && item.includes("导出上限")));
  assert.ok(result.declaration.length < 14000);
});

test("可调用对象保留嵌套回调语法，只读元组不丢失限定", () => {
  const result = contract(`
    interface Operation { (callback: (value: string) => void): number; label: string }
    interface Props { operation: Operation; range: readonly [number, number?] }
    export function View(props: Props) { return null; }
  `, "View");
  assertSelfContained(result.declaration);
  assert.match(result.declaration, /\(callback: \(\(value: string\) => void\)\): number/);
  assert.match(result.declaration, /readonly \[number, \(undefined \| number\)\?\]/);
  assert.deepEqual(result.unresolved, []);
});

test("内部组件捕获的外层泛型明确待提供，不输出未声明类型名", () => {
  const result = contract(`
    export function Outer<T>() {
      interface Captured { value: T }
      function Inner(props: { direct: T; captured: Captured; onMap: <U>(value: U) => U }) { return null; }
      return Inner;
    }
  `, "Inner");
  assertSelfContained(result.declaration);
  assert.doesNotMatch(result.declaration, /: T[; )]/);
  assert.match(result.declaration, /<U>\(value: U\) => U/);
  assert.ok(result.unresolved.some((item) => item.includes("泛型参数 T") && item.includes("外层上下文")));
});
