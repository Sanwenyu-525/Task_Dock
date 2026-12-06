import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import { BUILTIN_CATALOG } from "../../lib/componentLibrary/builtinCatalog.generated";
import { buildUsageExampleFrom, builtinToCatalog, hookToCatalog, matchesCatalogQuery, styleToCatalog, tokenToCatalog } from "./catalogModel";

import { assetPrompt } from "./assetPrompt";
import { PURPOSES, purposeOf } from "./catalogPurpose";

it("组件和 Hook 的通用提示词带走数据结构及交互，项目内提示词保留定位信息", () => {
  const rules = BUILTIN_MANIFEST.assets.find(asset => asset.name === "SkillPrincipleRules")!;
  const component = builtinToCatalog(rules);
  const portable = assetPrompt(component, "portable");
  for (const fact of ["type SkillPrincipleGuide", "type OpenPrincipleSource", "可折叠详情", "onUse"]) {
    expect(portable).toContain(fact);
  }
  expect(portable).not.toContain(rules.modulePath);
  expect(portable).not.toMatch(/taskdock:src|对照真实宿主|源码使用说明/);
  expect(assetPrompt(component, "reuse")).toContain(rules.modulePath);

  const hook = hookToCatalog(BUILTIN_MANIFEST.hooks.find(asset => asset.name === "useListNavigation")!);
  const hookPrompt = assetPrompt(hook, "portable");
  for (const field of ["labelOf", "items:", "step:", "typeahead:"]) expect(hookPrompt).toContain(field);
  expect(hookPrompt).not.toMatch(/src\/|视觉细节/);
});

it("当前源码中的用途记录均进入该声明的轻目录，无需读取详情", () => {
  const reviews = import.meta.glob<Record<string, Record<string, [string, string]>>>(
    "../../../scripts/component-purposes/*.json", { eager: true, import: "default" },
  );
  const declarations = new Map(BUILTIN_CATALOG.assets.map(asset => [asset.modulePath + "#" + asset.name, asset]));
  expect(Object.keys(reviews).length).toBeGreaterThan(0);
  for (const files of Object.values(reviews)) {
    for (const [path, symbols] of Object.entries(files)) {
      for (const [name, [purpose, summary]] of Object.entries(symbols)) {
        const key = path + "#" + name;
        const entry = declarations.get(key);
        if (!entry) {
          // 不同分支可以登记尚未合入的组件；当前源码若已有声明，仍必须能在轻目录找到它。
          const file = resolve(__dirname, "../../..", path);
          if (!existsSync(file)) continue;
          const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
          const hasDeclaration = (node: ts.Node): boolean =>
            ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
              !!node.name && ts.isIdentifier(node.name) && node.name.text === name) ||
            !!ts.forEachChild(node, child => hasDeclaration(child) || undefined);
          if (!hasDeclaration(source)) continue;
        }
        expect(entry, key).toBeDefined();
        const asset = builtinToCatalog(entry!);
        expect(PURPOSES, key).toContain(purpose);
        expect(purposeOf(asset), key).toBe(purpose);
        expect(asset.description, key).toBe(summary);
        expect(asset.props, key).toEqual([]);
      }
    }
  }
});

it("按字号搜索能找到阅读操作和四条局部样式，通用提示词包含实际行为与声明", () => {
  const component = builtinToCatalog(BUILTIN_MANIFEST.assets.find(asset => asset.name === "TextFontSizeControl")!);
  expect(purposeOf(component)).toBe("actions");
  expect(matchesCatalogQuery(component, "字号")).toBe(true);
  const prompt = assetPrompt(component, "portable");
  for (const detail of ["onStep(-1)", "onStep(1)", "11–20", "保留编辑焦点"]) expect(prompt).toContain(detail);
  expect(prompt).not.toContain(component.modulePath);

  const path = "src/components/files/text-font-size-control.css";
  const rules = BUILTIN_MANIFEST.styleAssets.filter(rule => rule.source === path);
  expect(rules.map(rule => rule.selector).sort()).toEqual([
    ".fw-text-editor-status", ".fw-text-font-size-control", ".fw-text-font-size-label", ".fw-text-font-size-value",
  ]);
  for (const rule of rules) {
    const entry = styleToCatalog(BUILTIN_CATALOG.styleAssets.find(asset => asset.id === rule.id)!);
    expect(entry.reach).toBe("module");
    expect(purposeOf(entry)).toBe("styles");
    expect(matchesCatalogQuery(entry, "字号")).toBe(true);
    const prompt = assetPrompt(styleToCatalog(rule), "portable");
    expect(prompt).toContain(rule.selector);
    expect(prompt).toContain(rule.declarations);
    expect(prompt).not.toContain(path);
  }
});

it("同一文件的声明按实际场景分别归类，场景可搜索并进入两种提示词", () => {
  const cases = [
    ["RecordEditor", "editing", "秘密字段"],
    ["CategoryRail", "navigation", "分类"],
    ["DeleteVaultDialog", "feedback", "确认文本"],
  ] as const;
  for (const [symbol, purpose, query] of cases) {
    const raw = BUILTIN_MANIFEST.assets.find(asset =>
      asset.modulePath === "src/components/vault/VaultPanel.tsx" && asset.name === symbol)!;
    const asset = builtinToCatalog(raw);
    expect(purposeOf(asset)).toBe(purpose);
    expect(matchesCatalogQuery(asset, query)).toBe(true);
    expect(asset.description).toBe(raw.purposeSummary);
    for (const mode of ["reuse", "portable"] as const) expect(assetPrompt(asset, mode)).toContain(asset.description);
  }
});

it("搜索索引包含独立的导出名、次要导出、别名及目录元数据，且保留稳定标识", () => {
  const asset = {
    ...BUILTIN_MANIFEST.assets[0],
    name: "Visible title",
    exportName: "PrimaryExport",
    exportNames: ["SecondaryExport"],
    aliases: ["LegacyAlias"],
    description: "Custom purpose",
    modulePath: "src/example/declaration.tsx",
    moduleGroup: "Widgets",
  };
  const catalog = builtinToCatalog(asset);
  for (const query of ["visible title", " PRIMARYEXPORT ", "secondaryexport", "legacyalias", "custom purpose", "example/declaration.tsx", "widgets"]) {
    expect(matchesCatalogQuery(catalog, query)).toBe(true);
  }
  expect(matchesCatalogQuery(catalog, "not indexed")).toBe(false);
  expect(catalog.key).toBe(asset.id);
  expect(catalog.id).toBe(asset.id);
});

describe("组件使用示例", () => {
  it("生成骨架采用以仓库根为基准的路径，避免假定别名存在", () => {
    const example = buildUsageExampleFrom({
      modulePath: "src/components/ui/Select.tsx",
      name: "Select",
      exportName: "Select",
      exportKind: "named",
      visibility: "public",
    });
    expect(example).toContain('import { Select } from "./src/components/ui/Select";');
    expect(example).toContain("<Select />");
    expect(example.split("\n").length).toBeGreaterThan(2);
  });

  it("默认导出保留 default import，别名使用真实导出名", () => {
    const example = buildUsageExampleFrom({
      modulePath: "src/components/ui/Dialog.tsx",
      name: "DialogPanel",
      exportName: "DialogPanel",
      exportKind: "default",
      visibility: "module",
    });
    expect(example).toContain('import DialogPanel from "./src/components/ui/Dialog";');
    expect(example).not.toContain("import { DialogPanel }");
  });

  it("模块内部命名导出从实际声明模块导入", () => {
    const example = buildUsageExampleFrom({
      modulePath: "src/components/clipboard/ClipboardItemCard.tsx",
      name: "ClipboardItemCard",
      exportName: "ClipboardItemCard",
      exportKind: "named",
      visibility: "module",
    });
    expect(example).toContain('import { ClipboardItemCard } from "./src/components/clipboard/ClipboardItemCard";');
  });
});

it("私有组件只给出声明定位，生成骨架保留必填参数", () => {
  const component = BUILTIN_MANIFEST.assets.find(asset => asset.name === "SearchField" && asset.moduleGroup === "ui")!;
  const example = buildUsageExampleFrom(component);
  for (const name of ["value", "onChange", "ariaLabel"]) expect(example).toContain(name + "={");
  expect(buildUsageExampleFrom({ ...component, visibility: "private" })).not.toContain("import ");
});

it("局部规则的两个 AI 动作保留选择器、条件与生效声明", () => {
  const rule = BUILTIN_MANIFEST.styleAssets.find(asset => asset.selector === ".fw-toolbar")!;
  const style = styleToCatalog({ ...rule, context: ["@media (max-width: 960px)"] });
  expect(style.reach).toBe("module");
  const reuse = assetPrompt(style, "reuse");
  const portable = assetPrompt(style, "portable");
  expect(reuse).toContain(style.modulePath + ":" + style.line);
  for (const prompt of [reuse, portable]) {
    expect(prompt).toContain(".fw-toolbar");
    expect(prompt).toContain("@media (max-width: 960px)");
    expect(prompt).toContain(rule.declarations);
  }
});

it("私有 Hook 和模块 Token 的提示词遵守可见性与作用域", () => {
  const hook = hookToCatalog({ name:"useExample", modulePath:"src/example/Hooks.ts", visibility:"private", signature:"(value: number): number" });
  expect(assetPrompt(hook, "reuse")).toContain("文件私有");
  expect(assetPrompt(hook, "reuse")).not.toContain("import ");
  expect(assetPrompt(hook, "portable")).toContain("(value: number): number");
  const token = tokenToCatalog({ name:"--local", category:"color", value:"red", scope:"module", selector:".example", source:"src/example/layout.css", line:9 }, "t", "fixture");
  const prompt = assetPrompt(token, "portable");
    expect(prompt).toContain("--local: red;");
  expect(prompt).toContain(".example");
  expect(prompt).not.toContain("当前页面生效值");
  const legacy = tokenToCatalog({ ...token.token!, scope: "unknown", selector: "<legacy-unresolved>" }, "old", "fixture");
  expect(legacy.reach).toBe("unknown");
  expect(legacy.parseStatus).toBe("partial");
  expect(assetPrompt(legacy, "reuse")).toContain("重新扫描后确认");
});
