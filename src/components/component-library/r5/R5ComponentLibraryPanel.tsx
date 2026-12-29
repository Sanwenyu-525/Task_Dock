//! Task Dock 组件库探索版（R5/R10 原型转项目代码）：组件资产、模式库、设计规范、风格库与方案工作台，
//! 保留经典工程工作台入口，并承接全局搜索对组件库的定位请求。
import { useCallback, useEffect, useRef, useState } from "react";
import { useGlobalSearchStore } from "../../../store/useGlobalSearchStore";
import ComponentLibraryPanel from "../ComponentLibraryPanel";
import "../component-library.css";
import ProposalPreviewPanel from "../ProposalPreviewPanel";
import StyleLibraryPanel from "../StyleLibraryPanel";
import { R5Catalog, type CatalogPage } from "./R5Catalog";
import { R5DemoModal, type DemoModalRequest } from "./R5DemoModal";
import { R5Detail } from "./R5Detail";
import { R5Icon } from "./R5Icon";
import { R5Patterns } from "./R5Patterns";
import { R5Tokens } from "./R5Tokens";
import { R5_ASSETS } from "./r5Data";
import type { DetailTab, MainSection, PatternId } from "./r5Types";
import "./r5.css";
import "./r5-extra.css";

type Section = MainSection | "favorites" | "recent";

const SECTIONS: Array<{ id: MainSection; label: string; icon: string }> = [
  { id: "catalog", label: "组件资产", icon: "boxes" },
  { id: "patterns", label: "模式库", icon: "pattern" },
  { id: "tokens", label: "设计规范", icon: "palette" },
  { id: "styles", label: "风格库", icon: "style" },
  { id: "lab", label: "方案工作台", icon: "image" },
];

const BACK_LABELS: Record<Section, string> = {
  catalog: "组件资产",
  patterns: "模式库",
  tokens: "设计规范",
  styles: "风格库",
  lab: "方案工作台",
  favorites: "我的收藏",
  recent: "最近查看",
};

const SOURCE_OPTIONS: Array<{ id: "builtin" | "local"; label: string; hint: string }> = [
  { id: "builtin", label: "Task Dock · 内置", hint: "展示内置组件库的全部 18 个策展资产" },
  { id: "local", label: "本地工程 · 示例数据", hint: "展示当前工程可扫描到的组件与 Hook（示例数据）" },
];

function fallbackCopy(text: string): boolean {
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

export default function R5ComponentLibraryPanel() {
  const [classic, setClassic] = useState(false);
  const [section, setSection] = useState<Section>("catalog");
  const [detail, setDetail] = useState<{ assetId: number; tab: DetailTab } | null>(null);
  const [source, setSource] = useState<"builtin" | "local">("builtin");
  const [favoriteIds, setFavoriteIds] = useState<Set<number>>(() => new Set());
  const [recentIds, setRecentIds] = useState<number[]>([]);
  const [patternId, setPatternId] = useState<PatternId>("search");
  const [ruleId, setRuleId] = useState("colors");
  const [modal, setModal] = useState<DemoModalRequest | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef<number | null>(null);
  const pendingLocate = useGlobalSearchStore(state => state.pendingLocate);

  // 全局搜索定位组件库时切回经典工程工作台，由旧面板消费 pendingLocate 完成精确定位。
  useEffect(() => {
    if (pendingLocate?.category === "components") {
      setClassic(true);
    }
  }, [pendingLocate]);

  useEffect(
    () => () => {
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    },
    [],
  );

  const notify = useCallback((message: string) => {
    setToast(message);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2200);
  }, []);

  const copy = useCallback(
    (text: string, message = "已复制") => {
      const done = () => notify(message);
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(() => {
          if (fallbackCopy(text)) done();
          else notify("复制失败，请手动选择文本复制");
        });
      } else if (fallbackCopy(text)) {
        done();
      } else {
        notify("复制失败，请手动选择文本复制");
      }
    },
    [notify],
  );

  const scrollToTop = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (typeof el.scrollTo === "function") el.scrollTo({ top: 0 });
    else el.scrollTop = 0;
  }, []);

  const changeSection = useCallback(
    (next: Section) => {
      setDetail(null);
      setSection(next);
      scrollToTop();
    },
    [scrollToTop],
  );

  const openDetail = useCallback(
    (assetId: number) => {
      const asset = R5_ASSETS.find(item => item.id === assetId);
      if (!asset) return;
      setDetail({ assetId, tab: "examples" });
      setRecentIds(prev => [assetId, ...prev.filter(id => id !== assetId)].slice(0, 12));
      scrollToTop();
    },
    [scrollToTop],
  );

  const changeSource = (next: "builtin" | "local") => {
    if (next === source) return;
    setSource(next);
    setDetail(null);
    scrollToTop();
    const option = SOURCE_OPTIONS.find(item => item.id === next);
    if (option) notify(`已切换到「${option.label}」`);
  };

  const toggleFavorite = useCallback(
    (assetId: number) => {
      const asset = R5_ASSETS.find(item => item.id === assetId);
      setFavoriteIds(prev => {
        const next = new Set(prev);
        if (next.has(assetId)) {
          next.delete(assetId);
          notify(`已取消收藏 ${asset?.name ?? "资产"}`);
        } else {
          next.add(assetId);
          notify(`已收藏 ${asset?.name ?? "资产"}`);
        }
        return next;
      });
    },
    [notify],
  );

  const goRule = useCallback(
    (id: string) => {
      setDetail(null);
      setRuleId(id);
      setSection("tokens");
      scrollToTop();
    },
    [scrollToTop],
  );

  if (classic) {
    return (
      <div className="cl-r5-classic-wrap" data-testid="r5-classic">
        <ComponentLibraryPanel />
        <button type="button" className="cl-r5-classic-return" onClick={() => setClassic(false)}>
          <R5Icon name="left" size={14} />返回探索版
        </button>
      </div>
    );
  }

  const visibleAssets = source === "local" ? R5_ASSETS.filter(asset => asset.id >= 11 && asset.id !== 13) : R5_ASSETS;
  const sourceLabel = SOURCE_OPTIONS.find(item => item.id === source)?.label ?? "Task Dock · 内置";
  const detailAsset = detail ? R5_ASSETS.find(asset => asset.id === detail.assetId) ?? null : null;
  const topSection: MainSection = section === "favorites" || section === "recent" ? "catalog" : section;
  const catalogPage: CatalogPage = section === "favorites" || section === "recent" ? section : "catalog";
  const sectionName = SECTIONS.find(item => item.id === topSection)?.label ?? "组件资产";

  return (
    <div className="cl-r5" data-testid="r5-root">
      <div className="wb-pagehead3">
        <div className="wb-module-heading3">
          <div className="titlemark"><R5Icon name="boxes" size={20} /></div>
          <div style={{ minWidth: 0 }}>
            <h1>组件库</h1>
            <div className="subtitle">基础规范、组件与组合模式</div>
          </div>
          <div className="r5-head-tools">
            <button
              type="button"
              className={`r5-tool ${section === "favorites" ? "active" : ""}`}
              aria-pressed={section === "favorites"}
              onClick={() => changeSection("favorites")}
            >
              <R5Icon name="star" size={14} />我的收藏<span className="r5-count">{favoriteIds.size}</span>
            </button>
            <button
              type="button"
              className={`r5-tool ${section === "recent" ? "active" : ""}`}
              aria-pressed={section === "recent"}
              onClick={() => changeSection("recent")}
            >
              <R5Icon name="historyClock" size={14} />最近查看<span className="r5-count">{recentIds.length}</span>
            </button>
            <button type="button" className="r5-tool" onClick={() => setClassic(true)}>
              <R5Icon name="code" size={14} />工程工作台
            </button>
            <label className="r5-source" title={SOURCE_OPTIONS.find(item => item.id === source)?.hint}>
              <span className="badge">探索版本</span>
              <select
                className="select source-select"
                aria-label="资产来源"
                value={source}
                onChange={event => changeSource(event.target.value as "builtin" | "local")}
              >
                {SOURCE_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <nav className="module-nav3" aria-label="组件库页签">
          {SECTIONS.map(item => (
            <button
              key={item.id}
              type="button"
              className={topSection === item.id ? "active" : ""}
              aria-current={topSection === item.id ? "page" : undefined}
              onClick={() => changeSection(item.id)}
            >
              <R5Icon name={item.icon} size={16} />
              <span>{item.label}</span>
              {item.id === "catalog" ? <span className="navcount">{visibleAssets.length}</span> : null}
            </button>
          ))}
        </nav>
      </div>

      <div className="r2-scroll" ref={scrollRef}>
        <div className="r2-page">
          {detailAsset ? (
            <R5Detail
              asset={detailAsset}
              tab={detail!.tab}
              backLabel={BACK_LABELS[section]}
              sourceLabel={sourceLabel}
              favorite={favoriteIds.has(detailAsset.id)}
              onBack={() => {
                setDetail(null);
                scrollToTop();
              }}
              onTab={tab => setDetail(prev => (prev ? { ...prev, tab } : prev))}
              onToggleFavorite={() => toggleFavorite(detailAsset.id)}
              onToast={notify}
              onCopy={copy}
              onOpenDialog={setModal}
              onGoRule={goRule}
            />
          ) : (
            <>
              {section === "favorites" || section === "recent" ? (
                <div className="r5-subnav">
                  <button type="button" className="r2-back" onClick={() => changeSection("catalog")}>
                    <R5Icon name="left" size={15} />返回组件资产
                  </button>
                  <span className="r5-subnav-title">{section === "favorites" ? "我的收藏" : "最近查看"}</span>
                </div>
              ) : null}

              {section === "catalog" || section === "favorites" || section === "recent" ? (
                <R5Catalog
                  key={catalogPage}
                  assets={visibleAssets}
                  page={catalogPage}
                  sourceLabel={sourceLabel}
                  favoriteIds={favoriteIds}
                  recentIds={recentIds}
                  onToggleFavorite={toggleFavorite}
                  onOpen={openDetail}
                  onToast={notify}
                  onOpenDialog={setModal}
                />
              ) : section === "patterns" ? (
                <R5Patterns
                  pattern={patternId}
                  onPattern={setPatternId}
                  onGoRule={goRule}
                  onToast={notify}
                  onOpenDialog={setModal}
                />
              ) : section === "tokens" ? (
                <R5Tokens
                  category={ruleId}
                  onCategory={setRuleId}
                  onCopy={copy}
                  onToast={notify}
                  onOpenDialog={setModal}
                />
              ) : section === "styles" ? (
                <div className="r5-reuse-panel" data-testid="r5-styles"><StyleLibraryPanel /></div>
              ) : (
                <div className="r5-reuse-panel" data-testid="r5-lab"><ProposalPreviewPanel projectId={null} /></div>
              )}
            </>
          )}
        </div>
      </div>

      <footer className="wb-footer3">
        <span>Task Dock 设计系统</span>
        <span className="foot-extra3">组件 · 模式 · 规范 · 风格</span>
        <span className="spacer" />
        <span>{detailAsset ? detailAsset.name : sectionName}</span>
        <span>R5</span>
      </footer>

      <R5DemoModal request={modal} onClose={() => setModal(null)} />
      <div className="toast" hidden={!toast} role="status" aria-live="polite">{toast ?? ""}</div>
    </div>
  );
}