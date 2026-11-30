import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

import { BUILTIN_MANIFEST } from "./builtinManifest.generated";
import { PREVIEW_REGISTRY_BY_ID } from "../../components/component-library/previewRegistry";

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
  it("兼容公开组件子集与 ui/index.ts 一致（新增组件必须重新生成）", () => {
    const exported = readExportedComponents();
    expect(BUILTIN_MANIFEST.meta.exportedComponents).toEqual(exported);
    expect(BUILTIN_MANIFEST.components.map((item) => item.name).sort()).toEqual(exported);
  });

  it("公开组件源码路径真实存在，解析状态为合法枚举且不伪造 Props", () => {
    const allowed = new Set(["complete", "partial", "unsupported"]);
    for (const component of BUILTIN_MANIFEST.components) {
      expect(existsSync(resolve(ROOT, component.modulePath)), component.modulePath).toBe(true);
      expect(allowed.has(component.parseStatus), component.name).toBe(true);
      for (const prop of component.props) {
        expect(prop.name.length).toBeGreaterThan(0);
        if (prop.defaultValue !== null) expect(typeof prop.defaultValue).toBe("string");
      }
    }
  });

  it("全量资产 ID 唯一，并可由稳定 ID 追溯声明模块", () => {
    const ids = BUILTIN_MANIFEST.assets.map((asset) => asset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const asset of BUILTIN_MANIFEST.assets) {
      expect(asset.id.startsWith("taskdock:")).toBe(true);
      expect(asset.id).toContain(asset.modulePath);
      expect(existsSync(resolve(ROOT, asset.modulePath)), asset.modulePath).toBe(true);
    }
  });

  it("公开组件均有稳定 ID 的预览注册；受控业务预览也对应真实资产", () => {
    const publicIds = BUILTIN_MANIFEST.components.map((item) => item.id).sort();
    for (const id of publicIds) expect(PREVIEW_REGISTRY_BY_ID[id], id).toBeTruthy();
    const registeredIds = Object.keys(PREVIEW_REGISTRY_BY_ID).sort();
    expect(registeredIds).toHaveLength(publicIds.length + 1);
    expect(registeredIds).toContain("taskdock:src/components/files/FileList.tsx#FileList");
    const assetIds = new Set(BUILTIN_MANIFEST.assets.map((asset) => asset.id));
    for (const id of registeredIds) expect(assetIds.has(id), id).toBe(true);
    const unregistered = BUILTIN_MANIFEST.assets.filter((asset) => !PREVIEW_REGISTRY_BY_ID[asset.id]);
    expect(unregistered.length).toBeGreaterThan(0);
    for (const asset of unregistered) {
      expect(asset.previewCapability).not.toBe("interactive");
    }
  });

  it("样式资产选择器来自真实源码，且不冒充 React 组件", () => {
    expect(BUILTIN_MANIFEST.styleAssets.length).toBeGreaterThan(0);
    for (const style of BUILTIN_MANIFEST.styleAssets) {
      const source = readFileSync(resolve(ROOT, style.source), "utf8");
      expect(source.includes(style.selector), `${style.selector} in ${style.source}`).toBe(true);
      expect(style.id).not.toMatch(/#[A-Z]/);
    }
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
