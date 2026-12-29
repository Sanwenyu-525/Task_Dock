//! 组件资产目录：R5 探索版的网格/列表视图、搜索、类型与分组筛选、收藏与最近查看。
import { useEffect, useMemo, useRef, useState } from "react";
import { R5CardPreview } from "./R5CardPreview";
import type { DemoModalRequest } from "./R5DemoModal";
import { R5Icon } from "./R5Icon";
import { GOVERNANCE_LABELS, governanceOf } from "./r5Model";
import type { R5Asset } from "./r5Types";

export type CatalogPage = "catalog" | "favorites" | "recent";

const REPRESENTATIVE_IDS = new Set([0, 1, 2, 3, 4, 6, 16]);

function StarIcon() {
  return <R5Icon name="star" size={15} />;
}

export interface R5CatalogProps {
  assets: R5Asset[];
  page: CatalogPage;
  sourceLabel: string;
  favoriteIds: ReadonlySet<number>;
  recentIds: number[];
  onToggleFavorite: (id: number) => void;
  onOpen: (id: number) => void;
  onToast: (message: string) => void;
  onOpenDialog: (request: DemoModalRequest) => void;
}

export function R5Catalog({
  assets,
  page,
  sourceLabel,
  favoriteIds,
  recentIds,
  onToggleFavorite,
  onOpen,
  onToast,
  onOpenDialog,
}: R5CatalogProps) {
  const searchRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [group, setGroup] = useState("全部");
  const [view, setView] = useState<"grid" | "list">("grid");

  const assetById = useMemo(() => new Map(assets.map(asset => [asset.id, asset])), [assets]);

  const baseItems = useMemo(() => {
    if (page === "favorites") return assets.filter(asset => favoriteIds.has(asset.id));
    if (page === "recent") return recentIds.map(id => assetById.get(id)).filter((asset): asset is R5Asset => Boolean(asset));
    if (typeFilter === "工程组件" || typeFilter === "Hook") return assets.filter(asset => asset.type === typeFilter);
    return assets.filter(asset => REPRESENTATIVE_IDS.has(asset.id));
  }, [assets, page, favoriteIds, recentIds, assetById, typeFilter]);

  const types = useMemo(
    () => [...new Set(assets.map(asset => asset.type).filter(type => type !== "设计 Token"))],
    [assets],
  );
  const groups = useMemo(() => ["全部", ...new Set(baseItems.map(asset => asset.group))], [baseItems]);

  useEffect(() => {
    if (!groups.includes(group)) setGroup("全部");
  }, [groups, group]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        const target = event.target as HTMLElement | null;
        if (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)) return;
        event.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    return baseItems.filter(asset => {
      if (page === "catalog" && typeFilter !== "all" && typeFilter !== "工程组件" && typeFilter !== "Hook" && asset.type !== typeFilter) return false;
      if (group !== "全部" && asset.group !== group) return false;
      if (!keyword) return true;
      return [asset.name, asset.cn, asset.desc, asset.path].join(" ").toLowerCase().includes(keyword);
    });
  }, [baseItems, page, typeFilter, group, query]);

  const isEngineering = typeFilter === "工程组件" || typeFilter === "Hook";
  const pageTitle = page === "catalog" ? "组件资产" : page === "favorites" ? "我的收藏" : "最近查看";
  const pageSubtitle =
    page === "catalog"
      ? "浏览代表性组件与工程资产，查看示例、契约、代码与复用方式。"
      : "当前会话内的个人工作集。";
  const listTitle =
    page === "catalog"
      ? isEngineering
        ? "工程资产"
        : sourceLabel.startsWith("本地工程")
          ? "本地工程资产"
          : "代表性组件"
      : pageTitle;

  const resetFilters = () => {
    setQuery("");
    setTypeFilter("all");
    setGroup("全部");
  };

  return (
    <div className="r5-catalog" data-testid="r5-catalog">
      <div className="page-bar">
        <div>
          <h2>{pageTitle}</h2>
          <div className="subtitle">{pageSubtitle}</div>
        </div>
      </div>

      <div className="r2-search-section">
        <label className="field">
          <R5Icon name="search" />
          <input
            ref={searchRef}
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索资产名称、中文用途或源码路径…"
            aria-label="搜索资产"
          />
          <kbd>Ctrl K</kbd>
        </label>
        <select
          className="select"
          aria-label="资产类型"
          value={typeFilter}
          onChange={event => setTypeFilter(event.target.value)}
        >
          <option value="all">全部类型</option>
          {types.map(type => <option key={type} value={type}>{type}</option>)}
        </select>
      </div>

      <div className="r2-listhead">
        <h2>
          {listTitle} <span className="counter" aria-live="polite">{filtered.length} 项</span>
        </h2>
        <div className="seg" role="group" aria-label="切换目录视图">
          <button type="button" aria-label="网格视图" aria-pressed={view === "grid"} onClick={() => setView("grid")}>
            <R5Icon name="boxes" />
          </button>
          <button type="button" aria-label="列表视图" aria-pressed={view === "list"} onClick={() => setView("list")}>
            <R5Icon name="list" />
          </button>
        </div>
      </div>

      <div className="filters2">
        {groups.map(item => (
          <button
            key={item}
            type="button"
            className={`chip ${group === item ? "active" : ""}`}
            onClick={() => setGroup(item)}
          >
            {item} <span>{item === "全部" ? baseItems.length : baseItems.filter(asset => asset.group === item).length}</span>
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <R5Icon name="search" size={22} />
          <b>没有匹配的资产</b>
          <span>调整关键词或筛选条件后重试</span>
          <button type="button" className="pbtn ghost" onClick={resetFilters}>清空筛选</button>
        </div>
      ) : view === "list" ? (
        <div className="table-shell r2-table">
          <table className="table">
            <thead>
              <tr>
                <th>资产</th>
                <th>用途分类</th>
                <th>类型</th>
                <th>成熟度</th>
                <th>源码位置</th>
                <th>收藏</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(asset => {
                const gov = governanceOf(asset);
                return (
                  <tr key={asset.id}>
                    <td><button type="button" className="pbtn ghost" onClick={() => onOpen(asset.id)}>{asset.name}</button></td>
                    <td>{asset.cn}</td>
                    <td>{asset.type}</td>
                    <td>
                      <span className={`govpill st-${gov.s}`} title={`成熟度：${GOVERNANCE_LABELS[gov.s]}`}>{GOVERNANCE_LABELS[gov.s]}</span>{" "}
                      <span className="govver">v{gov.v}</span>
                    </td>
                    <td><code className="pathcode5" title={asset.path}>{asset.path}</code></td>
                    <td>
                      <button
                        type="button"
                        className="ic"
                        title="收藏"
                        aria-label={`收藏 ${asset.name}`}
                        aria-pressed={favoriteIds.has(asset.id)}
                        onClick={() => onToggleFavorite(asset.id)}
                      >
                        <StarIcon />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="gallery2">
          {filtered.map(asset => {
            const gov = governanceOf(asset);
            const favorite = favoriteIds.has(asset.id);
            return (
              <article className="asset2" key={asset.id} data-asset-name={asset.name}>
                <button
                  type="button"
                  className="favbtn"
                  title={`${favorite ? "取消收藏" : "收藏"} ${asset.name}`}
                  aria-label={`${favorite ? "取消收藏" : "收藏"} ${asset.name}`}
                  aria-pressed={favorite}
                  onClick={() => onToggleFavorite(asset.id)}
                >
                  <StarIcon />
                </button>
                <div className="preview">
                  <R5CardPreview asset={asset} onToast={onToast} onOpenDialog={onOpenDialog} />
                </div>
                <button
                  type="button"
                  className="opencard"
                  aria-label={`查看 ${asset.name} 详情`}
                  onClick={() => onOpen(asset.id)}
                >
                  <div className="card-body">
                    <div className="name">
                      <strong>{asset.name}</strong>
                      <span className={`govpill st-${gov.s}`} title={`成熟度：${GOVERNANCE_LABELS[gov.s]}`}>
                        {GOVERNANCE_LABELS[gov.s]}
                      </span>
                    </div>
                    <span className="cn">{asset.cn}</span>
                    <span className="desc">{asset.desc}</span>
                    <div className="meta">
                      <span className="badge">{asset.type}</span>
                      <span className="govver">v{gov.v}</span>
                      <span className="viewlink">查看详情 <R5Icon name="left" size={13} /></span>
                    </div>
                  </div>
                </button>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}