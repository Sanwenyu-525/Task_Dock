import { describe, expect, it } from "vitest";

import { BUILTIN_MANIFEST } from "../../lib/componentLibrary/builtinManifest.generated";
import { buildUsageExampleFrom, builtinToCatalog, matchesCatalogQuery } from "./catalogModel";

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
  it("公共命名导出使用公共 barrel，不伪造相对路径", () => {
    const example = buildUsageExampleFrom({
      modulePath: "src/components/ui/Select.tsx",
      name: "Select",
      exportName: "Select",
      exportKind: "named",
      visibility: "public",
    });
    expect(example).toContain('import { Select } from "@/components/ui";');
    expect(example).toContain("<Select />");
    expect(example.split("\n").length).toBeGreaterThan(2);
  });

  it("默认导出保留 default import，别名使用真实导出名", () => {
    const example = buildUsageExampleFrom({
      modulePath: "src/components/ui/Dialog.tsx",
      name: "DialogPanel",
      exportName: "DialogPanel",
      exportKind: "default",
      visibility: "private",
    });
    expect(example).toContain('import DialogPanel from "@/components/ui/Dialog";');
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
    expect(example).toContain('import { ClipboardItemCard } from "@/components/clipboard/ClipboardItemCard";');
  });
});
