//! 静态溯源与运行态场景测试互补：Adapter 必须实际挂载目录项所属生产组件。
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { BUILTIN_MANIFEST } from "../../../lib/componentLibrary/builtinManifest.generated";
import { PREVIEW_REGISTRATIONS } from "./registry";

const ROOT = resolve(__dirname, "../../../..");
describe("受控业务预览源码溯源", () => {
  it("每个业务 Adapter 从实际声明文件导入并挂载对应组件，不以复制 JSX 代替", () => {
    for (const entry of PREVIEW_REGISTRATIONS) {
      const asset = BUILTIN_MANIFEST.assets.find((item) => item.id === entry.componentId)!;
      if (asset.modulePath.startsWith("src/components/ui/")) continue;
      const adapterPath = resolve(__dirname, "adapters", `${entry.name}Adapter.tsx`);
      const source = ts.createSourceFile(adapterPath, readFileSync(adapterPath, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const bindings = new Set<string>();
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly) continue;
        const imported = resolve(dirname(adapterPath), statement.moduleSpecifier.text);
        if (![imported, `${imported}.tsx`, `${imported}.ts`, resolve(imported, "index.ts")].includes(resolve(ROOT, asset.modulePath))) continue;
        const clause = statement.importClause;
        if (clause?.name && asset.exportKind === "default") bindings.add(clause.name.text);
        if (clause?.namedBindings && ts.isNamedImports(clause.namedBindings)) {
          for (const item of clause.namedBindings.elements) {
            if (!item.isTypeOnly && (item.propertyName?.text ?? item.name.text) === asset.exportName) bindings.add(item.name.text);
          }
        }
      }
      const mounted = new Set<string>();
      const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) mounted.add(node.tagName.text);
        ts.forEachChild(node, visit);
      };
      visit(source);
      expect([...bindings].some((name) => mounted.has(name)), entry.componentId).toBe(true);
    }
  });
});
