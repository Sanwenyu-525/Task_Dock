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
  }, 15000);

  it("公开组件均有稳定 ID 的预览注册；受控业务预览也对应真实资产", () => {
    const publicIds = BUILTIN_MANIFEST.components.map((item) => item.id).sort();
    for (const id of publicIds) expect(PREVIEW_REGISTRY_BY_ID[id], id).toBeTruthy();
    const controlledBusinessIds = [
      "taskdock:src/components/files/FileList.tsx#FileList",
      "taskdock:src/components/clipboard/ClipboardItemCard.tsx#ClipboardItemCard",
      "taskdock:src/components/clipboard/ClipboardGroupCard.tsx#ClipboardGroupCard",
      "taskdock:src/workbench/WorkspaceNavigation.tsx#WorkspaceNavigation",
      "taskdock:src/components/Toast.tsx#Toast",
      "taskdock:src/workbench/WorkbenchThemeMenu.tsx#WorkbenchThemeMenu",
      "taskdock:src/components/shelf/ShelfPanel.tsx#ShelfPanel",
    ];
    const registeredIds = Object.keys(PREVIEW_REGISTRY_BY_ID).sort();
    expect(registeredIds).toHaveLength(publicIds.length + controlledBusinessIds.length);
    for (const id of controlledBusinessIds) expect(registeredIds, id).toContain(id);
    const assetIds = new Set(BUILTIN_MANIFEST.assets.map((asset) => asset.id));
    for (const id of registeredIds) expect(assetIds.has(id), id).toBe(true);
    const unregistered = BUILTIN_MANIFEST.assets.filter((asset) => !PREVIEW_REGISTRY_BY_ID[asset.id]);
    expect(unregistered.length).toBeGreaterThan(0);
    for (const asset of unregistered) {
      expect(asset.previewCapability).not.toBe("interactive");
    }
  });

  it("组件依赖与预览能力按声明隔离，不继承同文件其他组件的 Store 引用", () => {
    const toast = BUILTIN_MANIFEST.assets.find(
      (asset) => asset.id === "taskdock:src/components/Toast.tsx#Toast",
    );
    const toastItem = BUILTIN_MANIFEST.assets.find(
      (asset) => asset.id === "taskdock:src/components/Toast.tsx#ToastItem",
    );
    expect(toast?.dependencyModules).toEqual(["../store/useUiStore"]);
    expect(toastItem?.dependencyModules).toEqual(expect.arrayContaining(["react", "lucide-react"]));
    expect(toastItem?.dependencyModules).not.toContain("../store/useUiStore");
    expect(toast?.previewCapability).toBe("interactive");
    expect(toastItem?.previewCapability).toBe("metadata-only");
  });

  it("无法确认的分类保留 unknown，不伪造业务/复合精度", () => {
    const toastItem = BUILTIN_MANIFEST.assets.find(
      (asset) => asset.id === "taskdock:src/components/Toast.tsx#ToastItem",
    );
    expect(toastItem?.category).toBe("unknown");
    const allowed = new Set(["basic", "composite", "layout", "business", "internal", "page", "unknown"]);
    for (const asset of BUILTIN_MANIFEST.assets) {
      expect(allowed.has(asset.category), asset.id).toBe(true);
      expect(["detected", "configured", "user"]).toContain(asset.catalogOrigin);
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
