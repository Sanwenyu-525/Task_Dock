import type { MessageKey } from "../../i18n";
import type { CatalogAsset } from "./catalogModel";
import { featuresOf, purposeOf, purposeSearchText, type Purpose } from "./catalogPurpose";

export type PurposeFilter = "all" | Purpose;
export type FacetKey = "type" | "reach" | "layer" | "visibility" | "preview" | "tokenCategory" | "parse";
export type FacetValues = Partial<Record<FacetKey, string[]>>;
export const FACETS: ReadonlyArray<{ id: FacetKey; label: MessageKey; value(asset: CatalogAsset): string }> = [
  { id: "type", label: "cl.filter.type", value: asset => asset.style ? "style" : asset.assetType },
  { id: "reach", label: "cl.filter.reach", value: asset => asset.reach ?? "unknown" },
  { id: "layer", label: "cl.filter.layer", value: asset => asset.layer },
  { id: "visibility", label: "cl.filter.visibility", value: asset => asset.visibility },
  { id: "preview", label: "cl.filter.preview", value: asset => asset.previewCapability },
  { id: "tokenCategory", label: "cl.filter.tokenCategory", value: asset => asset.token?.category ?? "" },
  { id: "parse", label: "cl.filter.parse", value: asset => asset.parseStatus },
];

// These apply to every purpose. Keep them when switching between component and design groups.
export function commonFacets({ reach, layer, visibility, parse }: FacetValues): FacetValues {
  return { reach, layer, visibility, parse };
}

interface CatalogRow {
  asset: CatalogAsset;
  purpose: Purpose;
  searchTerms?: string;
  features?: readonly string[];
}

export function prepareCatalog(assets: CatalogAsset[]): CatalogRow[] {
  return assets.map(asset => ({ asset, purpose: purposeOf(asset) }));
}

function increment<K>(counts: Map<K, number>, key: K) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

export function filterCatalog(
  rows: ReturnType<typeof prepareCatalog>, needle: string, facets: FacetValues,
  moduleFilter: string, purpose: PurposeFilter, features: readonly string[],
) {
  const words = needle.split(/\s+/);
  const counts = Object.fromEntries(FACETS.map(({ id }) => [id, new Map<string, number>()])) as Record<FacetKey, Map<string, number>>;
  const moduleCounts = new Map<string, number>();
  const purposeCounts = new Map<PurposeFilter, number>();
  const featureCounts = new Map<string, number>();
  const availablePurposes = new Set<Purpose>();
  const availableFeatures = new Set<string>();
  const activeFacets = FACETS.filter(({ id }) => facets[id]?.length);
  const retained = commonFacets(facets);
  const filtered: CatalogAsset[] = [];
  const ranks = new Map<string, number>();
  let moduleTotal = 0;
  let matches = 0;
  for (const row of rows) {
    const { asset } = row;
    availablePurposes.add(row.purpose);
    const inGroup = purpose === "all" || row.purpose === purpose;
    const flags = purpose !== "all" && inGroup ? (row.features ??= featuresOf(asset, row.purpose)) : [];
    for (const flag of flags) availableFeatures.add(flag);
    if (needle && !words.every(word => asset.searchText.includes(word))) {
      const terms = row.searchTerms ??= purposeSearchText(asset, row.purpose);
      if (!words.every(word => asset.searchText.includes(word) || terms.includes(word))) continue;
    }
    matches++;
    const moduleMatches = moduleFilter === "all" || asset.moduleGroup === moduleFilter;
    const mismatches = activeFacets.filter(({ id, value }) => !facets[id]!.includes(value(asset)));
    if (moduleMatches && mismatches.every(({ id }) => !retained[id]?.length)) {
      increment(purposeCounts, "all");
      increment(purposeCounts, row.purpose);
    }
    if (!inGroup || !features.every(flag => flags.includes(flag))) continue;
    if (!mismatches.length) {
      moduleTotal++;
      increment(moduleCounts, asset.moduleGroup);
    }
    if (!moduleMatches) continue;
    for (const { id, value } of FACETS) {
      if (mismatches.length && (mismatches.length !== 1 || mismatches[0].id !== id)) continue;
      const key = value(asset);
      if (key) increment(counts[id], key);
    }
    if (mismatches.length) continue;
    for (const flag of flags) increment(featureCounts, flag);
    filtered.push(asset);
    if (needle) {
      const name = asset.name.toLocaleLowerCase();
      const terms = row.searchTerms ??= purposeSearchText(asset, row.purpose);
      const rank = name === needle ? 0 : asset.aliases.some(alias => alias.toLocaleLowerCase() === needle) ? 1
        : name.startsWith(needle) ? 2 : (` ${terms} `).includes(` ${needle} `) ? 3 : 4;
      ranks.set(asset.key, rank);
    }
  }
  if (needle) {
    filtered.sort((a, b) => ranks.get(a.key)! - ranks.get(b.key)! || a.assetType.localeCompare(b.assetType) || a.name.localeCompare(b.name));
  }
  return { counts, moduleCounts, moduleTotal, matches, filtered, purposeCounts, featureCounts, availablePurposes, availableFeatures };
}
