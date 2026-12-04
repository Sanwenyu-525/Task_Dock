//! 组件库目录模型：把内置资产、外部扫描条目与样式资产归一成可筛选条目。
//!
//! 不渲染 React 组件，也不执行任何用户代码；搜索使用预归一化文本。

import type {
  BuiltinComponentMeta,
  ComponentAssetMeta,
  ComponentCatalogScope,
  ComponentLayer,
  ComponentPreviewCapability,
  ComponentPropMeta,
  ComponentReuseGroup,
  ComponentVisibility,
  CategoryOrigin,
  ScannedComponentMeta,
  StyleAssetMeta,
} from "../../lib/componentLibrary/manifestTypes";

export type CatalogAssetType = "react-component" | "style" | "hook";

export interface CatalogAsset {
  key: string;
  id: string;
  name: string;
  description: string;
  assetType: CatalogAssetType;
  modulePath: string;
  moduleGroup: string;
  layer: ComponentLayer;
  visibility: ComponentVisibility;
  catalogScope: ComponentCatalogScope;
  reuseGroup: ComponentReuseGroup;
  catalogOrigin: CategoryOrigin;
  previewCapability: ComponentPreviewCapability;
  previewReason: string | null;
  parseStatus: string;
  category: string;
  exportName: string;
  exportKind: string;
  props: ComponentPropMeta[];
  propsTypeName: string | null;
  aliases: string[];
  usageLocations: Array<{ path: string; line: number }>;
  usageCount: number;
  dependencyModules: string[];
  sourceId: string;
  builtin: BuiltinComponentMeta | null;
  style: StyleAssetMeta | null;
  searchText: string;
}

function normalize(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/g, " ");
}

function makeSearchText(input: {
  name: string;
  description: string;
  modulePath: string;
  moduleGroup: string;
  aliases: string[];
  exportName?: string;
  exportNames?: readonly string[];
  category: string;
}): string {
  return normalize(
    [
      input.name, input.description, input.modulePath, input.moduleGroup,
      input.exportName, ...(input.exportNames ?? []), ...input.aliases, input.category,
    ].filter(Boolean).join(" "),
  );
}

export function builtinToCatalog(asset: ComponentAssetMeta): CatalogAsset {
  return {
    key: asset.id,
    id: asset.id,
    name: asset.name,
    description: asset.description,
    assetType: "react-component",
    modulePath: asset.modulePath,
    moduleGroup: asset.moduleGroup,
    layer: asset.layer,
    visibility: asset.visibility,
    catalogScope: asset.catalogScope ?? (asset.visibility === "public" ? "reusable" : "engineering"),
    reuseGroup: asset.reuseGroup ?? (asset.visibility === "public" ? "public-ui" : "none"),
    catalogOrigin: asset.catalogOrigin ?? "detected",
    previewCapability: asset.previewCapability,
    previewReason: asset.previewReason,
    parseStatus: asset.parseStatus,
    category: asset.category,
    exportName: asset.exportName,
    exportKind: asset.exportKind,
    props: asset.props,
    propsTypeName: asset.propsTypeName,
    aliases: asset.aliases,
    usageLocations: asset.usageLocations,
    usageCount: asset.usageCount,
    dependencyModules: asset.dependencyModules,
    sourceId: "builtin",
    builtin: asset,
    style: null,
    searchText: makeSearchText(asset),
  };
}

export function styleToCatalog(asset: StyleAssetMeta): CatalogAsset {
  return {
    key: asset.id,
    id: asset.id,
    name: asset.name,
    description: asset.description,
    assetType: "style",
    modulePath: asset.source,
    moduleGroup: "ui",
    layer: "primitive",
    visibility: "public",
    catalogScope: "reusable",
    reuseGroup: "style",
    catalogOrigin: "configured",
    previewCapability: "display",
    previewReason: null,
    parseStatus: "complete",
    category: "basic",
    exportName: "",
    exportKind: "named",
    props: [],
    propsTypeName: asset.selector,
    aliases: [asset.selector],
    usageLocations: [],
    usageCount: 0,
    dependencyModules: [],
    sourceId: "builtin",
    builtin: null,
    style: asset,
    searchText: makeSearchText({ ...asset, modulePath: asset.source, moduleGroup: "ui", aliases: [asset.selector], category: "style" }),
  };
}

export function scannedToCatalog(asset: ScannedComponentMeta): CatalogAsset {
  return {
    key: `scan:${asset.id}`,
    id: asset.id,
    name: asset.name,
    description: asset.description,
    assetType: "react-component",
    modulePath: asset.relativeFilePath,
    moduleGroup: "external",
    layer: "business",
    visibility: "module",
    catalogScope: "engineering",
    reuseGroup: "none",
    catalogOrigin: "detected",
    previewCapability: "metadata-only",
    previewReason: "外部项目条目未登记静态预览；可通过 Storybook 隔离预览",
    parseStatus: asset.parseStatus,
    category: asset.category,
    exportName: asset.exportName,
    exportKind: asset.exportKind,
    props: asset.props,
    propsTypeName: asset.propsTypeName,
    aliases: [asset.name, asset.exportName],
    usageLocations: [],
    usageCount: 0,
    dependencyModules: [],
    sourceId: asset.sourceId,
    builtin: null,
    style: null,
    searchText: makeSearchText({
      name: asset.name,
      description: asset.description,
      modulePath: asset.relativeFilePath,
      moduleGroup: "external",
      exportName: asset.exportName,
      aliases: [asset.name],
      category: asset.category,
    }),
  };
}

export function hookToCatalog(hook: Record<string, unknown>): CatalogAsset {
  const name = String(hook.name ?? "Hook");
  const modulePath = String(hook.modulePath ?? "");
  const id = String(hook.id ?? `hook:${modulePath}#${name}`);
  const description = String(hook.description ?? "");
  const meta: BuiltinComponentMeta = {
    id,
    name,
    exportName: name,
    exportKind: "named",
    modulePath,
    moduleGroup: String(hook.moduleGroup ?? "other"),
    assetType: "hook",
    isReactComponent: false,
    layer: "internal",
    visibility: "module",
    catalogScope: "engineering",
    reuseGroup: "none",
    catalogOrigin: "detected",
    previewCapability: "metadata-only",
    previewReason: "Hook 不创建视觉预览；请在真实 Provider/宿主内验证行为。",
    category: "unknown",
    categoryOrigin: "detected",
    description,
    props: [],
    propsTypeName: null,
    propsExtends: null,
    parseStatus: "partial",
    hasJSDoc: Boolean(description),
    aliases: [name],
  };
  return {
    key: id,
    id,
    name,
    description,
    assetType: "hook",
    modulePath,
    moduleGroup: meta.moduleGroup ?? "other",
    layer: "internal",
    visibility: "module",
    catalogScope: "engineering",
    reuseGroup: "none",
    catalogOrigin: "detected",
    previewCapability: "metadata-only",
    previewReason: meta.previewReason ?? null,
    parseStatus: "partial",
    category: "unknown",
    exportName: name,
    exportKind: "named",
    props: [],
    propsTypeName: null,
    aliases: [name],
    usageLocations: [],
    usageCount: 0,
    dependencyModules: [],
    sourceId: "builtin",
    builtin: meta,
    style: null,
    searchText: makeSearchText({ name, description, modulePath, moduleGroup: meta.moduleGroup ?? "other", aliases: [name], category: "hook" }),
  };
}

export function matchesCatalogQuery(asset: CatalogAsset, query: string): boolean {
  const needle = normalize(query.trim());
  if (!needle) return true;
  return asset.searchText.includes(needle);
}

/** 根据最小元数据生成真实导出契约的示例，供详情与完整预览共用。 */
export function buildUsageExampleFrom(input: {
  modulePath: string;
  name: string;
  exportName: string;
  exportKind: string;
  visibility?: ComponentVisibility | null;
}): string {
  const moduleName = input.modulePath.replace(/\.(tsx?|jsx?)$/, "").replace(/^src\//, "");
  const alias = input.exportName || input.name;
  const importLine =
    input.exportKind === "default"
      ? `import ${alias} from "@/${moduleName}";`
      : (input.visibility ?? "public") === "public"
        ? `import { ${alias} } from "@/components/ui";`
        : `import { ${alias} } from "@/${moduleName}";`;
  return [importLine, "", "// 真实使用示例：按组件实际 Props 传入。", `<${input.name} />`].join("\n");
}

/** 生成符合真实导出契约的最小示例，不忽略 default / alias。 */
export function buildUsageExample(asset: CatalogAsset): string {
  if (asset.style) {
    const variant = asset.style.variants[0]?.className ? ` ${asset.style.variants[0].className}` : "";
    return `<!-- 真实公共类；无需 import 新的 Button 组件 -->\n<button class="${asset.style.selector.replace(/^\./, "")}${variant}">按钮</button>`;
  }
  const base = buildUsageExampleFrom(asset);
  if (asset.previewCapability === "host-required") {
    return base.replace(
      "// 真实使用示例：按组件实际 Props 传入。",
      "// 该组件依赖宿主（Store/IPC/文件系统）；请在真实业务 Provider 内使用，预览不执行业务写入。",
    );
  }
  return base;
}
