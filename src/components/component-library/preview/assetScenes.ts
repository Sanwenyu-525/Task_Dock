import { BUILTIN_CATALOG } from "../../../lib/componentLibrary/builtinCatalog.generated";
import type { CatalogAsset } from "../catalogModel";
import { previewEntryForAsset } from "./registry";

const components = new Map(BUILTIN_CATALOG.assets.map(asset => [asset.id, asset]));

export function registeredHost(asset: CatalogAsset) {
  const id = asset.builtin?.hostComponentId;
  if (!id || asset.sourceId !== "builtin") return null;
  const component = asset.previewHost ?? components.get(id);
  const entry = component && previewEntryForAsset(id, component.modulePath);
  return component && entry ? { component, entry } : null;
}

export function previewCoverage(assets: CatalogAsset[]) {
  const counts = { direct: 0, host: 0, partial: 0, missing: 0 };
  for (const asset of assets) {
    if (asset.assetType !== "react-component" || asset.sourceId !== "builtin") continue;
    if (previewEntryForAsset(asset.id, asset.modulePath)) counts.direct++;
    else if (!registeredHost(asset)) counts.missing++;
    else if (asset.builtin?.hostPreviewKind === "partial") counts.partial++;
    else counts.host++;
  }
  return counts;
}

