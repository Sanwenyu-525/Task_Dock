import { useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ChevronUp, FolderTree, Layers } from "lucide-react";
import { t, type MessageKey } from "../../i18n";
import { previewLabel, statusKey } from "./catalogLabels";
import { catalogNaturalOrder } from "./catalogSort";
import type { CatalogAsset } from "./catalogModel";
import VirtualRows from "./VirtualRows";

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
  scrollResetKey: number;
};
type SortKey = "name" | "moduleGroup" | "layer";
export type SortState = { key: SortKey; ascending: boolean };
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
  const sourceBreak = asset.modulePath.lastIndexOf("/") + 1;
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
          ) : column.id === "path" ? (
            <span className="cl-source-path">
              <span className="cl-source-directory">{asset.modulePath.slice(0, sourceBreak)}</span>
              <span className="cl-source-file">{asset.modulePath.slice(sourceBreak)}</span>
            </span>
          ) : values[i]}
        </span>
      ))}
    </div>
  );
}

export function ListView({ assets, selectedKey, onOpen, sort, onSort, ranked, initialScrollTop, onScrollTopChange, scrollResetKey }: BrowserProps & {
  sort: SortState;
  ranked?: boolean;
  onSort: (key: SortKey) => void;
}) {
  const rows = useMemo(() => ranked ? assets : [...assets].sort((a, b) => {
    const value = (asset: CatalogAsset) => sort.key === "layer" ? t(statusKey("cl.asset.layer", asset.layer)) : asset[sort.key];
    const compared = catalogNaturalOrder(value(a), value(b));
    return (sort.ascending ? compared : -compared) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  }), [assets, sort, ranked]);
  return (
    <VirtualRows items={rows} keyForItem={(asset) => asset.key} threshold={0} rowHeight={44}
      label={t("cl.view.list")} role="table" className="cl-asset-list cl-browser-scroll"
      initialScrollTop={initialScrollTop} onScrollTopChange={onScrollTopChange}
      scrollResetKey={scrollResetKey}
      header={
        <div className="cl-asset-row cl-asset-head" role="row" aria-rowindex={1}>
          {columns.map(({ id, label, sort: key }) => {
            const direction = !ranked && key === sort.key ? (sort.ascending ? "ascending" : "descending") : undefined;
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

export function TreeView({ assets, selectedKey, onOpen, initialScrollTop, onScrollTopChange, scrollResetKey }: BrowserProps) {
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
        scrollResetKey={scrollResetKey}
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
export type GroupBy = "module" | "type" | "layer";
type GroupRow = { kind: "heading"; group: string; count: number } | { kind: "asset"; asset: CatalogAsset };

export function GroupView({ assets, selectedKey, onOpen, initialScrollTop, onScrollTopChange, groupBy, onGroupBy, scrollResetKey }: BrowserProps & {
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
        scrollResetKey={scrollResetKey}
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
