//! 组件库 V3 资产工作台：浏览、筛选、树形、专注模式与虚拟化目录。
//!
//! 预览只走已注册静态白名单；未注册资产显示元数据与原因，不执行用户代码。

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Boxes, ChevronDown, ChevronRight, ChevronUp, FolderTree, Layers, List, MoreHorizontal, Network, PanelRight, Rows3, SlidersHorizontal } from "lucide-react";

import { t, type MessageKey } from "../../i18n";
import { buildUsageExample, type CatalogAsset } from "./catalogModel";
import { previewEntryForAsset } from "./preview/registry";
import ComponentPreview from "./ComponentPreview";
import FocusWorkbench from "./FocusWorkbench";
import StyleAssetPreview from "./StyleAssetPreview";
import VirtualRows from "./VirtualRows";
import { Checkbox, DropdownMenu, EmptyState, SearchField, Select } from "../ui";
import type { DropdownMenuItem } from "../ui/DropdownMenu";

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

type FacetKey = "type" | "layer" | "visibility" | "preview" | "parse";
const FACETS: ReadonlyArray<{ id: FacetKey; label: MessageKey; value(asset: CatalogAsset): string }> = [
  { id: "type", label: "cl.filter.type", value: (asset) => asset.style ? "style" : asset.assetType },
  { id: "layer", label: "cl.filter.layer", value: (asset) => asset.layer },
  { id: "visibility", label: "cl.filter.visibility", value: (asset) => asset.visibility },
  { id: "preview", label: "cl.filter.preview", value: (asset) => asset.previewCapability },
  { id: "parse", label: "cl.filter.parse", value: (asset) => asset.parseStatus },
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

export function AssetCard({
  asset,
  selected,
  onOpen,
  quickActions,
}: {
  asset: CatalogAsset;
  selected: boolean;
  onOpen: () => void;
  quickActions?: readonly DropdownMenuItem[];
}) {
  const entry = asset.builtin ? previewEntryForAsset(asset.id, asset.modulePath) : null;
  const showPreview = Boolean(entry?.cardPreview || asset.style);
  return (
    <div className={`cl-card ${selected ? "is-selected" : ""}`} data-asset-id={asset.id}>
      <button
        type="button"
        className="cl-card-hit"
        aria-pressed={selected}
        title={asset.name}
        aria-label={`${asset.name} · ${typeLabel(asset)}`}
        onClick={onOpen}
      />
      {quickActions?.length ? (
        <DropdownMenu
          menuLabel={t("cl.action.cardMenu")}
          items={quickActions}
          trigger={({ ref, expanded, onClick, onKeyDown }) => (
            <button
              ref={ref}
              type="button"
              className="icon-btn sm cl-card-menu"
              aria-label={t("cl.action.cardMenu")}
              data-tip={t("cl.action.cardMenu")}
              aria-haspopup="menu"
              aria-expanded={expanded}
              onClick={onClick}
              onKeyDown={onKeyDown}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>
          )}
        />
      ) : null}
      <span className={`cl-card-stage ${showPreview ? "" : "is-metadata"}`} inert aria-hidden="true">
        {entry?.cardPreview && asset.builtin ? (
          <ComponentPreview component={asset.builtin} variant="card" />
        ) : asset.style ? (
          <StyleAssetPreview asset={asset.style} />
        ) : (
          <span className="cl-preview-note">{entry?.interaction === "interactive" || asset.previewCapability === "host-required" ? t("cl.preview.detailsHint") : previewLabel(asset)}</span>
        )}
      </span>
      <span className="cl-card-foot">
        <span className="cl-card-name" title={asset.name}>{asset.name}</span>
        <span className={`cl-card-kind ${entry?.interaction === "interactive" ? "is-interactive" : ""}`}>
          {asset.style ? t("cl.asset.styleHint") : previewLabel(asset)}
        </span>
        <span className="cl-card-category">{t(statusKey("cl.asset.layer", asset.layer))}</span>
      </span>
      <span className="cl-card-desc">{asset.description || "—"}</span>
      <span className="cl-card-open-hint">{t("cl.view.inspectorToggle")}</span>
    </div>
  );
}

/** 大于阈值才启用窗口化；小目录仍用普通网格，避免布局跳动。 */
function VirtualAssetGrid({
  assets,
  selectedKey,
  onOpen,
  quickActions,
  initialScrollTop = 0,
  onScrollTopChange,
}: {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
  quickActions: (asset: CatalogAsset) => readonly DropdownMenuItem[];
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
              <AssetCard asset={asset} selected={asset.key === selectedKey} onOpen={() => onOpen(asset)} quickActions={quickActions(asset)} />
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


type BrowserProps = {
  assets: CatalogAsset[];
  selectedKey: string | null;
  onOpen: (asset: CatalogAsset) => void;
  initialScrollTop: number;
  onScrollTopChange: (top: number) => void;
};
type SortKey = "name" | "moduleGroup" | "layer";
type SortState = { key: SortKey; ascending: boolean };
const columns = [
  { id: "name", label: "cl.list.name", sort: "name" },
  { id: "module", label: "cl.filter.module", sort: "moduleGroup" },
  { id: "layer", label: "cl.filter.layer", sort: "layer" },
  { id: "preview", label: "cl.filter.preview", sort: null },
  { id: "path", label: "cl.list.path", sort: null },
] as const;

function AssetRow({ asset, selected, onOpen, rowIndex }: {
  asset: CatalogAsset;
  selected: boolean;
  onOpen: () => void;
  rowIndex?: number;
}) {
  const values = [asset.name, asset.moduleGroup, t(statusKey("cl.asset.layer", asset.layer)), previewLabel(asset), asset.modulePath];
  return (
    <div className={"cl-asset-row" + (selected ? " is-selected" : "")}
      role={rowIndex === undefined ? "listitem" : "row"} aria-rowindex={rowIndex}
      onClick={onOpen}>
      {columns.map((column, i) => (
        <span key={column.id} role={rowIndex === undefined ? undefined : "cell"} className={"cl-asset-row-" + column.id} title={values[i]}>
          {i === 0 ? (
            <button type="button" className="cl-asset-open" aria-pressed={selected} onClick={(event) => { event.stopPropagation(); onOpen(); }}>
              {asset.name}
            </button>
          ) : values[i]}
        </span>
      ))}
    </div>
  );
}

function ListView({ assets, selectedKey, onOpen, sort, onSort, initialScrollTop, onScrollTopChange }: BrowserProps & {
  sort: SortState;
  onSort: (key: SortKey) => void;
}) {
  const rows = useMemo(() => [...assets].sort((a, b) => {
    const value = (asset: CatalogAsset) => sort.key === "layer" ? t(statusKey("cl.asset.layer", asset.layer)) : asset[sort.key];
    const compared = value(a).localeCompare(value(b), undefined, { numeric: true });
    return (sort.ascending ? compared : -compared) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  }), [assets, sort]);
  return (
    <VirtualRows items={rows} keyForItem={(asset) => asset.key} threshold={0} rowHeight={44}
      label={t("cl.view.list")} role="table" className="cl-asset-list cl-browser-scroll"
      initialScrollTop={initialScrollTop} onScrollTopChange={onScrollTopChange}
      header={
        <div className="cl-asset-row cl-asset-head" role="row" aria-rowindex={1}>
          {columns.map(({ id, label, sort: key }) => {
            const direction = key === sort.key ? (sort.ascending ? "ascending" : "descending") : undefined;
            const Icon = sort.ascending ? ChevronUp : ChevronDown;
            return (
              <span key={id} className={"cl-asset-row-" + id} role="columnheader" aria-sort={direction}>
                {key ? <button type="button" onClick={() => onSort(key)}>{t(label)}{direction && <Icon size={13} aria-hidden="true" />}</button> : t(label)}
              </span>
            );
          })}
        </div>
      }
      renderRow={(asset, index) => <AssetRow asset={asset} selected={asset.key === selectedKey} onOpen={() => onOpen(asset)} rowIndex={index + 2} />}
    />
  );
}

type TreeRow =
  | { kind: "module" | "dir"; key: string; label: string; count: number; expanded: boolean }
  | { kind: "asset"; key: string; asset: CatalogAsset };
const directoryKey = (module: string, dir: string) => "dir:" + JSON.stringify([module, dir]);

function TreeView({ assets, selectedKey, onOpen, initialScrollTop, onScrollTopChange }: BrowserProps) {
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
    return [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([module, dirs]) =>
      [module, [...dirs.entries()].sort(([a], [b]) => a.localeCompare(b)), [...dirs.values()].reduce((sum, list) => sum + list.length, 0)] as const,
    );
  }, [assets]);
  const selected = assets.find((asset) => asset.key === selectedKey);
  const selectedModule = selected ? "module:" + selected.moduleGroup : undefined;
  const selectedDir = selected ? directoryKey(selected.moduleGroup, dirOf(selected.modulePath)) : undefined;
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const preferred = modules.find(([module]) => module === "ui") ?? modules[0];
    const defaultKeys = preferred ? ["module:" + preferred[0], directoryKey(preferred[0], preferred[1][0][0])] : [];
    return new Set([...defaultKeys, ...(selectedModule && selectedDir ? [selectedModule, selectedDir] : [])]);
  });
  useEffect(() => {
    if (selectedModule && selectedDir) setExpanded((prev) => new Set([...prev, selectedModule, selectedDir]));
  }, [selectedKey, selectedModule, selectedDir]);
  const updateBranch = (key: string, open: boolean) => setExpanded((prev) => {
    const next = new Set(prev);
    if (open) next.add(key);
    else next.delete(key);
    return next;
  });
  const rows = useMemo(() => {
    const result: TreeRow[] = [];
    for (const [module, dirs, count] of modules) {
      const moduleKey = "module:" + module;
      result.push({ kind: "module", key: moduleKey, label: module, count, expanded: expanded.has(moduleKey) });
      if (!expanded.has(moduleKey)) continue;
      for (const [dir, list] of dirs) {
        const key = directoryKey(module, dir);
        result.push({ kind: "dir", key, label: dir, count: list.length, expanded: expanded.has(key) });
        if (expanded.has(key)) {
          for (const asset of list) result.push({ kind: "asset", key: "asset:" + asset.key, asset });
        }
      }
    }
    return result;
  }, [expanded, modules]);

  return (
    <div className="cl-flat-browser">
      <div className="cl-group-bar">
        <button type="button" className="cl-chip-btn" onClick={() => {
          setExpanded(new Set(modules.flatMap(([module, dirs]) => [
            "module:" + module, ...dirs.map(([dir]) => directoryKey(module, dir)),
          ])));
        }}>{t("cl.tree.expandAll")}</button>
        <button type="button" className="cl-chip-btn" onClick={() => setExpanded(new Set())}>{t("cl.tree.collapseAll")}</button>
      </div>
      <VirtualRows items={rows} keyForItem={(row) => row.key} threshold={0} rowHeight={36}
        label={t("cl.tree.modules")} className="cl-browser-scroll cl-flat-tree"
        initialScrollTop={initialScrollTop} onScrollTopChange={onScrollTopChange}
        revealRow={selected ? rows.findIndex((row) => row.kind === "asset" && row.asset.key === selected.key) : -1}
        renderRow={(row) => row.kind === "asset" ? (
          <div className="cl-tree-leaf" role="listitem">
            <button type="button" className={"cl-tree-item" + (row.asset.key === selectedKey ? " is-active" : "")}
              aria-pressed={row.asset.key === selectedKey} onClick={() => onOpen(row.asset)}>
              <span className="cl-tree-name" title={row.asset.name}>{row.asset.name}</span>
              <span className="cl-tree-meta">{previewLabel(row.asset)}</span>
            </button>
          </div>
        ) : (
          <div className={"cl-tree-branch is-" + row.kind} role="listitem">
            <button type="button" className="cl-tree-toggle" aria-expanded={row.expanded}
              onClick={() => updateBranch(row.key, !row.expanded)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                updateBranch(row.key, event.key === "ArrowRight");
              }}>
              <ChevronRight className="cl-branch-arrow" size={13} aria-hidden="true" />
              {row.kind === "module" ? <Layers size={13} aria-hidden="true" /> : <FolderTree size={13} aria-hidden="true" />}
              <span className="cl-tree-name" title={row.label}>{row.label.startsWith("src/") ? row.label.slice(4) : row.label}</span>
              <span className="cl-tree-count">{row.count}</span>
            </button>
          </div>
        )}
      />
    </div>
  );
}
type GroupBy = "module" | "type" | "layer";
type GroupRow = { kind: "heading"; group: string; count: number } | { kind: "asset"; asset: CatalogAsset };

function GroupView({ assets, selectedKey, onOpen, initialScrollTop, onScrollTopChange, groupBy, onGroupBy }: BrowserProps & {
  groupBy: GroupBy;
  onGroupBy: (value: GroupBy) => void;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => {
    const map = new Map<string, CatalogAsset[]>();
    for (const asset of assets) {
      const key = groupBy === "module" ? asset.moduleGroup : groupBy === "type" ? (asset.style ? "style" : asset.assetType) : asset.layer;
      const list = map.get(key) ?? [];
      list.push(asset);
      map.set(key, list);
    }
    const result: GroupRow[] = [];
    for (const [group, list] of [...map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      result.push({ kind: "heading", group, count: list.length });
      if (!collapsed.has(JSON.stringify([groupBy, group]))) {
        for (const asset of list) result.push({ kind: "asset", asset });
      }
    }
    return result;
  }, [assets, collapsed, groupBy]);

  return (
    <div className="cl-flat-browser">
      <div className="cl-group-bar" role="group" aria-label={t("cl.group.by")}>
        {(["module", "type", "layer"] as const).map((id) => (
          <button key={id} type="button" className={"cl-chip-btn" + (groupBy === id ? " is-active" : "")}
            aria-pressed={groupBy === id} onClick={() => onGroupBy(id)}>
            {t(("cl.group." + id) as MessageKey)}
          </button>
        ))}
      </div>
      <VirtualRows key={groupBy} items={rows} keyForItem={(row) => row.kind === "heading" ? "heading:" + row.group : "asset:" + row.asset.key}
        threshold={0} rowHeight={40} label={t("cl.view.group")} className="cl-asset-list cl-browser-scroll"
        initialScrollTop={initialScrollTop} onScrollTopChange={onScrollTopChange}
        renderRow={(row) => {
          if (row.kind === "asset") return <AssetRow asset={row.asset} selected={row.asset.key === selectedKey} onOpen={() => onOpen(row.asset)} />;
          const id = JSON.stringify([groupBy, row.group]);
          return (
            <div role="listitem" className="cl-group-heading">
              <h3>
                <button type="button" className="cl-tree-toggle" aria-expanded={!collapsed.has(id)} onClick={() => {
                  setCollapsed((previous) => {
                    const next = new Set(previous);
                    if (next.has(id)) next.delete(id);
                    else next.add(id);
                    return next;
                  });
                }}>
                  <ChevronRight className="cl-branch-arrow" size={13} aria-hidden="true" />
                  <span>{groupBy === "module" ? row.group : t(statusKey("cl.asset." + groupBy, row.group))}</span>
                  <span className="cl-count">{row.count}</span>
                </button>
              </h3>
            </div>
          );
        }}
      />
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
  const [facets, setFacets] = useState<Partial<Record<FacetKey, string[]>>>({});
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const inspectPanelId = useId();
  const [dockWidth, setDockWidth] = useState(440);
  const dockDragRef = useRef<{ x: number; width: number } | null>(null);
  const [filtersOpen, setFiltersOpen] = useState(true);
  const [sort, setSort] = useState<SortState>({ key: "name", ascending: true });
  const [sortExplicit, setSortExplicit] = useState(false);
  const [groupBy, setGroupBy] = useState<GroupBy>("module");
  const groupScrolls = useRef<Record<GroupBy, number>>({ module: 0, type: 0, layer: 0 });
  const scrollTopsRef = useRef<Record<CatalogView, number>>({ grid: 0, list: 0, tree: 0, group: 0 });

  useEffect(() => {
    setView(defaultView);
  }, [defaultView, scope]);

  const modules = useMemo(() => [...new Set(assets.map((asset) => asset.moduleGroup))].sort(), [assets]);
  const catalog = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const counts = Object.fromEntries(FACETS.map(({ id }) => [id, new Map<string, number>()])) as Record<FacetKey, Map<string, number>>;
    const moduleCounts = new Map<string, number>();
    let moduleTotal = 0;
    const filtered: CatalogAsset[] = [];
    for (const asset of assets) {
      if (needle && !asset.searchText.includes(needle)) continue;
      const mismatches = FACETS.filter(({ id, value }) => (facets[id]?.length ?? 0) > 0 && !facets[id]?.includes(value(asset)));
      if (mismatches.length === 0) {
        moduleTotal++;
        moduleCounts.set(asset.moduleGroup, (moduleCounts.get(asset.moduleGroup) ?? 0) + 1);
      }
      if (moduleFilter !== "all" && asset.moduleGroup !== moduleFilter) continue;
      for (const { id, value } of FACETS) {
        if (mismatches.length !== 0 && (mismatches.length !== 1 || mismatches[0]?.id !== id)) continue;
        const key = value(asset);
        counts[id].set(key, (counts[id].get(key) ?? 0) + 1);
      }
      if (mismatches.length === 0) filtered.push(asset);
    }
    return { counts, moduleCounts, moduleTotal, filtered };
  }, [assets, facets, moduleFilter, query]);
  const filtered = catalog.filtered;
  const gridAssets = useMemo(() => sortExplicit ? [...filtered].sort((a, b) => {
    const result = a[sort.key].localeCompare(b[sort.key], undefined, { numeric: true });
    return (sort.ascending ? result : -result) || a.name.localeCompare(b.name);
  }) : filtered, [filtered, sort, sortExplicit]);
  const options = useMemo(() => Object.fromEntries(
    FACETS.map(({ id, value }) => [id, [...new Set(assets.map(value))].sort()]),
  ) as Record<FacetKey, string[]>, [assets]);
  const toggleFacet = (id: FacetKey, value: string) => {
    setFacets((current) => {
      const values = current[id] ?? [];
      return { ...current, [id]: values.includes(value) ? values.filter((key) => key !== value) : [...values, value] };
    });
  };

  useEffect(() => {
    if (selectedKey && !filtered.some((asset) => asset.key === selectedKey)) {
      setSelectedKey(null);
      setFocused(false);
    }
  }, [filtered, selectedKey]);

  const selected = filtered.find((asset) => asset.key === selectedKey) ?? null;
  const hasFilters = Boolean(query.trim()) || moduleFilter !== "all" || Object.values(facets).some((values) => values.length > 0);
  const clearFilters = () => {
    setQuery("");
    setModuleFilter("all");
    setFacets({});
  };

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
    ...(asset.assetType === "react-component" ? [
      { key: "import", label: t("cl.detail.copyImport"), onSelect: () => void copy(buildUsageExample(asset).split("\n")[0], t("cl.copied")) },
    ] : []),
    { key: "path", label: t("cl.detail.copyPath"), onSelect: () => void copy(asset.modulePath, t("cl.copied")) },
  ];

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
        {!focused && (
          <button type="button" className="btn sm cl-ghost cl-inspector-toggle"
            aria-controls={inspectPanelId} aria-pressed={inspectorOpen}
            data-tip={t("cl.view.inspectorToggle")} onClick={() => setInspectorOpen((value) => !value)}>
            <PanelRight size={14} aria-hidden="true" />
            {t("cl.view.inspectorToggle")}
          </button>
        )}
      </div>

      <div style={{ "--cl-dock-width": `${dockWidth}px` } as CSSProperties} className={`cl-body cl-v32-layout ${filtersOpen ? "has-filters" : ""} ${inspectorOpen ? "has-inspector" : ""} ${selected ? "has-selection" : ""}`}>
        <aside className="cl-v32-filters" hidden={focused}>
          <nav className="cl-categories" aria-label={t("cl.tree.modules")}>
            <button
              type="button"
              className={`cl-category ${moduleFilter === "all" ? "is-active" : ""}`}
              aria-pressed={moduleFilter === "all"}
              onClick={() => setModuleFilter("all")}
            >
              <span>{t("cl.filter.all")}</span>
              <span className="cl-category-count">{catalog.moduleTotal}</span>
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
                <span className="cl-category-count">{catalog.moduleCounts.get(id) ?? 0}</span>
              </button>
            ))}
          </nav>
          <div className={`cl-filterbar ${filtersOpen ? "is-open" : ""}`}>
            <div className="cl-filter-section-head">
              <strong>{t("cl.filter.toggle")}</strong>
              {hasFilters && <button type="button" className="btn sm cl-ghost" onClick={clearFilters}>{t("cl.filter.clear")}</button>}
            </div>
            {FACETS.flatMap(({ id, label }) => options[id].length ? [
              <fieldset className="cl-filter cl-facet" key={id}>
                <legend>{t(label)}</legend>
                {options[id].map((value) => {
                  const text = t(statusKey(`cl.asset.${id}`, value));
                  return <Checkbox
                    key={value}
                    checked={facets[id]?.includes(value) ?? false}
                    onChange={() => toggleFacet(id, value)}
                    label={<><span>{text}</span><span className="cl-facet-count" aria-hidden="true">{catalog.counts[id].get(value) ?? 0}</span></>}
                  />;
                })}
              </fieldset>
            ] : [])}
          </div>
        </aside>

          <section
            className={"cl-catalog" + (view !== "grid" && filtered.length ? " has-virtual-browser" : "")}
            aria-label={t("cl.tab.components")}
            hidden={focused}
          >
        {hasFilters && (
          <div className="cl-filter-chips" aria-label={t("cl.filter.chips")}>
            {moduleFilter !== "all" && (
              <button type="button" className="cl-chip" aria-label={t("cl.filter.removeChip", { label: moduleFilter })} onClick={() => setModuleFilter("all")}>{moduleFilter} ×</button>
            )}
            {FACETS.flatMap(({ id }) => (facets[id] ?? []).map((value) => {
              const label = t(statusKey(`cl.asset.${id}`, value));
              return <button key={`${id}:${value}`} type="button" className="cl-chip" aria-label={t("cl.filter.removeChip", { label })} onClick={() => toggleFacet(id, value)}>{label} ×</button>;
            }))}
          </div>
        )}
            {filtered.length === 0 ? (
              <EmptyState
                title={t("cl.tree.empty")}
                hint={hasFilters ? t("cl.state.noResultsHint") : t("cl.state.emptyHint")}
                icon={<Layers size={22} aria-hidden="true" />}
                size="sm"
                action={hasFilters ? <button type="button" className="btn sm" onClick={clearFilters}>{t("cl.filter.clear")}</button> : undefined}
              />
            ) : view === "grid" ? (
              gridAssets.length > 120 ? (
                <VirtualAssetGrid
                  assets={gridAssets}
                  quickActions={quickActions}
                  selectedKey={selectedKey}
                  onOpen={openAsset}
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
                assets={filtered}
                selectedKey={selectedKey}
                onOpen={openAsset}
                initialScrollTop={scrollTopsRef.current.list}
                onScrollTopChange={(top) => { scrollTopsRef.current.list = top; }}
                sort={sort}
                onSort={(key) => { setSortExplicit(true); setSort((current) => ({ key, ascending: current.key === key ? !current.ascending : true })); }}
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
              <GroupView
                assets={filtered}
                selectedKey={selectedKey}
                onOpen={openAsset}
                groupBy={groupBy}
                onGroupBy={setGroupBy}
                initialScrollTop={groupScrolls.current[groupBy]}
                onScrollTopChange={(top) => { groupScrolls.current[groupBy] = top; }}
              />
            )}
          </section>

        <aside id={inspectPanelId} className="cl-v32-inspector" aria-label={t("cl.view.inspectorToggle")} hidden={!inspectorOpen && !focused}>
          {!focused && (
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
          {selected ? (
            <FocusWorkbench
              key={selected.key}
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
        </aside>
      </div>
    </div>
  );
}
