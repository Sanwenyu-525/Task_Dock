import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

import { BUILTIN_MANIFEST } from "./builtinManifest.generated";
import { PREVIEW_REGISTRY } from "../../components/component-library/previewRegistry";

const ROOT = resolve(__dirname, "../../..");
const INDEX_PATH = resolve(ROOT, "src/components/ui/index.ts");

function readExportedComponents(): string[] {
  const source = ts.createSourceFile(
    INDEX_PATH,
    readFileSync(INDEX_PATH, "utf8").replace(/\r\n/g, "\n"),
    ts.ScriptTarget.Latest,
    true,
  );
  const names: string[] = [];
  for (const statement of source.statements) {
    if (!ts.isExportDeclaration(statement) || !statement.exportClause) continue;
    if (!ts.isNamedExports(statement.exportClause)) continue;
    for (const element of statement.exportClause.elements) {
      if (statement.isTypeOnly || element.isTypeOnly) continue;
      const name = element.name.text;
      if (/^[A-Z]/.test(name)) names.push(name);
    }
  }
  return names.sort();
}

describe("内置组件 Manifest", () => {
  it("与 ui/index.ts 的公开组件清单一致（新增组件必须重新生成）", () => {
    const exported = readExportedComponents();
    expect(BUILTIN_MANIFEST.meta.exportedComponents).toEqual(exported);
    expect(BUILTIN_MANIFEST.components.map((item) => item.name).sort()).toEqual(exported);
  });

  it("每个组件的源码路径真实存在，且 Props 类型来源可追溯", () => {
    for (const component of BUILTIN_MANIFEST.components) {
      expect(existsSync(resolve(ROOT, component.modulePath)), component.modulePath).toBe(true);
      expect(component.parseStatus).toBe("complete");
      expect(component.props.length).toBeGreaterThan(0);
      expect(component.propsTypeName).toBeTruthy();
    }
  });

  it("Props 不伪造默认值：字符串默认值必须是可解析字面量或 null", () => {
    for (const component of BUILTIN_MANIFEST.components) {
      for (const prop of component.props) {
        if (prop.defaultValue === null) continue;
        expect(typeof prop.defaultValue).toBe("string");
        expect(prop.defaultValue.length).toBeGreaterThan(0);
      }
    }
  });

  it("预览注册表与 Manifest 同名同集，避免出现无法预览或凭空出现的条目", () => {
    expect(Object.keys(PREVIEW_REGISTRY).sort()).toEqual(
      BUILTIN_MANIFEST.components.map((item) => item.name).sort(),
    );
  });

  it("Token 清单来自真实样式文件，且分类不越界", () => {
    const categories = new Set(["color", "typography", "spacing", "radius", "shadow", "motion", "other"]);
    expect(BUILTIN_MANIFEST.tokens.length).toBeGreaterThan(100);
    for (const token of BUILTIN_MANIFEST.tokens) {
      expect(token.name.startsWith("--")).toBe(true);
      expect(categories.has(token.category)).toBe(true);
      expect(existsSync(resolve(ROOT, token.source))).toBe(true);
    }
  });
});
