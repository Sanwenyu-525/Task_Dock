//! 确定性清单编码：首开只解码目录；完整元数据仅保存在稳定详情分片。
const literal = (value) => JSON.stringify(JSON.stringify(value));
const generated = "// 由 scripts/component-manifest.mjs 生成，请勿手改。\n";
export const DETAIL_SHARD_COUNT = 64;

function moduleOf(path) {
  return path.match(/^src\/(?:components\/|workbench\/creative\/)?([^/]+)/)?.[1] ?? path.split("/")[0];
}

function componentSummary(asset) {
  const { props, propsTypeName, propsExtends, usageLocations, dependencyModules,
    usageNotes, declarationHash, dataContract, portableView, ...summary } = asset;
  return {
    ...summary,
    reach: asset.visibility === "public" ? "global" : asset.visibility === "private" ? "private"
      : usageLocations.some((usage) => moduleOf(usage.path) !== moduleOf(asset.modulePath)) ? "shared" : "module",
  };
}

function packTable(records) {
  const keys = [...new Set(records.flatMap(Object.keys))];
  return { keys, rows: records.map((record) => keys.map((key) => record[key] ?? null)) };
}

function packStyles(assets) {
  const sources = [];
  const descriptions = {};
  const indexes = new Map();
  const contexts = [];
  const contextIndexes = new Map();
  const curated = assets.filter((asset) => asset.previewCapability === "display");
  const rows = assets.filter((asset) => asset.previewCapability !== "display").map((asset) => {
    let sourceIndex = indexes.get(asset.source);
    if (sourceIndex === undefined) {
      sourceIndex = sources.length;
      indexes.set(asset.source, sourceIndex);
      sources.push([asset.source, asset.scope, asset.moduleGroup, asset.sourceHash]);
    }
    const contextKey = JSON.stringify(asset.context ?? []);
    if (asset.description && asset.description !== (asset.context ?? []).join(" → ")) descriptions[asset.id] = asset.description;
    if (!contextIndexes.has(contextKey)) {
      contextIndexes.set(contextKey, contexts.length);
      contexts.push(asset.context ?? []);
    }
    const row = [asset.id.slice(asset.id.lastIndexOf("#") + 1), asset.selector, sourceIndex,
      asset.lineStart, asset.lineEnd, contextIndexes.get(contextKey), asset.declarations, asset.category,
      asset.selectors?.length > 1 ? asset.selectors : null];
    if (asset.keyframes !== undefined || asset.unresolvedAnimations?.length) row.push(asset.keyframes ?? null, asset.unresolvedAnimations ?? null);
    return row;
  });
  return { sources, contexts, rows, curated, ...(Object.keys(descriptions).length ? { descriptions } : {}) };
}

function packComponents(assets) {
  const properties = [];
  const indexes = new Map();
  const propertyBodies = [];
  const bodyIndexes = new Map();
  const rows = assets.map((asset) => ({ ...asset, props: asset.props.map((property) => {
    const key = JSON.stringify(property);
    if (!indexes.has(key)) {
      const { name, ...body } = property;
      const bodyKey = JSON.stringify(body);
      if (!bodyIndexes.has(bodyKey)) {
        bodyIndexes.set(bodyKey, propertyBodies.length);
        propertyBodies.push(body);
      }
      indexes.set(key, properties.length);
      properties.push([name, bodyIndexes.get(bodyKey)]);
    }
    return indexes.get(key);
  }) }));
  return { properties, propertyBodies, rows };
}

export function builtinDetailShard(kind, id) {
  let hash = 2166136261;
  for (const character of `${kind}:${id}`) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  return ((hash >>> 0) % DETAIL_SHARD_COUNT).toString(16).padStart(2, "0");
}

export function renderManifestOutputs(manifest) {
  const { meta, assets, hooks, tokens, styleAssets } = manifest;
  const groups = Array.from({ length: DETAIL_SHARD_COUNT }, () => ({ assets: [], hooks: [], tokens: [], styleAssets: [] }));
  for (const [kind, field] of [["react-component", "assets"], ["hook", "hooks"], ["design-token", "tokens"], ["style", "styleAssets"]]) {
    for (const asset of manifest[field]) {
      const id = asset.id ?? `token:${asset.name}`;
      const shard = builtinDetailShard(kind, id);
      groups[parseInt(shard, 16)][field].push(asset);
    }
  }
  const shards = groups.map((group, number) => {
    const key = number.toString(16).padStart(2, "0");
    const packed = { components: packComponents(group.assets), styles: packStyles(group.styleAssets),
      hooks: group.hooks, tokens: group.tokens };
    return { key, filename: `builtinDetails.${key}.generated.ts`, text: generated
      + 'import { decodeBuiltinDetails } from "./manifestCodec";\n'
      + `export const BUILTIN_DETAILS = decodeBuiltinDetails(JSON.parse(${literal(packed)}));\n` };
  });
  const imports = shards.map(({ key, filename }) => `import { BUILTIN_DETAILS as detail${key} } from "./${filename.replace(/\.ts$/, "")}";`).join("\n");
  const grouped = `const details = [${shards.map(({ key }) => `detail${key}`).join(", ")}];\n`;
  const catalogImport = 'import { BUILTIN_CATALOG } from "./builtinCatalog.generated";\n';
  const components = generated + catalogImport + imports + "\n" + grouped
    + 'const assets = new Map(details.flatMap((detail) => detail.assets).map((asset) => [asset.id, asset]));\n'
    + 'export const BUILTIN_COMPONENT_ASSETS = BUILTIN_CATALOG.assets.map((asset) => assets.get(asset.id)!);\n';
  const styles = generated + catalogImport + imports + "\n" + grouped
    + 'const assets = new Map(details.flatMap((detail) => detail.styleAssets).map((asset) => [asset.id, asset]));\n'
    + 'export const BUILTIN_STYLE_ASSETS = BUILTIN_CATALOG.styleAssets.map((asset) => assets.get(asset.id)!);\n';
  const manifestText = generated + 'import type { BuiltinManifest } from "./manifestTypes";\n'
    + 'import { BUILTIN_COMPONENT_ASSETS } from "./builtinComponents.generated";\n'
    + 'import { BUILTIN_STYLE_ASSETS } from "./builtinStyles.generated";\n' + catalogImport + imports + "\n" + grouped
    + `const data = JSON.parse(${literal({ meta })}) as Pick<BuiltinManifest, "meta">;\n`
    + 'const hooks = new Map(details.flatMap((detail) => detail.hooks).map((asset) => [asset.id, asset]));\n'
    + 'const tokens = new Map(details.flatMap((detail) => detail.tokens).map((asset) => [asset.id ?? "token:" + asset.name, asset]));\n'
    + 'export const BUILTIN_MANIFEST: BuiltinManifest = { ...data, assets: BUILTIN_COMPONENT_ASSETS,\n'
    + '  components: BUILTIN_COMPONENT_ASSETS.filter((asset) => asset.visibility === "public"),\n'
    + '  styleAssets: BUILTIN_STYLE_ASSETS, hooks: BUILTIN_CATALOG.hooks.map((asset) => hooks.get(asset.id)!),\n'
    + '  tokens: BUILTIN_CATALOG.tokens.map((asset) => tokens.get(asset.id ?? "token:" + asset.name)!) };\n';

  const compactStyles = packStyles(styleAssets.map((asset) => {
    const { declarations, usage, keyframes, unresolvedAnimations, ...summary } = asset;
    return { ...summary, usage: "" };
  }));
  // 公共样式样本保留真实 DOM 和变体；源码规则不携带声明正文。
  const catalogData = { meta, assets: packTable(assets.map(componentSummary)),
    hooks: packTable(hooks.map(({ signature, usageNotes, declarationHash, dataContract, portableView, ...summary }) => summary)),
    tokens: packTable(tokens.map(({ themeValues, ...summary }) => summary)), styles: compactStyles };
  const catalog = generated + 'import { decodeBuiltinCatalog } from "./manifestCodec";\n'
    + `export const BUILTIN_CATALOG = decodeBuiltinCatalog(JSON.parse(${literal(catalogData)}));\n`;
  const loader = generated + 'import type { BuiltinDetailCollections } from "./manifestCodec";\n'
    + 'export const BUILTIN_DETAIL_LOADERS: Record<string, () => Promise<{ BUILTIN_DETAILS: BuiltinDetailCollections }>> = {\n'
    + shards.map(({ key, filename }) => `  "${key}": () => import("./${filename.replace(/\.ts$/, "")}"),`).join("\n") + "\n};\n";
  return { manifest: manifestText, components, styles, catalog, loader, shards };
}

export const normalizeGeneratedDate = (text) => text.replace(
  /(\\?"generatedAt\\?":\s*\\?")[^"\\]*(\\?")/, "$1__DATE__$2",
);
