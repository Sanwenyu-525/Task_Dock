//! 应用与网址共用的展示外壳；筛选、分区与操作状态由父页持有。

import { useEffect, useRef, type ReactNode } from "react";
import { Clock3, Globe2, LayoutGrid, Plus, Power, RefreshCw, Settings2, Star, type LucideIcon } from "lucide-react";
import WorkbenchPageHeader from "../../workbench/WorkbenchPageHeader";
import WorkspaceSplit from "../../workbench/WorkspaceSplit";
import { useLocale } from "../../hooks/useLocale";
import { AppsBoxIcon, SearchField } from "../ui";
import { railDropAttrs } from "./railDrop";
import "./apps-page.css";
import "./apps-launcher.css";

export type AppsLauncherArea = "all" | "apps" | "websites";
export type AppsLauncherFilter = "all" | "favorite" | "recent" | "running";

export interface AppsLauncherLayoutProps {
  area: AppsLauncherArea;
  viewKey: string;
  filter: AppsLauncherFilter;
  viewCounts: Record<AppsLauncherFilter, number>;
  query: string;
  onQueryChange: (query: string) => void;
  onFilterChange: (filter: AppsLauncherFilter) => void;
  appCount: number;
  websiteCount: number;
  categories: readonly { id: string; label: string; icon: LucideIcon; count: number }[];
  selectedCategory: string | null;
  onSelectCategory: (category: string | null) => void;
  /** 应用卡片正在被拖动：分类项显示「可放置」态（虚线边），只有分类能吃这张卡片。 */
  appDragActive?: boolean;
  /** 当前悬停的分类 key：显示实心高亮；null 表示没悬停在任何分类上。 */
  appDropCategory?: string | null;
  websiteAllSelected: boolean;
  onSelectWebsites: () => void;
  websiteGroups: ReactNode;
  onRefresh: () => void;
  onAddApp: () => void;
  onManageApps: () => void;
  onAddWebsite: () => void;
  onManageWebsiteGroups: () => void;
  children: ReactNode;
}

const COMMON_VIEWS = [
  { id: "all", labelKey: "apps.filter.all", icon: LayoutGrid },
  { id: "favorite", labelKey: "apps.filter.favorite", icon: Star },
  { id: "recent", labelKey: "apps.workspace.recent", icon: Clock3 },
] as const;

export default function AppsLauncherLayout({
  area, viewKey, filter, viewCounts, query, onQueryChange, onFilterChange,
  appCount, websiteCount, categories, selectedCategory, onSelectCategory,
  appDragActive = false, appDropCategory = null,
  websiteAllSelected, onSelectWebsites, websiteGroups, onRefresh,
  onAddApp, onManageApps, onAddWebsite, onManageWebsiteGroups, children,
}: AppsLauncherLayoutProps) {
  const { t: tr } = useLocale();
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [viewKey]);

  return (
    <div
      className="apps-panel apps-launcher page-fill"
      data-apps-area={area}
      data-rail-drag={appDragActive ? "app" : undefined}
    >
      <WorkbenchPageHeader
        icon={AppsBoxIcon}
        title={tr("apps.workspace.title")}
        subtitle={tr("apps.workspace.summary", { apps: appCount, websites: websiteCount })}
        actions={
          <>
            {area !== "websites" && (
              <button
                type="button"
                className="btn"
                onClick={onManageApps}
                data-tip={tr("apps.manageTip")}
                aria-label={tr("apps.manage")}
              >
                <Settings2 size={13} aria-hidden="true" /> {tr("apps.manage")}
              </button>
            )}
            {area === "websites" ? (
              <button type="button" className="btn" onClick={onManageWebsiteGroups}>
                <Plus size={13} aria-hidden="true" /> {tr("browser.createGroup")}
              </button>
            ) : null}
            {area !== "websites" && (
              <button type="button" className="btn primary" onClick={onAddApp}>
                <Plus size={13} aria-hidden="true" /> {tr("apps.add")}
              </button>
            )}
            {area !== "apps" && (
              <button
                type="button"
                className={`btn${area === "websites" ? " primary" : ""}`}
                onClick={onAddWebsite}
              >
                <Plus size={13} aria-hidden="true" /> {tr("browser.add")}
              </button>
            )}
          </>
        }
      />
      <WorkspaceSplit
        id="apps"
        sidebarLabel={tr("apps.workspace.navigationAria")}
        sidebar={
          <nav className="apps-filter-pane" aria-label={tr("apps.workspace.navigationAria")}>
            <section className="apps-rail-section">
              <h3 className="apps-rail-label">
                <Star size={15} aria-hidden="true" />
                <span>{tr("apps.workspace.commonHeading")}</span>
              </h3>
              <div className="apps-rail-nav">
                {COMMON_VIEWS.map(({ id, labelKey, icon: Icon }) => {
                  const selected = area === "all" && filter === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className={`apps-rail-item${selected ? " is-active" : ""}`}
                      aria-pressed={selected}
                      onClick={() => onFilterChange(id)}
                    >
                      <Icon size={13} aria-hidden="true" />
                      <span>{tr(labelKey)}</span>
                      <em aria-hidden="true">{viewCounts[id]}</em>
                    </button>
                  );
                })}
              </div>
            </section>
            <section className="apps-rail-section">
              <h3 className="apps-rail-label">
                <LayoutGrid size={15} aria-hidden="true" />
                <span>{tr("apps.workspace.appsHeading")}</span>
              </h3>
              <div className="apps-rail-nav">
                <button
                  type="button"
                  className={`apps-rail-item${area === "apps" && filter !== "running" && selectedCategory === null ? " is-active" : ""}`}
                  aria-pressed={area === "apps" && filter !== "running" && selectedCategory === null}
                  onClick={() => onSelectCategory(null)}
                >
                  <LayoutGrid size={13} aria-hidden="true" />
                  <span>{tr("apps.workspace.allApps")}</span>
                  <em aria-hidden="true">{appCount}</em>
                </button>
                <button
                  type="button"
                  className={`apps-rail-item${area === "apps" && filter === "running" ? " is-active" : ""}`}
                  aria-pressed={area === "apps" && filter === "running"}
                  onClick={() => onFilterChange("running")}
                >
                  <Power size={13} aria-hidden="true" />
                  <span>{tr("apps.filter.running")}</span>
                  <em aria-hidden="true">{viewCounts.running}</em>
                </button>
                {categories.map((category) => {
                  const selected = area === "apps" && selectedCategory === category.id;
                  // 分类是应用卡片唯一能落进的左栏条目；「全部应用 / 运行中」只是
                  // 视图，不挂 data-rail-drop —— 挂上就会被拖拽当成可放置目标。
                  const dropTarget = appDragActive && appDropCategory === category.id;
                  return (
                    <button
                      key={category.id}
                      type="button"
                      className={`apps-rail-item${selected ? " is-active" : ""}${
                        appDragActive ? " is-drop-available" : ""
                      }${dropTarget ? " is-drop-target" : ""}`}
                      aria-pressed={selected}
                      aria-label={tr("apps.category.filterAria", { category: category.label })}
                      {...railDropAttrs("app-category", category.id)}
                      onClick={() => onSelectCategory(category.id)}
                    >
                      <category.icon size={13} aria-hidden="true" />
                      <span>{category.label}</span>
                      <em aria-hidden="true">{category.count}</em>
                    </button>
                  );
                })}
              </div>
            </section>
            <section className="apps-rail-section">
              <h3 className="apps-rail-label">
                <Globe2 size={15} aria-hidden="true" />
                <span>{tr("apps.workspace.websitesHeading")}</span>
              </h3>
              <div className="apps-rail-nav">
                <button
                  type="button"
                  className={`apps-rail-item${area === "websites" && websiteAllSelected ? " is-active" : ""}`}
                  aria-pressed={area === "websites" && websiteAllSelected}
                  onClick={onSelectWebsites}
                >
                  <Globe2 size={13} aria-hidden="true" />
                  <span>{tr("apps.workspace.allWebsites")}</span>
                  <em aria-hidden="true">{websiteCount}</em>
                </button>
              </div>
              {websiteGroups}
            </section>
          </nav>
        }
      >
        <div className="apps-launcher-search-row">
          <SearchField
            className="apps-launcher-search"
            value={query}
            onChange={onQueryChange}
            placeholder={tr("apps.workspace.searchPlaceholder")}
            ariaLabel={tr("apps.workspace.searchAria")}
            clearLabel={tr("apps.clearSearch")}
            trailing={
              <button
                type="button"
                className="icon-btn sm apps-launcher-refresh"
                onClick={onRefresh}
                data-tip={tr("apps.workspace.refreshTip")}
                aria-label={tr("apps.workspace.refreshAria")}
              >
                <RefreshCw size={13} aria-hidden="true" />
              </button>
            }
          />
        </div>
        <div className="page-scroll apps-body" ref={bodyRef}>
          {children}
        </div>
      </WorkspaceSplit>
    </div>
  );
}
