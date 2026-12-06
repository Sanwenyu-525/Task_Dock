import { Fragment, useState } from "react";
import { getLocale, t } from "../../i18n";
import { Checkbox, CollapsibleSection, Select } from "../ui";
import { FACETS, type FacetKey, type FacetValues, type filterCatalog, type PurposeFilter } from "./catalogFilters";
import { statusKey } from "./catalogLabels";
import { PURPOSES, purposeFeatures } from "./catalogPurpose";

export function facetLabel(id: FacetKey, value: string) {
  return t(statusKey(id === "tokenCategory" ? "cl.tokens.category" : `cl.asset.${id}`, value));
}

interface Props {
  scope: string;
  catalog: ReturnType<typeof filterCatalog>;
  purpose: PurposeFilter;
  features: readonly string[];
  facets: FacetValues;
  modules: string[];
  moduleFilter: string;
  searching: boolean;
  filtersOpen: boolean;
  onPurpose: (value: PurposeFilter) => void;
  onFeature: (value: string) => void;
  onFacet: (id: FacetKey, value: string) => void;
  onModule: (value: string) => void;
}

export default function CatalogSidebar({ scope, catalog, purpose, features, facets, modules, moduleFilter,
  searching, filtersOpen, onPurpose, onFeature, onFacet, onModule }: Props) {
  const [browseOpen, setBrowseOpen] = useState(true);
  const [featuresOpen, setFeaturesOpen] = useState(true);
  const number = (value: number) => value.toLocaleString(getLocale());
  const row = (label: string, count: number) => <><span>{label}</span><span className="cl-facet-count" aria-hidden="true">{number(count)}</span></>;
  const field = (id: FacetKey) => {
    const values = [...new Set([...catalog.counts[id].keys(), ...(facets[id] ?? [])])].sort();
    if (!values.length) return null;
    return <fieldset className="cl-filter cl-facet" key={id}>
      <legend>{t(FACETS.find(facet => facet.id === id)!.label)}</legend>
      {values.map(value => <Checkbox key={value} checked={facets[id]?.includes(value) ?? false}
        onChange={() => onFacet(id, value)} label={row(facetLabel(id, value), catalog.counts[id].get(value) ?? 0)} />)}
    </fieldset>;
  };
  const flags = purpose === "all" ? [] : purposeFeatures[purpose].filter(flag => catalog.availableFeatures.has(flag) || features.includes(flag));
  const showTokens = purpose === "tokens" || (purpose === "all" && (scope === "design" || facets.type?.includes("design-token")));
  const showPreview = !["styles", "tokens", "hooks"].includes(purpose);
  const groups: PurposeFilter[] = ["all", ...PURPOSES.filter(group => catalog.availablePurposes.has(group) || group === purpose)];
  const featurePanel = (flags.length > 0 || showTokens) && <CollapsibleSection
    title={t("cl.purpose.conditions")} expanded={featuresOpen} onExpandedChange={setFeaturesOpen}>
      {flags.length > 0 && <fieldset className="cl-filter cl-facet"><legend className="sr-only">{t("cl.purpose.conditions")}</legend>
        {flags.map(flag => <Checkbox key={flag} checked={features.includes(flag)} onChange={() => onFeature(flag)}
          disabled={!features.includes(flag) && !catalog.featureCounts.get(flag)}
          label={row(t(statusKey("cl.feature", flag)), catalog.featureCounts.get(flag) ?? 0)} />)}
      </fieldset>}
      {showTokens && field("tokenCategory")}
    </CollapsibleSection>;
  return <div className={`cl-filterbar cl-purpose-sidebar ${filtersOpen ? "is-open" : ""}`}>
    <CollapsibleSection title={t("cl.purpose.browse")} expanded={browseOpen} onExpandedChange={setBrowseOpen}>
      <div className="cl-purpose-list" role="group" aria-label={t("cl.purpose.browse")}>
        {groups.map(group => <Fragment key={group}>
          <button type="button" className={`cl-purpose-row expandable-side-nav-item${purpose === group ? " is-active" : ""}`} aria-pressed={purpose === group}
            onClick={() => onPurpose(group)}>{row(t(statusKey("cl.purpose", group)),
              purpose === group ? catalog.filtered.length : catalog.purposeCounts.get(group) ?? 0)}</button>
          {group === purpose && featurePanel && <div className="cl-purpose-inline">{featurePanel}</div>}
        </Fragment>)}
      </div>
    </CollapsibleSection>
    {!browseOpen && featurePanel}
    <CollapsibleSection title={t("cl.purpose.common")} defaultExpanded>
      {purpose === "all" && field("type")}
      {field("reach")}
      {showPreview && field("preview")}
    </CollapsibleSection>
    <CollapsibleSection key={scope} title={t("cl.purpose.technical")} defaultExpanded={scope === "engineering"}>
      <Select size="sm" ariaLabel={t("cl.filter.module")} value={moduleFilter} onChange={onModule}
        options={[{ value: "all", label: t("cl.filter.module") + " · " + t("cl.filter.all") },
          ...modules.filter(id => !searching || catalog.moduleCounts.has(id) || moduleFilter === id)
            .map(id => ({ value: id, label: id + " (" + (catalog.moduleCounts.get(id) ?? 0) + ")" }))]} />
      {field("layer")}{field("visibility")}{field("parse")}
    </CollapsibleSection>
  </div>;
}
