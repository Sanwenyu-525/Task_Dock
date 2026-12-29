//! 快速笔记面板：左侧列表（搜索 / 筛选 / 新建）+ 右侧编辑器。
//!
//! 挂载点由集成会话接入「收集与暂存」子页或工具面板（见
//! `tmp/acceptance/quick-notes/integration.md`）；本组件不新增顶级导航。
//! 窄窗下自动改为上下布局，列表限高，编辑器保证可读。
//! 所有可见文案走 `notes.*` 词条，时间用本地化格式化，不硬编码中文。

import { useEffect, useState } from "react";
import { FileText, Pin, Plus, Settings2, Star, Tag } from "lucide-react";
import Spinner from "../ui/Spinner";

import { useLocale } from "../../hooks/useLocale";
import { formatLocalizedRelative } from "../../i18n/format";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { ensurePlanningSync } from "../../store/usePlanningStore";
import {
  useNotesStore,
  type NoteSummary,
  type NotesFilter,
} from "../../store/useNotesStore";
import { locateElement } from "../global-search/locate";
import { SearchField, Select, type SelectOption } from "../ui";
import NoteEditor from "./NoteEditor";
import NoteCategoryManager from "./NoteCategoryManager";
import { AgentOperationHighlight } from "../agents/operations/AgentOperationHighlight";
import "./notes.css";

function displayTitle(item: NoteSummary, untitled: string): string {
  const title = item.title.trim();
  if (title) return title;
  const excerpt = item.excerpt.trim();
  return excerpt ? excerpt.slice(0, 40) : untitled;
}

/** 无标题笔记直接用正文首段充当标题，列表里不再把同一段话重复展示成摘录。 */
function itemExcerpt(item: NoteSummary, title: string, emptyLabel: string): string {
  const raw = (item.excerpt ?? "").trim();
  if (!raw) return emptyLabel;
  if (item.title.trim()) return raw;
  if (raw === title) return "";
  if (raw.startsWith(title)) {
    const rest = raw.slice(title.length).trim();
    return rest ? `…${rest}` : "";
  }
  return raw;
}

export default function NotesPanel() {
  const { t } = useLocale();
  const items = useNotesStore((s) => s.items);
  const total = useNotesStore((s) => s.total);
  const locateItem = useNotesStore((s) => s.locateItem);
  const query = useNotesStore((s) => s.query);
  const filter = useNotesStore((s) => s.filter);
  const categoryId = useNotesStore((s) => s.categoryId);
  const categories = useNotesStore((s) => s.categories);
  const tags = useNotesStore((s) => s.tags);
  const tagFilter = useNotesStore((s) => s.tagFilter);
  const loadTaxonomy = useNotesStore((s) => s.loadTaxonomy);
  const setCategoryFilter = useNotesStore((s) => s.setCategoryFilter);
  const setTagFilter = useNotesStore((s) => s.setTagFilter);
  const createCategory = useNotesStore((s) => s.createCategory);
  const updateCategory = useNotesStore((s) => s.updateCategory);
  const deleteCategory = useNotesStore((s) => s.deleteCategory);
  const reorderCategories = useNotesStore((s) => s.reorderCategories);
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false);
  const [showAllTags, setShowAllTags] = useState(false);
  const loading = useNotesStore((s) => s.loading);
  const loadingMore = useNotesStore((s) => s.loadingMore);
  const hasMore = useNotesStore((s) => s.hasMore);
  const listError = useNotesStore((s) => s.listError);
  const loadMoreError = useNotesStore((s) => s.loadMoreError);
  const activeId = useNotesStore((s) => s.activeId);
  const active = useNotesStore((s) => s.active);
  const loadingNote = useNotesStore((s) => s.loadingNote);
  const saveFailures = useNotesStore((s) => s.saveFailures);

  const load = useNotesStore((s) => s.load);
  const loadMore = useNotesStore((s) => s.loadMore);
  const loadTemplates = useNotesStore((s) => s.loadTemplates);
  const loadLinkOptions = useNotesStore((s) => s.loadLinkOptions);
  const setQuery = useNotesStore((s) => s.setQuery);
  const setFilter = useNotesStore((s) => s.setFilter);
  const create = useNotesStore((s) => s.create);
  const select = useNotesStore((s) => s.select);
  const persistLocalDraft = useNotesStore((s) => s.persistLocalDraft);

  useEffect(() => {
    void load();
    void loadTemplates();
    void loadLinkOptions();
    void loadTaxonomy();
  }, [load, loadTemplates, loadLinkOptions, loadTaxonomy]);

  // 笔记面板独立打开时注册全局 planning-changed 监听，MCP 写笔记后按事件刷新。
  useEffect(() => {
    ensurePlanningSync();
  }, []);

  // 全局搜索定位（category=notes）：清掉搜索/筛选保证目标可见，再选中并滚动高亮。
  // 意图由 useGlobalSearchStore 一次性下发，消费后必须清除。
  const pendingLocate = useGlobalSearchStore((s) => s.pendingLocate);
  const consumeLocate = useGlobalSearchStore((s) => s.consumeLocate);
  useEffect(() => {
    if (!pendingLocate || pendingLocate.category !== "notes") return;
    const intent = pendingLocate;
    consumeLocate();
    useNotesStore.setState({ query: "", filter: "all" });
    void (async () => {
      await useNotesStore.getState().load();
      // 目标可能不在首屏：补一条摘要用于定位，不改变总数与分页窗口。
      await useNotesStore.getState().ensureNote(intent.id);
      await useNotesStore.getState().select(intent.id);
      locateElement({
        find: () =>
          document.querySelector<HTMLElement>(
            `[data-note-id="${CSS.escape(intent.id)}"]`,
          ),
      });
    })();
  }, [pendingLocate, consumeLocate]);

  // 关闭 / 隐藏窗口时同步写本地草稿，异常退出后可恢复未提交内容。
  useEffect(() => {
    const flushDraft = () => persistLocalDraft();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flushDraft();
    };
    window.addEventListener("beforeunload", flushDraft);
    window.addEventListener("pagehide", flushDraft);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("beforeunload", flushDraft);
      window.removeEventListener("pagehide", flushDraft);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [persistLocalDraft]);

  const onCreate = async () => {
    try {
      await create();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      useNotesStore.setState({ listError: message });
    }
  };

  const filterOptions: Array<[NotesFilter, string]> = [
    ["all", t("notes.filter.all")],
    ["pinned", t("notes.filter.pinned")],
    ["favorite", t("notes.filter.favorite")],
  ];
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  // 分类筛选走全局 Select：原生 select 元素无法跟两套预设 + 深色主题，系统弹层
  // 也不遵守本项目的键盘契约（↑↓ / Home / End / typeahead），见
  // docs/ui-themes/21-style-component-governance.md §4「原生表单控件」。
  const categoryOptions: SelectOption[] = [
    { value: "all", label: t("notes.category.all") },
    { value: "none", label: t("notes.category.placeholder") },
    ...categories.map((category) => ({
      value: category.id,
      label: category.name,
      hint: String(category.note_count),
    })),
  ];
  // 标签筛选默认收起前 8 个；可展开全部标签，避免长尾标签无法选中过滤。
  const visibleTags = showAllTags ? tags : tags.slice(0, 8);
  const untitled = t("notes.untitled");
  const displayItems =
    locateItem && !items.some((item) => item.id === locateItem.id)
      ? [locateItem, ...items]
      : items;
  const hasActiveFilters =
    Boolean(query.trim()) || filter !== "all" || categoryId !== "all" || tagFilter !== null;
  const pureEmpty =
    !loading &&
    !listError &&
    items.length === 0 &&
    !hasActiveFilters;
  const coldLoading = loading && items.length === 0 && !listError;
  const clearFilters = () => {
    setQuery("");
    setFilter("all");
    setCategoryFilter("all");
    setTagFilter(null);
  };

  // 一条笔记都没有时只呈现一个跨栏空态：不再让左侧列表空态与右侧编辑区空态
  // 同时出现，也避免右栏留下整块无意义空白。
  if (pureEmpty) {
    return (
      <div className="notes-panel notes-panel--empty">
        <div className="notes-empty-state">
          <FileText size={26} aria-hidden="true" />
          <p className="notes-empty-title">{t("notes.empty")}</p>
          <button type="button" className="btn primary" onClick={() => void onCreate()}>
            <Plus size={13} aria-hidden="true" /> {t("notes.new")}
          </button>
        </div>
      </div>
    );
  }

  // 冷启动加载也先占住两栏外框，避免加载完成后列表宽度与编辑栏位置整体跳动。
  const singlePane = !loading && displayItems.length === 0 && !active;

  return (
    <div className={`notes-panel${singlePane ? " notes-panel--single" : ""}`}>
      <aside className="notes-sidebar">
        <div className="notes-sidebar-head">
          <span className="notes-sidebar-title">
            {t("notes.title")}
            <em
              className="notes-sidebar-count"
              aria-label={coldLoading ? t("notes.loading") : String(total ?? items.length)}
            >
              {coldLoading ? "…" : (total ?? items.length)}
            </em>
          </span>
          <button
            type="button"
            className="btn sm notes-new-btn"
            data-tip={t("notes.new")}
            aria-label={t("notes.new")}
            onClick={() => void onCreate()}
          >
            <Plus size={13} aria-hidden="true" />
            {t("notes.newShort")}
          </button>
        </div>

        <SearchField
          className="notes-search"
          size="compact"
          value={query}
          placeholder={t("notes.searchPlaceholder")}
          ariaLabel={t("notes.searchAria")}
          clearLabel={t("notes.clearSearch")}
          onChange={setQuery}
        />

        <div
          className="seg-group subtle notes-filter"
          role="tablist"
          aria-label={t("notes.filterAria")}
        >
          {filterOptions.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={filter === value}
              className={`seg-btn ${filter === value ? "active" : ""}`}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="notes-taxonomy-filters">
          <div className="notes-category-filter-row">
            <Select
              className="notes-category-filter"
              size="sm"
              block
              ariaLabel={t("notes.category.filterAria")}
              value={categoryId}
              options={categoryOptions}
              onChange={setCategoryFilter}
            />
            <button
              type="button"
              className="icon-btn sm"
              data-tip={t("notes.category.manageAria")}
              aria-label={t("notes.category.manageAria")}
              onClick={() => setCategoryManagerOpen(true)}
            >
              <Settings2 size={12} aria-hidden="true" />
            </button>
          </div>
          {tags.length > 0 && (
            <div className="notes-tag-filter" role="group" aria-label={t("notes.tag.filterGroupAria")}>
              {visibleTags.map((tag) => (
                <button
                  key={tag.tag}
                  type="button"
                  className={`notes-tag-chip${tagFilter === tag.tag ? " is-active" : ""}`}
                  aria-pressed={tagFilter === tag.tag}
                  onClick={() => setTagFilter(tagFilter === tag.tag ? null : tag.tag)}
                >
                  <Tag size={10} aria-hidden="true" />
                  {tag.tag}
                  <span>{tag.note_count}</span>
                </button>
              ))}
              {tags.length > 8 && (
                <button
                  type="button"
                  className="notes-tag-chip is-clear"
                  onClick={() => setShowAllTags((value) => !value)}
                >
                  {showAllTags ? t("notes.tag.collapse") : t("notes.tag.expandAll")}
                </button>
              )}
              {tagFilter && (
                <button
                  type="button"
                  className="notes-tag-chip is-clear"
                  onClick={() => setTagFilter(null)}
                >
                  {t("notes.tag.clear")}
                </button>
              )}
            </div>
          )}
        </div>

        {listError && (
          <div className="notes-error" role="alert">
            <span>{listError}</span>
            <button type="button" className="link-btn" onClick={() => void load()}>
              {t("common.retry")}
            </button>
          </div>
        )}

        {loading && items.length === 0 ? (
          <ul className="notes-list notes-list--skeleton" aria-hidden="true">
            {[0, 1, 2, 3].map((index) => (
              <li key={index}>
                <div className="notes-item surface-card notes-skeleton-card">
                  <span className="notes-skel notes-skel--title" />
                  <span className="notes-skel notes-skel--excerpt" />
                  <span className="notes-skel notes-skel--meta" />
                </div>
              </li>
            ))}
          </ul>
        ) : listError ? null : displayItems.length === 0 ? (
          <div className="notes-list-empty">
            <FileText size={20} aria-hidden="true" />
            <p>{hasActiveFilters ? t("notes.noMatch") : t("notes.empty")}</p>
            {hasActiveFilters ? (
              <button type="button" className="btn sm" onClick={clearFilters}>
                {t("notes.clearFilters")}
              </button>
            ) : (
              <button type="button" className="btn sm" onClick={() => void onCreate()}>
                {t("notes.createFirst")}
              </button>
            )}
          </div>
        ) : (
          <>
          <ul className="notes-list" aria-label={t("notes.listAria")} aria-busy={loading}>
            {displayItems.map((item) => {
              const failure = saveFailures[item.id];
              const titleText = displayTitle(item, untitled);
              const excerptText = itemExcerpt(item, titleText, t("notes.emptyContent"));
              return (
              <li key={item.id}>
                <button
                  type="button"
                  className={`notes-item surface-card surface-card--interactive ${activeId === item.id ? "is-active surface-card--selected" : ""}`}
                  aria-current={activeId === item.id ? "true" : undefined}
                  data-note-id={item.id}
                  onClick={() => void select(item.id)}
                >
                  <span className="notes-item-head">
                    <span className="notes-item-title" title={titleText}>{titleText}</span>
                    <span className="notes-item-flags">
                      {/* 该笔记正被 Agent 修改时显示身份与状态；不改变条目布局。 */}
                      <AgentOperationHighlight resourceKind="note" resourceId={item.id} indicatorMax={1} />
                      {failure && (
                        <span
                          className="notes-item-warning"
                          data-tip={failure}
                          aria-label={t("notes.save.unsavedBadge")}
                        >
                          {t("notes.save.unsavedBadge")}
                        </span>
                      )}
                      {item.pinned && <Pin size={12} aria-label={t("notes.pinnedAria")} />}
                      {item.favorite && (
                        <Star size={12} aria-label={t("notes.favoriteAria")} />
                      )}
                    </span>
                  </span>
                  {excerptText && (
                    <span className="notes-item-excerpt">{excerptText}</span>
                  )}
                  <span className="notes-item-meta">
                    <span className="notes-item-time">{formatLocalizedRelative(item.updated_at)}</span>
                    {item.category_id && categoryById.has(item.category_id) && (
                      <span className="notes-item-tag notes-item-category">
                        {categoryById.get(item.category_id)?.name}
                      </span>
                    )}
                    {(item.tags ?? []).slice(0, 3).map((tag) => (
                      <span key={tag} className="notes-item-tag notes-item-tag-label" title={`#${tag}`}>
                        #{tag}
                      </span>
                    ))}
                    {(item.tags ?? []).length > 3 && (
                      <span className="notes-item-tag">+{(item.tags ?? []).length - 3}</span>
                    )}
                    {item.task_id && (
                      <span className="notes-item-tag">{t("notes.tag.task")}</span>
                    )}
                    {item.workspace_id && (
                      <span className="notes-item-tag">{t("notes.tag.workspace")}</span>
                    )}
                  </span>
                </button>
              </li>
              );
            })}
          </ul>
          {(hasMore || loadMoreError) && (
            <div className="notes-list-more">
              {loadMoreError && (
                <span className="notes-more-error" role="alert">
                  {loadMoreError}
                </span>
              )}
              <button
                type="button"
                className="btn sm"
                disabled={loadingMore}
                onClick={() => void loadMore()}
              >
                {loadingMore && <Spinner size={12} aria-hidden="true" />}
                {loadingMore ? t("notes.loading") : t("transfer.loadMore")}
              </button>
            </div>
          )}
          </>
        )}
      </aside>

      {!singlePane && (
        <section className="notes-main" aria-label={t("notes.editorAria")}>
          {active ? (
            <NoteEditor />
          ) : coldLoading ? (
            <div className="notes-main-empty notes-main-skeleton" aria-hidden="true">
              <span className="notes-skel notes-skel--icon" />
              <span className="notes-skel notes-skel--hint" />
              <span className="notes-skel notes-skel--button" />
            </div>
          ) : (
            <div className="notes-main-empty">
              {loadingNote ? (
                <>
                  <Spinner size={18} aria-hidden="true" />
                  <p>{t("notes.loadingNote")}</p>
                </>
              ) : (
                <>
                  <FileText size={26} aria-hidden="true" />
                  <p>{t("notes.selectHint")}</p>
                  <button type="button" className="btn primary sm" onClick={() => void onCreate()}>
                    <Plus size={13} aria-hidden="true" /> {t("notes.new")}
                  </button>
                </>
              )}
            </div>
          )}
        </section>
      )}
      <NoteCategoryManager
        open={categoryManagerOpen}
        categories={categories}
        onClose={() => setCategoryManagerOpen(false)}
        onCreate={async (name, iconKey, colorToken) => {
          await createCategory(name, iconKey, colorToken);
          await loadTaxonomy();
        }}
        onRename={async (id, name, iconKey, colorToken) => {
          await updateCategory(id, name, iconKey, colorToken);
          await loadTaxonomy();
        }}
        onDelete={async (id) => {
          await deleteCategory(id);
          await loadTaxonomy();
        }}
        onReorder={async (ids) => {
          await reorderCategories(ids);
          await loadTaxonomy();
        }}
      />
    </div>
  );
}
