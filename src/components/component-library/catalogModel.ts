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
  DesignTokenMeta,
  StyleAssetMeta,
} from "../../lib/componentLibrary/manifestTypes";

import type { ScannedComponentMeta } from "../../lib/componentLibrary/manifestTypes";
import type { ExternalAssetMetadata } from "../../lib/componentLibrary/externalTypes";
export type CatalogAssetType = "react-component" | "style" | "hook" | "design-token";
export type AssetReach = "global" | "shared" | "module" | "private" | "unknown";

export interface CatalogToken {
  name: string;
  value: string;
  source: string;
  category: string;
  line: number | null;
  selector?: string;
  scope?: string;
  themeValues?: DesignTokenMeta["themeValues"];
}


export interface CatalogAsset {
  reach?: AssetReach;
  line?: number | null;
  token?: CatalogToken;
  signature?: string;
  scanState?: string;
  sourceLabel?: string;
  projectId?: string | null;
  key: string;
  id: string;
  name: string;
  description: string;
  assetType: CatalogAssetType;
  modulePath: string;
  moduleGroup: string;
  layer: ComponentLayer;
  visibility: ComponentVisibility | "unknown";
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
  previewHost?: BuiltinComponentMeta;
  style: StyleAssetMeta | null;
  searchText: string;
}

function normalize(text: string): string {
  return text.toLocaleLowerCase().replace(/\s+/g, " ");
}

function makeSearchText(input: {
  name: string;
  description: string;
  purposeSummary?: string;
  modulePath: string;
  moduleGroup: string;
  aliases: string[];
  exportName?: string;
  exportNames?: readonly string[];
  category: string;
}): string {
  return normalize(
    [
      input.name, input.description, input.purposeSummary, input.modulePath, input.moduleGroup,
      input.exportName, ...(input.exportNames ?? []), ...input.aliases, input.category,
    ].filter(Boolean).join(" "),
  );
}

function moduleOf(path: string): string {
  return path.match(/^src\/(?:components\/|workbench\/creative\/)?([^/]+)/)?.[1] ?? path.split("/")[0];
}

function componentReach(asset: ComponentAssetMeta): AssetReach {
  if (asset.visibility === "public") return "global";
  if (asset.visibility === "private") return "private";
  return asset.usageLocations.some((usage) => moduleOf(usage.path) !== moduleOf(asset.modulePath))
    ? "shared" : "module";
}

export function builtinToCatalog(asset: ComponentAssetMeta): CatalogAsset {
  return {
    reach: asset.reach ?? componentReach(asset),
    line: asset.lineStart,
    key: asset.id,
    id: asset.id,
    name: asset.name,
    description: asset.purposeSummary || asset.description,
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
    aliases: [...new Set([...asset.aliases, ...asset.exportNames])],
    usageLocations: asset.usageLocations,
    usageCount: asset.usageCount,
    dependencyModules: asset.dependencyModules,
    sourceId: "builtin",
    builtin: asset,
    style: null,
    searchText: makeSearchText(asset),
  };
}

export function hasToolbarSample(style: StyleAssetMeta): boolean {
  return style.source === "src/components/files/files.css" && style.selector === ".fw-toolbar";
}

export function styleToCatalog(asset: StyleAssetMeta): CatalogAsset {
  const local = asset.scope === "module";
  const moduleGroup = asset.moduleGroup ?? "ui";
  return {
    reach: local ? "module" : "global",
    line: asset.lineStart,
    key: asset.id,
    id: asset.id,
    name: asset.name,
    description: asset.description,
    assetType: "style",
    modulePath: asset.source,
    moduleGroup,
    layer: local ? "internal" : "primitive",
    visibility: local ? "module" : "public",
    catalogScope: local || asset.previewCapability === "metadata-only" ? "engineering" : "reusable",
    reuseGroup: "style",
    catalogOrigin: asset.previewCapability === "metadata-only" ? "detected" : "configured",
    previewCapability: hasToolbarSample(asset) ? "display" : asset.previewCapability ?? "display",
    previewReason: asset.previewCapability === "metadata-only" ? "在所属页面的 CSS 作用域中使用。" : null,
    parseStatus: "complete",
    category: asset.category ?? "basic",
    exportName: "",
    exportKind: "named",
    props: [],
    propsTypeName: asset.selector,
    aliases: asset.selectors ?? [asset.selector],
    usageLocations: [],
    usageCount: 0,
    dependencyModules: [],
    sourceId: "builtin",
    builtin: null,
    style: asset,
    searchText: makeSearchText({ ...asset, modulePath: asset.source, moduleGroup, aliases: asset.selectors ?? [asset.selector], category: ["style", asset.category, ...(asset.context ?? [])].filter(Boolean).join(" ") }),
  };
}

export function tokenToCatalog(token: CatalogToken, key: string, sourceId: string): CatalogAsset {
  const local = token.scope === "module";
  const unconfirmed = token.scope === "unknown";
  return {
    key, id: key, sourceId, token, name: token.name, line: token.line,
    description: token.value, modulePath: token.source, moduleGroup: local || unconfirmed ? moduleOf(token.source) : "ui",
    assetType: "design-token", layer: "primitive", visibility: unconfirmed ? "unknown" : local ? "module" : "public",
    reach: unconfirmed ? "unknown" : local ? "module" : "global", catalogScope: "design-system", reuseGroup: "style",
    catalogOrigin: "detected", previewCapability: "display", previewReason: null,
    parseStatus: unconfirmed ? "partial" : "complete", category: token.category, exportName: "", exportKind: "unknown",
    props: [], propsTypeName: null, aliases: [token.name], usageLocations: [], usageCount: 0,
    dependencyModules: [], builtin: null, style: null,
    searchText: normalize([token.name, token.category, token.value, token.source, token.selector].join(" ")),
  };
}

export function scannedToCatalog(asset: ScannedComponentMeta & Partial<ExternalAssetMetadata>): CatalogAsset {
  const style = asset.style ?? null;
  const moduleGroup = asset.moduleGroup || moduleOf(asset.relativeFilePath);
  const aliases = [...new Set([asset.name, ...asset.aliases ?? [], ...asset.exportNames ?? [], ...style ? [style.selector] : []])];
  const visibility = asset.visibility ?? "module";
  return {
    key: `scan:${asset.sourceId}:${asset.id}`, id: asset.id, sourceId: asset.sourceId,
    name: asset.name, description: asset.description, assetType: asset.assetType ?? "react-component",
    line: asset.lineStart, modulePath: asset.relativeFilePath, moduleGroup,
    layer: asset.layer ?? "internal", visibility,
    reach: visibility === "private" ? "private" : visibility === "public" ? "global"
      : asset.usageLocations?.some((usage) => moduleOf(usage.path) !== moduleOf(asset.relativeFilePath)) ? "shared"
      : asset.visibility ? "module" : "unknown",
    catalogScope: asset.catalogScope ?? "engineering", reuseGroup: asset.reuseGroup ?? "none",
    catalogOrigin: asset.catalogOrigin ?? "detected", previewCapability: "metadata-only",
    previewReason: asset.diagnostics?.join("；") || (style ? "在项目所属样式作用域使用。" : "通过项目已连接的 Storybook 查看对应场景。"),
    parseStatus: asset.parseStatus, category: asset.category, exportName: asset.exportName,
    exportKind: asset.exportKind, props: asset.props, propsTypeName: asset.propsTypeName,
    aliases, usageLocations: asset.usageLocations ?? [], usageCount: asset.usageLocations?.length ?? 0,
    dependencyModules: asset.dependencyModules ?? [], builtin: null, style,
    searchText: makeSearchText({ ...asset, modulePath: asset.relativeFilePath, aliases, moduleGroup }),
  };
}

export function hookToCatalog(hook: Record<string, unknown>): CatalogAsset {
  const name = String(hook.name ?? "Hook");
  const modulePath = String(hook.modulePath ?? "");
  const id = String(hook.id ?? `hook:${modulePath}#${name}`);
  const description = String(hook.description ?? "");
  const visibility = hook.visibility === "public" || hook.visibility === "module" ? hook.visibility : "private";
  const exportKind = hook.exportKind === "default" || hook.exportKind === "named" ? hook.exportKind : "unknown";
  const exportName = typeof hook.exportName === "string" ? hook.exportName : "";
  const aliases = Array.isArray(hook.aliases) ? hook.aliases.filter((item): item is string => typeof item === "string") : [];
  const meta: BuiltinComponentMeta = {
    id,
    name,
    exportName,
    exportKind,
    modulePath,
    moduleGroup: String(hook.moduleGroup ?? "other"),
    assetType: "hook",
    isReactComponent: false,
    layer: "internal",
    visibility,
    catalogScope: "engineering",
    reuseGroup: "none",
    catalogOrigin: "detected",
    previewCapability: "metadata-only",
    previewReason: "Hook 不创建视觉预览；请在真实 Provider/宿主内验证行为。",
    category: "unknown",
    categoryOrigin: "detected",
    description,
    props: [],
    dataContract: hook.dataContract as BuiltinComponentMeta["dataContract"],
    propsTypeName: null,
    propsExtends: null,
    parseStatus: "partial",
    hasJSDoc: Boolean(description),
    aliases,
  };
  return {
    reach: visibility === "public" ? "global" : visibility === "private" ? "private" : "module",
    line: typeof hook.lineStart === "number" ? hook.lineStart : undefined,
    signature: typeof hook.signature === "string" ? hook.signature : undefined,
    key: id,
    id,
    name,
    description,
    assetType: "hook",
    modulePath,
    moduleGroup: meta.moduleGroup ?? "other",
    layer: "internal",
    visibility,
    catalogScope: "engineering",
    reuseGroup: "none",
    catalogOrigin: "detected",
    previewCapability: "metadata-only",
    previewReason: meta.previewReason ?? null,
    parseStatus: "partial",
    category: "unknown",
    exportName,
    exportKind,
    props: [],
    propsTypeName: null,
    aliases,
    usageLocations: [],
    usageCount: 0,
    dependencyModules: [],
    sourceId: "builtin",
    builtin: meta,
    style: null,
    searchText: makeSearchText({ name, description, modulePath, moduleGroup: meta.moduleGroup ?? "other", aliases, category: "hook" }),
  };
}

export function matchesCatalogQuery(asset: CatalogAsset, query: string): boolean {
  const needle = normalize(query.trim());
  if (!needle) return true;
  return asset.searchText.includes(needle);
}


export { buildUsageExample, buildUsageExampleFrom } from "./assetPrompt";
