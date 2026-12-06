import { BUILTIN_CATALOG } from "../../lib/componentLibrary/builtinCatalog.generated";
import { loadBuiltinDetail } from "../../lib/componentLibrary/builtinDetails";
import {
  builtinToCatalog, hookToCatalog, styleToCatalog, tokenToCatalog, type CatalogAsset,
} from "./catalogModel";
import { registeredHost } from "./preview/assetScenes";

function buildCatalog() {
  const components = BUILTIN_CATALOG.assets.map(builtinToCatalog);
  const styles = BUILTIN_CATALOG.styleAssets.map(styleToCatalog);
  const featured = [...components, ...styles].filter(asset => asset.catalogScope === "reusable")
    .sort((a, b) => Number(b.reach === "global") - Number(a.reach === "global") || b.usageCount - a.usageCount);
  return [
    ...featured,
    ...components.filter(asset => asset.catalogScope !== "reusable"),
    ...BUILTIN_CATALOG.hooks.map(hookToCatalog),
    ...styles.filter(asset => asset.catalogScope !== "reusable"),
    ...BUILTIN_CATALOG.tokens.map(token => tokenToCatalog(token, token.id ?? "token:" + token.name, "builtin")),
  ];
}

export const builtinCatalogAssets = buildCatalog();

/** Fetch the selected declaration, including its registered host when the preview needs one. */
export async function loadCatalogDetail(asset: CatalogAsset): Promise<CatalogAsset> {
  if (asset.sourceId !== "builtin") return asset;
  switch (asset.assetType) {
    case "react-component": {
      const hostId = registeredHost(asset)?.component.id;
      const [detail, host] = await Promise.all([
        loadBuiltinDetail("react-component", asset.id),
        hostId && hostId !== asset.id ? loadBuiltinDetail("react-component", hostId) : null,
      ]);
      if (detail && (!hostId || hostId === asset.id || host)) {
        return { ...builtinToCatalog(detail), previewHost: host ?? (hostId === asset.id ? detail : undefined) };
      }
      break;
    }
    case "style": {
      const detail = await loadBuiltinDetail("style", asset.id);
      if (detail) return styleToCatalog(detail);
      break;
    }
    case "hook": {
      const detail = await loadBuiltinDetail("hook", asset.id);
      if (detail) return hookToCatalog(detail);
      break;
    }
    case "design-token": {
      const detail = await loadBuiltinDetail("design-token", asset.id);
      if (detail) return tokenToCatalog(detail, asset.key, asset.sourceId);
      break;
    }
  }
  throw new Error(`Missing built-in asset detail: ${asset.id}`);
}
