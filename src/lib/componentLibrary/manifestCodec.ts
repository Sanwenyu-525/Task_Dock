//! 目录与详情共用解码；此模块不静态引用任何完整详情或组件运行时。
import type { BuiltinManifest, ComponentAssetMeta, ComponentPropMeta, DesignTokenMeta, StyleAssetMeta } from "./manifestTypes";

type PackedTable = { keys: string[]; rows: unknown[][] };
type PackedStyles = {
  descriptions?: Record<string, string>;
  sources: Array<[string, "global" | "module", string, string]>;
  contexts: string[][];
  rows: Array<[string, string, number, number, number, number, string | null, string, string[] | null,
    (StyleAssetMeta["keyframes"] | null)?, (string[] | null)?]>;
  curated: StyleAssetMeta[];
};
type PackedComponents = {
  properties: Array<[string, number]>;
  propertyBodies: Array<Omit<ComponentPropMeta, "name">>;
  rows: Array<Omit<ComponentAssetMeta, "props"> & { props: number[] }>;
};

export interface BuiltinDetailCollections {
  assets: ComponentAssetMeta[];
  hooks: Array<Record<string, unknown>>;
  tokens: DesignTokenMeta[];
  styleAssets: StyleAssetMeta[];
}

function unpackTable<T>(table: PackedTable): T[] {
  return table.rows.map((row) => Object.fromEntries(table.keys.map((key, index) => [key, row[index]])) as T);
}

function unpackStyles(data: PackedStyles): StyleAssetMeta[] {
  return [
    ...data.curated,
    ...data.rows.map(([key, selector, file, lineStart, lineEnd, contextIndex, declarations, category, selectors, keyframes, unresolvedAnimations]): StyleAssetMeta => {
      const [source, scope, moduleGroup, sourceHash] = data.sources[file];
      const context = data.contexts[contextIndex];
      const id = "taskdock:style:" + source + "#" + key;
      return {
        id, name: selector, selector, selectors: selectors ?? [selector],
        description: data.descriptions?.[id] ?? context.join(" → "), source, scope, moduleGroup, sourceHash,
        lineStart, lineEnd, context, ...(declarations === null ? {} : { declarations }), category,
        ...(keyframes ? { keyframes } : {}), ...(unresolvedAnimations?.length ? { unresolvedAnimations } : {}),
        states: [], variants: [], sizes: [], demo: { element: "", text: "" },
        usage: "源码样式规则；未登记受控 DOM 场景，不自动执行或伪造视觉预览。",
        previewCapability: "metadata-only",
      };
    }),
  ];
}

export function decodeBuiltinDetails(data: {
  components: PackedComponents; styles: PackedStyles;
  hooks: BuiltinDetailCollections["hooks"]; tokens: DesignTokenMeta[];
}): BuiltinDetailCollections {
  const properties = data.components.properties.map(([name, index]) => ({ ...data.components.propertyBodies[index], name }));
  return {
    assets: data.components.rows.map((asset) => ({ ...asset, props: asset.props.map((index) => properties[index]) })),
    styleAssets: unpackStyles(data.styles), hooks: data.hooks, tokens: data.tokens,
  };
}

export function decodeBuiltinCatalog(data: {
  meta: BuiltinManifest["meta"]; assets: PackedTable; hooks: PackedTable; tokens: PackedTable; styles: PackedStyles;
}): BuiltinManifest {
  const assets = unpackTable<ComponentAssetMeta>(data.assets).map((asset) => ({ ...asset,
    props: [], propsTypeName: null, propsExtends: null, usageLocations: [], dependencyModules: [], declarationHash: "",
  }));
  return {
    meta: data.meta, assets, components: assets.filter((asset) => asset.visibility === "public"),
    hooks: unpackTable(data.hooks), tokens: unpackTable(data.tokens), styleAssets: unpackStyles(data.styles),
  };
}
