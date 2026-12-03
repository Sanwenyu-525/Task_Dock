//! 组件库 V3 资产工作台：浏览、筛选、树形、专注模式与虚拟化目录。
//!
//! 预览只走已注册静态白名单；未注册资产显示元数据与原因，不执行用户代码。

import { useEffect, useMemo, useRef, useState } from "react";
import { Boxes, FolderTree, Layers, List, Network, Rows3, SlidersHorizontal } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import type { CatalogAsset } from "./catalogModel";
import { previewEntryForAsset } from "./preview/registry";
import ComponentPreview from "./ComponentPreview";
import FocusWorkbench from "./FocusWorkbench";
import StyleAssetPreview from "./StyleAssetPreview";
import VirtualRows from "./VirtualRows";
import { EmptyState, SearchField } from "../ui";

export type CatalogView = "grid" | "list" | "tree" | "group";

export interface CatalogWorkbenchProps {
  assets: CatalogAsset[];
  scope?: "reusable" | "engineering";
  defaultView?: CatalogView;
  onNotice: (tone: "success" | "warning" | "error", text: string) => void;
}

const VIEWS: Array<{ id: CatalogView; label: string; icon: typeof Rows3 }> = [
  { id: "grid", label: "cl.view.grid", icon: Rows3 },
  { id: "list", label: "cl.view.list", icon: List },
  { id: "tree", label: "cl.view.tree", icon: Network },
  { id: "group", label: "cl.view.group", icon: Boxes },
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
  const entry = asset.builtin ? previewEntryForAsset(asset.id, asset.modulePath) : null;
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
  initialScrollTop = 0,
  onScrollTopChange,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onScrollTopRef = useRef(onScrollTopChange);
  onScrollTopRef.current = onScrollTopChange;
  const [viewport, setViewport] = useState({ width: 900, height: 520, top: initialScrollTop });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => setViewport((prev) => ({ ...prev, width: el.clientWidth || 900, height: el.clientHeight || 520, top: el.scrollTop }));
    const onScroll = () => {
      setViewport((prev) => ({ ...prev, top: el.scrollTop }));
      onScrollTopRef.current?.(el.scrollTop);
    };
    if (initialScrollTop > 0) el.scrollTop = initialScrollTop;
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
  }, [initialScrollTop]);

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

function dirOf(path: string): string {
  const parts = path.split("/");
  return parts.slice(0, -1).join("/") || ".";
}

function TreeView({
  assets,
  selectedKey,
  onOpen,
  initialScrollTop = 0,
  onScrollTopChange,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onScrollTopRef = useRef(onScrollTopChange);
  onScrollTopRef.current = onScrollTopChange;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (initialScrollTop > 0) el.scrollTop = initialScrollTop;
    const onScroll = () => onScrollTopRef.current?.(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [initialScrollTop]);
  const modules = useMemo(() => {
    const map = new Map<string, Map<string, CatalogAsset[]>>();
    for (const asset of assets) {
      const dirs = map.get(asset.moduleGroup) ?? new Map<string, CatalogAsset[]>();
      const dir = dirOf(asset.modulePath);
      const list = dirs.get(dir) ?? [];
      list.push(asset);
      dirs.set(dir, list);
      map.set(asset.moduleGroup, dirs);
    }
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([module, dirs]) => [
        module,
        [...dirs.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([dir, list]) => [dir, list.sort((a, b) => a.name.localeCompare(b.name))] as const),
      ] as const);
  }, [assets]);
  const selected = assets.find((asset) => asset.key === selectedKey);
  const [openModules, setOpenModules] = useState<Set<string>>(() => new Set([selected?.moduleGroup ?? "ui"]));
  const [openDirs, setOpenDirs] = useState<Set<string>>(() =>
    new Set(selected ? [`${selected.moduleGroup}::${dirOf(selected.modulePath)}`] : []),
  );

  const toggle = (set: Set<string>, value: string): Set<string> => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  return (
    <div className="cl-tree cl-tree-three" role="tree" aria-label={t("cl.tree.modules")} ref={hostRef}>
      {modules.map(([module, dirs]) => {
        const moduleOpen = openModules.has(module);
        const count = dirs.reduce((sum, [, list]) => sum + list.length, 0);
        return (
          <div key={module} className="cl-tree-group" role="treeitem" aria-expanded={moduleOpen}>
            <button type="button" className="cl-tree-toggle" onClick={() => setOpenModules((prev) => toggle(prev, module))}>
              <Layers size={13} aria-hidden="true" />
              <span>{module}</span>
              <span className="cl-tree-count">{count}</span>
            </button>
            {moduleOpen ? (
              <div className="cl-tree-dirs">
                {dirs.map(([dir, list]) => {
                  const dirKey = `${module}::${dir}`;
                  const dirOpen = openDirs.has(dirKey);
                  return (
                    <div key={dirKey} className="cl-tree-dir" role="treeitem" aria-expanded={dirOpen}>
                      <button
                        type="button"
                        className="cl-tree-toggle is-dir"
                        onClick={() => setOpenDirs((prev) => toggle(prev, dirKey))}
                      >
                        <FolderTree size={12} aria-hidden="true" />
                        <span title={dir}>{dir.replace(/^src\//, "")}</span>
                        <span className="cl-tree-count">{list.length}</span>
                      </button>
                      {dirOpen ? (
                        <VirtualRows
                          items={list}
                          rowHeight={34}
                          maxHeight={Math.min(420, (list.length + 1) * 34)}
                          label={dir}
                          className="cl-tree-items"
                          renderRow={(asset) => (
                            <button
                              type="button"
                              className={`cl-tree-item ${asset.key === selectedKey ? "is-active" : ""}`}
                              onClick={() => onOpen(asset)}
                            >
                              <span className="cl-tree-name">{asset.name}</span>
                              <span className="cl-tree-meta">{previewLabel(asset)}</span>
                            </button>
                          )}
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function GroupView({
  assets,
  selectedKey,
  onOpen,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
}) {
  const [groupBy, setGroupBy] = useState<"module" | "type" | "layer">("module");
  const groups = useMemo(() => {
    const map = new Map<string, CatalogAsset[]>();
    for (const asset of assets) {
      const key =
        groupBy === "module"
          ? asset.moduleGroup
          : groupBy === "type"
            ? (asset.style ? "style" : asset.assetType)
            : asset.layer;
      const list = map.get(key) ?? [];
      list.push(asset);
      map.set(key, list);
    }
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [assets, groupBy]);

  return (
    <div className="cl-group-view">
      <div className="cl-group-bar" role="group" aria-label={t("cl.group.by")}>
        {(["module", "type", "layer"] as const).map((id) => (
          <button
            key={id}
            type="button"
            className={`cl-chip-btn ${groupBy === id ? "is-active" : ""}`}
            aria-pressed={groupBy === id}
            onClick={() => setGroupBy(id)}
          >
            {t(`cl.group.${id}` as MessageKey)}
          </button>
        ))}
      </div>
      {groups.map(([group, list]) => (
        <section key={group} className="cl-group-section">
          <h3>
            {groupBy === "type"
              ? t(statusKey("cl.asset.type", group))
              : groupBy === "layer"
                ? t(statusKey("cl.asset.layer", group))
                : group}
            <span className="cl-count">{list.length}</span>
          </h3>
          <VirtualRows
            items={list}
            rowHeight={36}
            maxHeight={Math.min(420, (list.length + 1) * 36)}
            label={group}
            className="cl-asset-list"
            renderRow={(asset) => (
              <button
                type="button"
                className={`cl-asset-row ${asset.key === selectedKey ? "is-selected" : ""}`}
                onClick={() => onOpen(asset)}
              >
                <span className="cl-asset-row-name">{asset.name}</span>
                <span className="cl-asset-row-module">{asset.moduleGroup}</span>
                <span className="cl-asset-row-layer">{t(statusKey("cl.asset.layer", asset.layer))}</span>
                <span className="cl-asset-row-preview">{previewLabel(asset)}</span>
                <span className="cl-asset-row-path">{asset.modulePath}</span>
              </button>
            )}
          />
        </section>
      ))}
    </div>
  );
}

export default function CatalogWorkbench({
  assets,
  scope = "reusable",
  defaultView = "grid",
  onNotice,
}: CatalogWorkbenchProps) {
  const [view, setView] = useState<CatalogView>(defaultView);
  const [query, setQuery] = useState("");
  const [moduleFilter, setModuleFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [layerFilter, setLayerFilter] = useState("all");
  const [visibilityFilter, setVisibilityFilter] = useState("all");
  const [previewFilter, setPreviewFilter] = useState("all");
  const [parseFilter, setParseFilter] = useState("all");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const catalogRef = useRef<HTMLElement | null>(null);
  const scrollTopsRef = useRef<Record<CatalogView, number>>({ grid: 0, list: 0, tree: 0, group: 0 });

  useEffect(() => {
    if (focused) return;
    const raf = window.requestAnimationFrame(() => {
      if (view === "group" && catalogRef.current) catalogRef.current.scrollTop = scrollTopsRef.current.group;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [focused, view]);

  useEffect(() => {
    setView(defaultView);
  }, [defaultView, scope]);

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
    if (selectedKey && !filtered.some((asset) => asset.key === selectedKey)) {
      setSelectedKey(null);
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
        {focused ? null : (
          <button
            type="button"
            className="btn sm cl-ghost cl-filter-toggle"
            onClick={() => setFiltersOpen((prev) => !prev)}
            aria-pressed={filtersOpen}
          >
            <SlidersHorizontal size={14} aria-hidden="true" />
            {filtersOpen ? t("cl.filter.hide") : t("cl.filter.toggle")}
          </button>
        )}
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
        <FocusWorkbench
          key={selected.key}
          asset={selected}
          assets={filtered}
          selectedKey={selected.key}
          onSelect={(asset) => setSelectedKey(asset.key)}
          onBack={() => setFocused(false)}
          onCopy={(value, message) => void copy(value, message)}
        />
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

          <section
            className="cl-catalog"
            aria-label={t("cl.tab.components")}
            ref={catalogRef}
            onScroll={() => {
              if (view === "group") scrollTopsRef.current.group = catalogRef.current?.scrollTop ?? 0;
            }}
          >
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
                <VirtualAssetGrid
                  assets={filtered}
                  selectedKey={selectedKey}
                  onOpen={openAsset}
                  initialScrollTop={scrollTopsRef.current.grid}
                  onScrollTopChange={(top) => { scrollTopsRef.current.grid = top; }}
                />
              ) : (
                <div className="cl-grid">
                  {filtered.map((asset) => (
                    <AssetCard key={asset.key} asset={asset} selected={asset.key === selectedKey} onOpen={() => openAsset(asset)} />
                  ))}
                </div>
              )
            ) : view === "list" ? (
              <VirtualRows
                items={filtered}
                rowHeight={44}
                label={t("cl.view.list")}
                className="cl-asset-list"
                initialScrollTop={scrollTopsRef.current.list}
                onScrollTopChange={(top) => { scrollTopsRef.current.list = top; }}
                renderRow={(asset) => (
                  <button
                    type="button"
                    className={`cl-asset-row ${asset.key === selectedKey ? "is-selected" : ""}`}
                    onClick={() => openAsset(asset)}
                  >
                    <span className="cl-asset-row-name">{asset.name}</span>
                    <span className="cl-asset-row-module">{asset.moduleGroup}</span>
                    <span className="cl-asset-row-layer">{t(statusKey("cl.asset.layer", asset.layer))}</span>
                    <span className="cl-asset-row-preview">{previewLabel(asset)}</span>
                    <span className="cl-asset-row-path">{asset.modulePath}</span>
                  </button>
                )}
              />
            ) : view === "tree" ? (
              <TreeView
                assets={filtered}
                selectedKey={selectedKey}
                onOpen={openAsset}
                initialScrollTop={scrollTopsRef.current.tree}
                onScrollTopChange={(top) => { scrollTopsRef.current.tree = top; }}
              />
            ) : (
              <GroupView assets={filtered} selectedKey={selectedKey} onOpen={openAsset} />
            )}
          </section>
        </div>
      )}
    </div>
  );
}
