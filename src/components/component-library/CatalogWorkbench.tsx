//! 组件库 V3 资产工作台：浏览、筛选、树形、专注模式与虚拟化目录。
//!
//! 预览只走已注册静态白名单；未注册资产显示元数据与原因，不执行用户代码。

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, Copy, Layers, List, Network, PanelLeft, Rows3, SlidersHorizontal } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import type { CatalogAsset } from "./catalogModel";
import { buildUsageExample } from "./catalogModel";
import { previewEntryForAsset } from "./preview/registry";
import ComponentPreview from "./ComponentPreview";
import PreviewWorkbench from "./preview/PreviewWorkbench";
import StorybookPreviewPanel from "./StorybookPreviewPanel";
import StyleAssetPreview from "./StyleAssetPreview";
import { EmptyState, SearchField, StatusBadge } from "../ui";

export type CatalogView = "grid" | "list" | "tree";

export interface CatalogWorkbenchProps {
  assets: CatalogAsset[];
  onNotice: (tone: "success" | "warning" | "error", text: string) => void;
}

const VIEWS: Array<{ id: CatalogView; label: string; icon: typeof Rows3 }> = [
  { id: "grid", label: "cl.view.grid", icon: Rows3 },
  { id: "list", label: "cl.view.list", icon: List },
  { id: "tree", label: "cl.view.tree", icon: Network },
];

function statusKey(prefix: string, value: string): MessageKey {
  return `${prefix}.${value}` as MessageKey;
}

function typeLabel(asset: CatalogAsset): string {
  return asset.style ? t("cl.asset.styleHint") : t(statusKey("cl.asset.type", asset.assetType));
}

function previewLabel(asset: CatalogAsset): string {
  return t(statusKey("cl.asset.preview", asset.previewCapability));
}

function toneForPreview(asset: CatalogAsset): "success" | "info" | "warning" | "neutral" {
  if (asset.previewCapability === "interactive") return "success";
  if (asset.previewCapability === "display") return "info";
  if (asset.previewCapability === "host-required") return "warning";
  return "neutral";
}

async function copyText(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function AssetCard({
  asset,
  selected,
  onOpen,
}: {
  asset: CatalogAsset;
  selected: boolean;
  onOpen: () => void;
}) {
  const entry = asset.builtin ? previewEntryForAsset(asset.id, asset.name) : null;
  const showPreview = Boolean(entry?.cardPreview || asset.style);
  return (
    <div className={`cl-card ${selected ? "is-selected" : ""}`} data-asset-id={asset.id}>
      <button
        type="button"
        className="cl-card-hit"
        aria-pressed={selected}
        aria-label={`${asset.name} · ${typeLabel(asset)}`}
        onClick={onOpen}
      />
      <span className={`cl-card-stage ${showPreview ? "" : "is-metadata"}`} inert aria-hidden="true">
        {entry?.cardPreview && asset.builtin ? (
          <ComponentPreview component={asset.builtin} variant="card" />
        ) : asset.style ? (
          <StyleAssetPreview asset={asset.style} />
        ) : (
          <span className="cl-preview-note">{previewLabel(asset)}</span>
        )}
      </span>
      <span className="cl-card-foot">
        <span className="cl-card-name">{asset.name}</span>
        <span className={`cl-card-kind ${entry?.interaction === "interactive" ? "is-interactive" : ""}`}>
          {asset.style ? t("cl.asset.styleHint") : previewLabel(asset)}
        </span>
        <span className="cl-card-category">{t(statusKey("cl.asset.layer", asset.layer))}</span>
      </span>
      <span className="cl-card-desc">{asset.description || "—"}</span>
      <span className="cl-card-open-hint">{t("cl.asset.cardHint")}</span>
    </div>
  );
}

/** 大于阈值才启用窗口化；小目录仍用普通网格，避免布局跳动。 */
function VirtualAssetGrid({
  assets,
  selectedKey,
  onOpen,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ width: 900, height: 520, top: 0 });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => setViewport((prev) => ({ ...prev, width: el.clientWidth || 900, height: el.clientHeight || 520, top: el.scrollTop }));
    const onScroll = () => setViewport((prev) => ({ ...prev, top: el.scrollTop }));
    update();
    if (typeof ResizeObserver === "undefined") {
      el.addEventListener("scroll", onScroll, { passive: true });
      return () => el.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, []);

  const rowHeight = 262;
  const gap = 12;
  const columns = Math.max(1, Math.floor((viewport.width + gap) / (240 + gap)));
  const rows = Math.ceil(assets.length / columns);
  const startRow = Math.max(0, Math.floor(viewport.top / (rowHeight + gap)) - 2);
  const visibleRows = Math.ceil(viewport.height / (rowHeight + gap)) + 4;
  const start = startRow * columns;
  const end = Math.min(assets.length, (startRow + visibleRows) * columns);
  const visible = assets.slice(start, end);

  return (
    <div className="cl-virtual" ref={hostRef}>
      <div className="cl-virtual-inner" style={{ height: `${rows * (rowHeight + gap)}px` }}>
        {visible.map((asset, index) => {
          const absolute = start + index;
          const row = Math.floor(absolute / columns);
          const column = absolute % columns;
          return (
            <div
              key={asset.key}
              className="cl-virtual-item"
              style={{
                top: `${row * (rowHeight + gap)}px`,
                left: `calc(${(column / columns) * 100}% + ${gap / 2}px)`,
                width: `calc(${100 / columns}% - ${gap}px)`,
                height: `${rowHeight}px`,
              }}
            >
              <AssetCard asset={asset} selected={asset.key === selectedKey} onOpen={() => onOpen(asset)} />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function TreeView({
  assets,
  selectedKey,
  onOpen,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
}) {
  const modules = useMemo(() => {
    const map = new Map<string, CatalogAsset[]>();
    for (const asset of assets) {
      const list = map.get(asset.moduleGroup) ?? [];
      list.push(asset);
      map.set(asset.moduleGroup, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([module, list]) => [module, list.sort((a, b) => a.name.localeCompare(b.name))] as const);
  }, [assets]);
  const [open, setOpen] = useState<Set<string>>(() => new Set(["ui"]));

  const toggle = (module: string) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(module)) next.delete(module);
      else next.add(module);
      return next;
    });
  };

  return (
    <div className="cl-tree" role="tree" aria-label={t("cl.tree.modules")}>
      {modules.map(([module, list]) => {
        const expanded = open.has(module);
        return (
          <div className="cl-tree-group" key={module} role="treeitem" aria-expanded={expanded}>
            <button type="button" className="cl-tree-toggle" onClick={() => toggle(module)}>
              <Layers size={13} aria-hidden="true" />
              <span>{module}</span>
              <span className="cl-tree-count">{list.length}</span>
            </button>
            {expanded ? (
              <div className="cl-tree-items">
                {list.map((asset) => (
                  <button
                    type="button"
                    key={asset.key}
                    className={`cl-tree-item ${asset.key === selectedKey ? "is-active" : ""}`}
                    onClick={() => onOpen(asset)}
                  >
                    <span className="cl-tree-name">{asset.name}</span>
                    <span className="cl-tree-meta">{previewLabel(asset)}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function AssetDetail({
  asset,
  focused,
  onBack,
  onCopy,
}: {
  asset: CatalogAsset;
  focused: boolean;
  onBack: () => void;
  onCopy: (value: string, successMessage: string) => void;
}) {
  const builtin = asset.builtin;
  const entry = builtin ? previewEntryForAsset(builtin.id, builtin.name) : null;
  const example = buildUsageExample(asset);
  const [events, setEvents] = useState<string[]>([]);
  const log = (message: string) => setEvents((prev) => [message, ...prev].slice(0, 5));

  return (
    <section className="cl-detail" aria-label={t("cl.detail.aria", { name: asset.name })}>
      <header className="cl-detail-head">
        <div className="cl-detail-title">
          {focused ? (
            <button type="button" className="btn sm cl-ghost" onClick={onBack}>
              <ChevronLeft size={14} aria-hidden="true" />
              {t("cl.view.back")}
            </button>
          ) : null}
          <h3>{asset.name}</h3>
          <StatusBadge tone={toneForPreview(asset)} size="sm">
            {previewLabel(asset)}
          </StatusBadge>
        </div>
        <p className="cl-detail-desc">{asset.description || t("cl.detail.noDescription")}</p>
        <div className="cl-detail-meta">
          <span className="cl-chip">{typeLabel(asset)}</span>
          <span className="cl-chip">{t(statusKey("cl.asset.layer", asset.layer))}</span>
          <span className="cl-chip">{t(statusKey("cl.asset.visibility", asset.visibility))}</span>
          <span className="cl-chip">{asset.modulePath}</span>
        </div>
      </header>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.preview")}</h4>
          {focused ? <StatusBadge tone="info" size="sm">{t("cl.focus.title")}</StatusBadge> : null}
        </header>
        {builtin && entry ? (
          <PreviewWorkbench component={builtin} entry={entry} />
        ) : asset.style ? (
          <StyleAssetPreview asset={asset.style} interactive onAction={log} />
        ) : (
          <div className="cl-preview cl-preview--detail cl-preview--empty">
            <span className="cl-preview-note">{t("cl.detail.noPreview")}</span>
            <p>{asset.previewReason ?? t("cl.detail.metadataHint")}</p>
            {!builtin ? (
              <StorybookPreviewPanel sourceId={asset.sourceId} componentName={asset.name} modulePath={asset.modulePath} />
            ) : null}
          </div>
        )}
        {events.length > 0 ? (
          <ul className="cl-preview-feedback-list" aria-live="polite">
            {events.map((message, index) => (
              <li key={`${message}-${index}`}>{message}</li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>
            {t("cl.detail.props")} <span className="cl-count">{asset.props.length}</span>
          </h4>
        </header>
        {asset.props.length === 0 ? (
          <p className="cl-muted">{t("cl.detail.noPropsHint")}</p>
        ) : (
          <div className="cl-props">
            {asset.props.map((prop) => (
              <div className="cl-prop-row" key={prop.name}>
                <div className="cl-prop-name">
                  <code>{prop.name}</code>
                  {prop.required ? <span className="cl-required">{t("cl.detail.required")}</span> : null}
                </div>
                <code className="cl-prop-type" title={prop.type}>
                  {prop.type}
                </code>
                {prop.defaultValue ? (
                  <span className="cl-prop-default" title={prop.defaultValue}>
                    {t("cl.detail.default")}: {prop.defaultValue}
                  </span>
                ) : null}
                {prop.description ? <p className="cl-prop-desc">{prop.description}</p> : null}
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.example")}</h4>
          <button type="button" className="btn sm cl-ghost" onClick={() => onCopy(example, t("cl.copied"))}>
            <Copy size={14} aria-hidden="true" />
            {t("cl.detail.copyImport")}
          </button>
        </header>
        <pre className="cl-code">{example}</pre>
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.source")}</h4>
          <button type="button" className="btn sm cl-ghost" onClick={() => onCopy(asset.modulePath, t("cl.copied"))}>
            <Copy size={14} aria-hidden="true" />
            {t("cl.detail.copyPath")}
          </button>
        </header>
        <code className="cl-path">{asset.modulePath}</code>
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.usageLocations")}</h4>
        </header>
        {asset.usageLocations.length === 0 ? (
          <p className="cl-muted">{t("cl.detail.noUsage")}</p>
        ) : (
          <ul className="cl-usage-list">
            {asset.usageLocations.slice(0, 8).map((location) => (
              <li key={`${location.path}:${location.line}`}>
                <code className="cl-path">{location.path}</code>
                <span className="cl-muted">:{location.line}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="cl-detail-section">
        <header className="cl-section-head">
          <h4>{t("cl.detail.dependencies")}</h4>
        </header>
        {asset.dependencyModules.length === 0 ? (
          <p className="cl-muted">{t("cl.detail.noDeps")}</p>
        ) : (
          <div className="cl-chipset">
            {asset.dependencyModules.map((dependency) => (
              <span className="cl-chip" key={dependency}>{dependency}</span>
            ))}
          </div>
        )}
      </section>

      {asset.previewReason ? (
        <section className="cl-detail-section">
          <header className="cl-section-head"><h4>{t("cl.detail.previewReason")}</h4></header>
          <p className="cl-muted">{asset.previewReason}</p>
        </section>
      ) : null}
    </section>
  );
}

export default function CatalogWorkbench({ assets, onNotice }: CatalogWorkbenchProps) {
  const [view, setView] = useState<CatalogView>("grid");
  const [query, setQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [layerFilter, setLayerFilter] = useState("all");
  const [visibilityFilter, setVisibilityFilter] = useState("all");
  const [previewFilter, setPreviewFilter] = useState("all");
  const [parseFilter, setParseFilter] = useState("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [treeCollapsed, setTreeCollapsed] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 1000,
  );
  const [treeWidth, setTreeWidth] = useState(220);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = treeWidth;
    const move = (next: PointerEvent) => {
      setTreeWidth(Math.min(380, Math.max(168, startWidth + next.clientX - startX)));
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };

  const modules = useMemo(() => [...new Set(assets.map((asset) => asset.moduleGroup))].sort(), [assets]);
  const types = useMemo(() => [...new Set(assets.map((asset) => (asset.style ? "style" : asset.assetType)))].sort(), [assets]);
  const layers = useMemo(() => [...new Set(assets.map((asset) => asset.layer))].sort(), [assets]);
  const visibilities = useMemo(() => [...new Set(assets.map((asset) => asset.visibility))].sort(), [assets]);
  const previews = useMemo(() => [...new Set(assets.map((asset) => asset.previewCapability))].sort(), [assets]);
  const parses = useMemo(() => [...new Set(assets.map((asset) => asset.parseStatus))].sort(), [assets]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return assets.filter((asset) => {
      if (moduleFilter !== "all" && asset.moduleGroup !== moduleFilter) return false;
      if (typeFilter !== "all" && (asset.style ? "style" : asset.assetType) !== typeFilter) return false;
      if (layerFilter !== "all" && asset.layer !== layerFilter) return false;
      if (visibilityFilter !== "all" && asset.visibility !== visibilityFilter) return false;
      if (previewFilter !== "all" && asset.previewCapability !== previewFilter) return false;
      if (parseFilter !== "all" && asset.parseStatus !== parseFilter) return false;
      if (needle && !asset.searchText.includes(needle)) return false;
      return true;
    });
  }, [assets, moduleFilter, typeFilter, layerFilter, visibilityFilter, previewFilter, parseFilter, query]);

  useEffect(() => {
    if (!selectedKey || !filtered.some((asset) => asset.key === selectedKey)) {
      setSelectedKey((filtered.find((asset) => asset.builtin && asset.name === "Select") ?? filtered[0])?.key ?? null);
      setFocused(false);
    }
  }, [filtered, selectedKey]);

  const selected = filtered.find((asset) => asset.key === selectedKey) ?? null;
  const hasFilters =
    Boolean(query) ||
    moduleFilter !== "all" ||
    typeFilter !== "all" ||
    layerFilter !== "all" ||
    visibilityFilter !== "all" ||
    previewFilter !== "all" ||
    parseFilter !== "all";

  const clearFilters = () => {
    setQuery("");
    setModuleFilter("all");
    setTypeFilter("all");
    setLayerFilter("all");
    setVisibilityFilter("all");
    setPreviewFilter("all");
    setParseFilter("all");
  };

  const openAsset = (asset: CatalogAsset) => {
    setSelectedKey(asset.key);
    setFocused(true);
  };

  const copy = async (value: string, successMessage: string) => {
    const ok = await copyText(value);
    onNotice(ok ? "success" : "error", ok ? successMessage : t("cl.detail.copyFailed"));
  };

  return (
    <div className={`cl-workbench ${focused ? "is-focus" : ""}`}>
      <div className="cl-workbench-toolbar">
        <div className="cl-view-switch" role="group" aria-label={t("cl.view.label")}>
          {VIEWS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                type="button"
                className={`cl-view-btn ${view === item.id ? "is-active" : ""}`}
                aria-pressed={view === item.id}
                onClick={() => setView(item.id)}
              >
                <Icon size={14} aria-hidden="true" />
                {t(item.label as MessageKey)}
              </button>
            );
          })}
        </div>
        <div className="cl-workbench-search">
          <SearchField value={query} onChange={setQuery} placeholder={t("cl.search.placeholder")} ariaLabel={t("cl.search.aria")} size="compact" />
        </div>
        <span className="cl-muted">{t("cl.filter.count", { count: filtered.length })}</span>
        <button
          type="button"
          className="btn sm cl-ghost cl-filter-toggle"
          onClick={() => setFiltersOpen((prev) => !prev)}
          aria-pressed={filtersOpen}
        >
          <SlidersHorizontal size={14} aria-hidden="true" />
          {filtersOpen ? t("cl.filter.hide") : t("cl.filter.toggle")}
        </button>
        {focused ? (
          <button
            type="button"
            className="btn sm cl-ghost cl-focus-tree-toggle"
            onClick={() => setTreeCollapsed((prev) => !prev)}
            aria-pressed={!treeCollapsed}
          >
            <PanelLeft size={14} aria-hidden="true" />
            {treeCollapsed ? t("cl.focus.expandTree") : t("cl.focus.collapseTree")}
          </button>
        ) : null}
      </div>

      <div className={`cl-filterbar ${filtersOpen ? "is-open" : ""}`}>
        <label className="cl-filter">
          <span>{t("cl.filter.module")}</span>
          <select value={moduleFilter} onChange={(event) => setModuleFilter(event.target.value)} aria-label={t("cl.filter.module")}>
            <option value="all">{t("cl.filter.all")}</option>
            {modules.map((id) => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <label className="cl-filter">
          <span>{t("cl.filter.type")}</span>
          <select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label={t("cl.filter.type")}>
            <option value="all">{t("cl.filter.all")}</option>
            {types.map((id) => <option key={id} value={id}>{t(statusKey("cl.asset.type", id))}</option>)}
          </select>
        </label>
        <label className="cl-filter">
          <span>{t("cl.filter.layer")}</span>
          <select value={layerFilter} onChange={(event) => setLayerFilter(event.target.value)} aria-label={t("cl.filter.layer")}>
            <option value="all">{t("cl.filter.all")}</option>
            {layers.map((id) => <option key={id} value={id}>{t(statusKey("cl.asset.layer", id))}</option>)}
          </select>
        </label>
        <label className="cl-filter">
          <span>{t("cl.filter.visibility")}</span>
          <select value={visibilityFilter} onChange={(event) => setVisibilityFilter(event.target.value)} aria-label={t("cl.filter.visibility")}>
            <option value="all">{t("cl.filter.all")}</option>
            {visibilities.map((id) => <option key={id} value={id}>{t(statusKey("cl.asset.visibility", id))}</option>)}
          </select>
        </label>
        <label className="cl-filter">
          <span>{t("cl.filter.preview")}</span>
          <select value={previewFilter} onChange={(event) => setPreviewFilter(event.target.value)} aria-label={t("cl.filter.preview")}>
            <option value="all">{t("cl.filter.all")}</option>
            {previews.map((id) => <option key={id} value={id}>{t(statusKey("cl.asset.preview", id))}</option>)}
          </select>
        </label>
        <label className="cl-filter">
          <span>{t("cl.filter.parse")}</span>
          <select value={parseFilter} onChange={(event) => setParseFilter(event.target.value)} aria-label={t("cl.filter.parse")}>
            <option value="all">{t("cl.filter.all")}</option>
            {parses.map((id) => <option key={id} value={id}>{t(statusKey("cl.asset.parse", id))}</option>)}
          </select>
        </label>
        {hasFilters ? (
          <button type="button" className="btn sm cl-ghost" onClick={clearFilters} aria-label={t("cl.filter.clear")}>
            {t("cl.filter.clear")}
          </button>
        ) : null}
      </div>

      {focused && selected ? (
        <div
          className={`cl-focus-layout ${treeCollapsed ? "is-tree-collapsed" : ""}`}
          style={{ "--cl-focus-tree-width": `${treeWidth}px` } as CSSProperties}
        >
          {!treeCollapsed ? (
            <>
              <aside className="cl-focus-tree">
                <h3>{t("cl.tree.modules")}</h3>
                <TreeView assets={filtered} selectedKey={selectedKey} onOpen={(asset) => setSelectedKey(asset.key)} />
              </aside>
              <div
                className="cl-focus-splitter"
                role="separator"
                aria-orientation="vertical"
                aria-label={t("cl.focus.resizeTree")}
                onPointerDown={startResize}
              />
            </>
          ) : null}
          <div className="cl-focus-main">
            <AssetDetail asset={selected} focused onBack={() => setFocused(false)} onCopy={(value, message) => void copy(value, message)} />
          </div>
        </div>
      ) : (
        <div className="cl-body">
          <nav className="cl-categories" aria-label={t("cl.tree.modules")}>
            <button
              type="button"
              className={`cl-category ${moduleFilter === "all" ? "is-active" : ""}`}
              aria-pressed={moduleFilter === "all"}
              onClick={() => setModuleFilter("all")}
            >
              <span>{t("cl.filter.all")}</span>
              <span className="cl-category-count">{assets.length}</span>
            </button>
            {modules.map((id) => (
              <button
                key={id}
                type="button"
                className={`cl-category ${moduleFilter === id ? "is-active" : ""}`}
                aria-pressed={moduleFilter === id}
                onClick={() => setModuleFilter(id)}
              >
                <span>{id}</span>
                <span className="cl-category-count">{assets.filter((asset) => asset.moduleGroup === id).length}</span>
              </button>
            ))}
          </nav>

          <section className="cl-catalog" aria-label={t("cl.tab.components")}>
            {filtered.length === 0 ? (
              <EmptyState
                title={t("cl.tree.empty")}
                hint={hasFilters ? t("cl.state.noResultsHint") : t("cl.state.emptyHint")}
                icon={<Layers size={22} aria-hidden="true" />}
                size="sm"
                action={hasFilters ? <button type="button" className="btn sm" onClick={clearFilters}>{t("cl.filter.clear")}</button> : undefined}
              />
            ) : view === "grid" ? (
              filtered.length > 120 ? (
                <VirtualAssetGrid assets={filtered} selectedKey={selectedKey} onOpen={openAsset} />
              ) : (
                <div className="cl-grid">
                  {filtered.map((asset) => (
                    <AssetCard key={asset.key} asset={asset} selected={asset.key === selectedKey} onOpen={() => openAsset(asset)} />
                  ))}
                </div>
              )
            ) : view === "list" ? (
              <div className="cl-asset-list" role="list">
                {filtered.map((asset) => (
                  <button
                    type="button"
                    role="listitem"
                    key={asset.key}
                    className={`cl-asset-row ${asset.key === selectedKey ? "is-selected" : ""}`}
                    onClick={() => openAsset(asset)}
                  >
                    <span className="cl-asset-row-name">{asset.name}</span>
                    <span className="cl-asset-row-module">{asset.moduleGroup}</span>
                    <span className="cl-asset-row-layer">{t(statusKey("cl.asset.layer", asset.layer))}</span>
                    <span className="cl-asset-row-preview">{previewLabel(asset)}</span>
                    <span className="cl-asset-row-path">{asset.modulePath}</span>
                  </button>
                ))}
              </div>
            ) : (
              <TreeView assets={filtered} selectedKey={selectedKey} onOpen={openAsset} />
            )}
          </section>

          {selected ? (
            <AssetDetail asset={selected} focused={false} onBack={() => undefined} onCopy={(value, message) => void copy(value, message)} />
          ) : (
            <aside className="cl-detail cl-detail--empty" aria-label={t("cl.detail.preview")}>
              <EmptyState title={t("cl.state.empty")} hint={t("cl.state.emptyHint")} size="sm" role="status" />
            </aside>
          )}
        </div>
      )}
    </div>
  );
}
