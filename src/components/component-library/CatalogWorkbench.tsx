//! 组件库 V3 资产工作台：浏览、筛选、树形、专注模式与虚拟化目录。
//!
//! 预览只走已注册静态白名单；未注册资产显示元数据与原因，不执行用户代码。

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Boxes, LayoutGrid, Layers, List, Network, PanelRight, SlidersHorizontal } from "lucide-react";

import { getLocale, t, type MessageKey } from "../../i18n";
import { type CatalogAsset } from "./catalogModel";
import AssetInspector from "./AssetInspector";
import { InspectorViews, useInspectorPrompt } from "./AssetActions";
import { AssetCard, VirtualAssetGrid } from "./CatalogCards";
import { TreeView, GroupView, ListView, type GroupBy, type SortState } from "./CatalogViews";
import { statusKey } from "./catalogLabels";
import CatalogSidebar, { facetLabel } from "./CatalogSidebar";
import { commonFacets, FACETS, filterCatalog, prepareCatalog, type FacetKey, type FacetValues, type PurposeFilter } from "./catalogFilters";
import { catalogNaturalOrder } from "./catalogSort";
import { importExample } from "./assetPrompt";
import { copyText } from "../../lib/clipboard";
import { useInspectorDrawer } from "./useInspectorDrawer";
import { useCatalogLocate } from "./useCatalogLocate";
import { EmptyState, SearchField, Select } from "../ui";
import type { DropdownMenuItem } from "../ui/DropdownMenu";

export type CatalogView = "grid" | "list" | "tree" | "group";

export interface CatalogWorkbenchProps {
  assets: CatalogAsset[];
  scope?: "components" | "engineering" | "design" | "reusable";
  allAssets?: CatalogAsset[];
  loadDetail?: (asset: CatalogAsset) => Promise<CatalogAsset>;
  partial?: boolean;
  defaultView?: CatalogView;
  /** 全局搜索定位：目标资产 key 与请求序号（同一 key 重复定位也生效）。 */
  locateKey?: string | null;
  locateNonce?: number;
  onLocateConsumed?: () => void;
  onNotice: (tone: "success" | "warning" | "error", text: string) => void;
  copyNotice?: ReactNode;
}

const ENGINEERING_PAGE_SIZE = 50;

const VIEWS: Array<{ id: CatalogView; label: MessageKey; icon: typeof LayoutGrid }> = [
  { id: "grid", label: "cl.view.grid", icon: LayoutGrid },
  { id: "list", label: "cl.view.list", icon: List },
  { id: "tree", label: "cl.view.tree", icon: Network },
  { id: "group", label: "cl.view.group", icon: Boxes },
];

export default function CatalogWorkbench({
  assets: browseAssets,
  allAssets = browseAssets,
  loadDetail,
  partial = false,
  scope = "reusable",
  defaultView = "grid",
  locateKey = null,
  locateNonce = 0,
  onLocateConsumed,
  onNotice,
  copyNotice,
}: CatalogWorkbenchProps) {
  const [view, setView] = useState<CatalogView>(defaultView);
  const [query, setQuery] = useState("");
  const [pageIndex, setPageIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const [scrollResetKey, setScrollResetKey] = useState(0);
  const [moduleFilter, setModuleFilter] = useState("all");
  const [facets, setFacets] = useState<FacetValues>({});
  const [purpose, setPurpose] = useState<PurposeFilter>("all");
  const [features, setFeatures] = useState<string[]>([]);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const inspectPanelId = useId();
  const [dockWidth, setDockWidth] = useState(440);
  const dockDragRef = useRef<{ x: number; width: number } | null>(null);
  const [filterPreference, setFilterPreference] = useState<boolean | null>(null);
  const filterPanelId = useId();
  const [sort, setSort] = useState<SortState>({ key: "name", ascending: true });
  const [sortExplicit, setSortExplicit] = useState(false);
  const [groupBy, setGroupBy] = useState<GroupBy>("module");
  const groupScrolls = useRef<Record<GroupBy, number>>({ module: 0, type: 0, layer: 0 });
  const scrollTopsRef = useRef<Record<CatalogView, number>>({ grid: 0, list: 0, tree: 0, group: 0 });
  const previousScope = useRef(scope);

  useEffect(() => {
    setView(defaultView);
    if (previousScope.current === scope) return;
    previousScope.current = scope;
    setPurpose("all");
    setFeatures([]);
    setFacets({});
    setModuleFilter("all");
    setPageIndex(0);
    scrollTopsRef.current = { grid: 0, list: 0, tree: 0, group: 0 };
    groupScrolls.current = { module: 0, type: 0, layer: 0 };
    setScrollResetKey(key => key + 1);
  }, [defaultView, scope]);

  const needle = query.trim().toLocaleLowerCase();
  const assets = needle ? allAssets : browseAssets;
  const resetCatalogScroll = (resetPage = true) => {
    if (resetPage) setPageIndex(0);
    scrollTopsRef.current = { grid: 0, list: 0, tree: 0, group: 0 };
    groupScrolls.current = { module: 0, type: 0, layer: 0 };
    drawer.workbenchRef.current?.querySelectorAll<HTMLElement>(".cl-catalog, .cl-catalog .cl-grid")
      .forEach((viewport) => { viewport.scrollTop = 0; });
    setScrollResetKey((key) => key + 1);
  };
  const changeQuery = (next: string) => {
    resetCatalogScroll();
    setQuery(next);
  };
  const changeModule = (next: string) => {
    resetCatalogScroll();
    setModuleFilter(next);
  };
  const modules = useMemo(() => [...new Set(assets.map((asset) => asset.moduleGroup))].sort(), [assets]);
  const rows = useMemo(() => prepareCatalog(assets), [assets]);
  const catalog = useMemo(() => filterCatalog(rows, needle, facets, moduleFilter, purpose, features),
    [rows, needle, facets, moduleFilter, purpose, features]);
  const filtered = catalog.filtered;
  const paged = scope === "engineering";
  const ranked = Boolean(needle && !sortExplicit);
  // Order the complete result once. Changing page or view must not re-sort or
  // count the full catalog, and must not change page membership.
  const orderedEngineering = useMemo(() => {
    if (!paged || ranked) return filtered;
    const value = (asset: CatalogAsset) => sort.key === "layer" ? t(statusKey("cl.asset.layer", asset.layer)) : asset[sort.key];
    return [...filtered].sort((a, b) => {
      const compared = catalogNaturalOrder(value(a), value(b));
      return (sort.ascending ? compared : -compared) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
    });
  }, [filtered, paged, ranked, sort]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / ENGINEERING_PAGE_SIZE));
  const visiblePage = Math.min(pageIndex, pageCount - 1);
  useEffect(() => {
    if (pageIndex !== visiblePage) setPageIndex(visiblePage);
  }, [pageIndex, visiblePage]);
  const visibleAssets = useMemo(() => paged ? orderedEngineering.slice(
    visiblePage * ENGINEERING_PAGE_SIZE, (visiblePage + 1) * ENGINEERING_PAGE_SIZE,
  ) : filtered, [orderedEngineering, visiblePage, paged, filtered]);
  const changePage = (index: number) => {
    resetCatalogScroll(false);
    setPageIndex(index);
  };
  const gridAssets = useMemo(() => paged ? visibleAssets : sortExplicit ? [...filtered].sort((a, b) => {
    const result = catalogNaturalOrder(a[sort.key], b[sort.key]);
    return (sort.ascending ? result : -result) || a.name.localeCompare(b.name);
  }) : filtered, [filtered, paged, sort, sortExplicit, visibleAssets]);
  const toggleFacet = (id: FacetKey, value: string) => {
    resetCatalogScroll();
    setFacets((current) => {
      const values = current[id] ?? [];
      const next = values.includes(value) ? values.filter((key) => key !== value) : [...values, value];
      const updated = { ...current, [id]: next };
      if (id === "type" && scope !== "design" && !next.includes("design-token")) delete updated.tokenCategory;
      return updated;
    });
  };
  const changePurpose = (next: PurposeFilter) => {
    if (next === purpose) return;
    resetCatalogScroll();
    setPurpose(next);
    setFeatures([]);
    setFacets(commonFacets);
  };
  const toggleFeature = (flag: string) => {
    resetCatalogScroll();
    setFeatures(current => current.includes(flag) ? current.filter(item => item !== flag) : [...current, flag]);
  };

  useEffect(() => {
    if (selectedKey && !filtered.some((asset) => asset.key === selectedKey)) {
      setInspectorOpen(false);
      setSelectedKey(null);
      setFocused(false);
    }
  }, [filtered, selectedKey]);

  const selected = filtered.find((asset) => asset.key === selectedKey) ?? null;
  const showingInspector = Boolean(selected && (inspectorOpen || focused));
  const prompt = useInspectorPrompt(showingInspector ? selectedKey : null);
  const closeInspector = () => {
    setFocused(false);
    setInspectorOpen(false);
  };
  const drawer = useInspectorDrawer(showingInspector, closeInspector, focused, prompt.active ? prompt.back : null);
  const filtersOpen = filterPreference ?? !drawer.compactCatalog;
  const hasFilters = purpose !== "all" || moduleFilter !== "all" || Object.values(facets).some(values => values?.length);
  const clearFilters = () => {
    resetCatalogScroll();
    setModuleFilter("all");
    setFacets({});
    setPurpose("all");
    setFeatures([]);
  };

  // 全局搜索定位：清掉会隐藏目标的筛选，把关键词收窄为目标名称（大目录走虚拟网格，
  // 只有目标确实进入渲染范围才能滚动到卡片），选中并打开右侧详情。
  useCatalogLocate({
    locateKey,
    locateNonce,
    allAssets,
    onLocate: (asset) => {
      resetCatalogScroll();
      setQuery(asset.name);
      setModuleFilter("all");
      setFacets({});
      setPurpose("all");
      setFeatures([]);
      setSelectedKey(asset.key);
      setInspectorOpen(true);
      setFocused(false);
    },
    scrollRoot: drawer.workbenchRef,
    onConsumed: onLocateConsumed,
  });

  const startDockResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dockDragRef.current = { x: event.clientX, width: event.currentTarget.parentElement?.offsetWidth ?? dockWidth };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDockResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = dockDragRef.current;
    if (start === null) return;
    setDockWidth(Math.max(340, Math.min(560, start.width + start.x - event.clientX)));
  };

  const openAsset = (asset: CatalogAsset) => {
    drawer.rememberTrigger();
    setSelectedKey(asset.key);
    setInspectorOpen(true);
  };

  const copy = async (value: string, successMessage: string) => {
    const ok = await copyText(value);
    onNotice(ok ? "success" : "error", ok ? successMessage : t("cl.detail.copyFailed"));
  };

  const quickActions = (asset: CatalogAsset): readonly DropdownMenuItem[] => [
    { key: "select", label: t("cl.view.inspectorToggle"), onSelect: () => openAsset(asset) },
    { key: "focus", label: t("cl.view.focusOpen"), onSelect: () => { openAsset(asset); setFocused(true); } },
    ...(importExample(asset) ? [
      { key: "import", label: t("cl.detail.copyImport"), onSelect: () => void copy(importExample(asset)!, t("cl.copied")) },
    ] : []),
    { key: "path", label: t("cl.detail.copyPath"), onSelect: () => void copy(asset.modulePath, t("cl.copied")) },
  ];

  return (
    <div ref={drawer.workbenchRef} className={`cl-workbench ${focused ? "is-focus" : ""}`}>
      <div className="cl-workbench-toolbar" inert={drawer.modal || undefined}>
        <div className="cl-workbench-search">
          <SearchField
            inputRef={searchRef}
            value={query}
            onChange={changeQuery}
            placeholder={t("cl.search.placeholder")}
            ariaLabel={t("cl.search.aria")}
          />
          <span className="cl-result-count" role="status">{t("cl.filter.count", { count: filtered.length.toLocaleString(getLocale()) })}</span>
        </div>
        <div className="cl-view-switch" role="group" aria-label={t("cl.view.label")}>
          {VIEWS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`cl-view-btn ${view === item.id ? "is-active" : ""}`}
                aria-pressed={view === item.id}
                aria-label={t(item.label)}
                data-tip={t(item.label)}
                onClick={() => setView(item.id)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{t(item.label)}</span>
              </button>
            );
          })}
        </div>
        {(view === "grid" || view === "list") && (
          <Select
            size="sm"
            ariaLabel={t("cl.sort.label")}
            value={sortExplicit ? `${sort.key}:${sort.ascending ? "asc" : "desc"}` : "default"}
            options={[
              { value: "default", label: t("cl.sort.default") },
              { value: "name:asc", label: t("cl.sort.nameAsc") },
              { value: "name:desc", label: t("cl.sort.nameDesc") },
              { value: "moduleGroup:asc", label: t("cl.filter.module") },
              { value: "layer:asc", label: t("cl.filter.layer") },
            ]}
            onChange={(value) => {
              resetCatalogScroll();
              if (value === "default") {
                setSortExplicit(false);
                setSort({ key: "name", ascending: true });
              } else {
                const [key, direction] = value.split(":");
                if (key === "name" || key === "moduleGroup" || key === "layer") {
                  setSortExplicit(true);
                  setSort({ key, ascending: direction === "asc" });
                }
              }
            }}
          />
        )}
        {focused ? null : (
          <button
            type="button"
            className="btn sm cl-ghost cl-filter-toggle"
            onClick={() => setFilterPreference(!filtersOpen)}
            aria-controls={filterPanelId}
            aria-expanded={filtersOpen}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            {filtersOpen ? t("cl.filter.hide") : t("cl.filter.toggle")}
          </button>
        )}
        {!focused && selected && (
          <button type="button" className="btn sm cl-ghost cl-inspector-toggle"
            aria-controls={inspectPanelId} aria-pressed={inspectorOpen}
            data-tip={t("cl.view.inspectorToggle")} onClick={() => setInspectorOpen((value) => !value)}>
            <PanelRight size={14} aria-hidden="true" />
            {t("cl.view.inspectorToggle")}
          </button>
        )}
      </div>

      <div style={{ "--cl-dock-width": `${dockWidth}px` } as CSSProperties} className={`cl-body cl-v32-layout ${filtersOpen ? "has-filters" : ""} ${inspectorOpen ? "has-inspector" : ""} ${selected ? "has-selection" : ""}`}>
        <aside className="cl-v32-filters" id={filterPanelId} aria-label={t("cl.filter.toggle")} inert={drawer.modal || undefined} hidden={focused || !filtersOpen}>
          {hasFilters && <div className="cl-filter-section-head">
            <strong>{t("cl.filter.toggle")}</strong>
            <button type="button" className="btn sm cl-ghost" onClick={clearFilters}>{t("cl.filter.clear")}</button>
          </div>}
          <CatalogSidebar scope={scope} catalog={catalog} purpose={purpose} features={features} facets={facets}
            modules={modules} moduleFilter={moduleFilter} searching={Boolean(needle)} filtersOpen={filtersOpen}
            onPurpose={changePurpose} onFeature={toggleFeature} onFacet={toggleFacet} onModule={changeModule} />
        </aside>

          <section
            className={"cl-catalog" + (view !== "grid" && filtered.length ? " has-virtual-browser" : "")}
            aria-label={t("cl.tab.components")}
            inert={drawer.modal || undefined}
            hidden={focused}
          >
        {paged && pageCount > 1 && (
          <div className="cl-result-types" role="group" aria-label={t("cl.page.label")}>
            <button type="button" className="btn sm cl-ghost" disabled={visiblePage === 0}
              onClick={() => changePage(visiblePage - 1)}>{t("cl.page.previous")}</button>
            <span role="status">{t("cl.page.status", { page: visiblePage + 1, pages: pageCount })}</span>
            <button type="button" className="btn sm cl-ghost" disabled={visiblePage + 1 >= pageCount}
              onClick={() => changePage(visiblePage + 1)}>{t("cl.page.next")}</button>
          </div>
        )}
        {needle && purpose === "all" && catalog.matches > 0 && (
          <div className="cl-result-types" role="group" aria-label={t("cl.search.types")}>
            {[...catalog.counts.type].filter(([, count]) => count > 0).map(([type, count]) => (
              <button type="button" key={type} className="cl-chip-btn" aria-pressed={facets.type?.includes(type) ?? false}
                onClick={() => toggleFacet("type", type)}>{t(statusKey("cl.asset.type", type))} <span>{count}</span></button>
            ))}
          </div>
        )}
        {hasFilters && (
          <div className="cl-filter-chips" aria-label={t("cl.filter.chips")}>
            {purpose !== "all" && <button type="button" className="cl-chip"
              aria-label={t("cl.filter.removeChip", { label: t(statusKey("cl.purpose", purpose)) })}
              onClick={() => changePurpose("all")}>{t(statusKey("cl.purpose", purpose))} ×</button>}
            {features.map(flag => <button key={flag} type="button" className="cl-chip"
              aria-label={t("cl.filter.removeChip", { label: t(statusKey("cl.feature", flag)) })}
              onClick={() => toggleFeature(flag)}>{t(statusKey("cl.feature", flag))} ×</button>)}
            {moduleFilter !== "all" && (
              <button type="button" className="cl-chip" aria-label={t("cl.filter.removeChip", { label: moduleFilter })} onClick={() => changeModule("all")}>{moduleFilter} ×</button>
            )}
            {FACETS.flatMap(({ id }) => (facets[id] ?? []).map((value) => {
              const label = facetLabel(id, value);
              return <button key={`${id}:${value}`} type="button" className="cl-chip" aria-label={t("cl.filter.removeChip", { label })} onClick={() => toggleFacet(id, value)}>{label} ×</button>;
            }))}
            {needle && filtered.length > 0 && <button type="button" className="btn sm cl-ghost" onClick={clearFilters}>{t("cl.purpose.searchAll")}</button>}
          </div>
        )}
            {filtered.length === 0 ? (
              <EmptyState
                title={t(catalog.matches && hasFilters ? "cl.search.filters" : needle ? "cl.search.none" : "cl.tree.empty")}
                hint={partial ? t("cl.search.partial") : needle && !catalog.matches ? t("cl.search.noResultsHint") : hasFilters ? t("cl.state.noResultsHint") : t("cl.state.emptyHint")}
                icon={<Layers size={22} aria-hidden="true" />}
                size="sm"
                action={hasFilters || needle ? <button type="button" className="btn sm" onClick={() => {
                  if (needle && !catalog.matches) {
                    changeQuery("");
                    searchRef.current?.focus();
                  } else clearFilters();
                }}>{t(needle && !catalog.matches ? "cl.search.clear" : needle ? "cl.search.keepQuery" : "cl.filter.clear")}</button> : undefined}
              />
            ) : view === "grid" ? (
              gridAssets.length > 120 ? (
                <VirtualAssetGrid
                  assets={gridAssets}
                  quickActions={quickActions}
                  selectedKey={selectedKey}
                  onOpen={openAsset}
                  scrollResetKey={scrollResetKey}
                  initialScrollTop={scrollTopsRef.current.grid}
                  onScrollTopChange={(top) => { scrollTopsRef.current.grid = top; }}
                />
              ) : (
                <div className="cl-grid">
                  {gridAssets.map((asset) => (
                    <AssetCard key={asset.key} asset={asset} selected={asset.key === selectedKey} onOpen={() => openAsset(asset)} quickActions={quickActions(asset)} />
                  ))}
                </div>
              )
            ) : view === "list" ? (
              <ListView
                assets={visibleAssets}
                selectedKey={selectedKey}
                onOpen={openAsset}
                scrollResetKey={scrollResetKey}
                initialScrollTop={scrollTopsRef.current.list}
                onScrollTopChange={(top) => { scrollTopsRef.current.list = top; }}
                ranked={ranked}
                sort={sort}
                onSort={(key) => { resetCatalogScroll(); setSortExplicit(true); setSort((current) => ({ key, ascending: current.key === key ? !current.ascending : true })); }}
              />
            ) : view === "tree" ? (
              <TreeView
                assets={visibleAssets}
                selectedKey={selectedKey}
                onOpen={openAsset}
                scrollResetKey={scrollResetKey}
                initialScrollTop={scrollTopsRef.current.tree}
                onScrollTopChange={(top) => { scrollTopsRef.current.tree = top; }}
              />
            ) : (
              <GroupView
                assets={visibleAssets}
                selectedKey={selectedKey}
                onOpen={openAsset}
                scrollResetKey={scrollResetKey}
                groupBy={groupBy}
                onGroupBy={setGroupBy}
                initialScrollTop={groupScrolls.current[groupBy]}
                onScrollTopChange={(top) => { groupScrolls.current[groupBy] = top; }}
              />
            )}
          </section>

        {drawer.modal && (
          <button type="button" className="cl-inspector-scrim" aria-hidden="true" tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()} onClick={closeInspector} />
        )}
        <aside ref={drawer.inspectorRef} tabIndex={-1} role={drawer.modal ? "dialog" : undefined} aria-modal={drawer.modal || undefined} id={inspectPanelId} className="cl-v32-inspector" aria-label={prompt.active?.heading ?? t("cl.view.inspectorToggle")} hidden={!inspectorOpen && !focused}>
          {!focused && !prompt.active && (
            <div className="cl-dock-resize" role="separator" tabIndex={0} aria-orientation="vertical"
              aria-label={t("cl.focus.resizeInspector")} aria-valuemin={340} aria-valuemax={560} aria-valuenow={dockWidth}
              onPointerDown={startDockResize} onPointerMove={moveDockResize}
              onLostPointerCapture={() => { dockDragRef.current = null; }}
              onKeyDown={(event) => {
                const { key } = event;
                if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "Home" && key !== "End") return;
                event.preventDefault();
                if (key === "Home" || key === "End") {
                  setDockWidth(key === "Home" ? 340 : 560);
                } else {
                  setDockWidth((width) => Math.max(340, Math.min(560, width + (key === "ArrowLeft" ? 12 : -12))));
                }
              }} />
          )}
          <InspectorViews prompt={prompt} onClose={closeInspector}>
            {selected && showingInspector ? (
              <AssetInspector
                key={selected.key}
                loadDetail={loadDetail}
                panelRef={drawer.inspectorRef}
                asset={selected}
                assets={filtered}
                selectedKey={selected.key}
                docked={!focused}
                onSelect={(asset) => setSelectedKey(asset.key)}
                onFocus={() => setFocused(true)}
                onBack={() => {
                  if (focused) setFocused(false);
                  else setInspectorOpen(false);
                }}
                onCopy={(value, message) => void copy(value, message)}
              />
            ) : (
              <EmptyState title={t("cl.view.inspectorEmpty")} icon={<PanelRight size={22} aria-hidden="true" />} size="sm" />
            )}
            {drawer.modal && copyNotice}
          </InspectorViews>
        </aside>
      </div>
      {!drawer.modal && copyNotice}
    </div>
  );
}
