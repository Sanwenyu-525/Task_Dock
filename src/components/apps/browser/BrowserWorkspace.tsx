//! 浏览器工作页：常用网址管理 + 外部浏览器启动。
//!
//! 不是内嵌浏览器：没有 WebView 标签页、网页渲染或前进/后退。
//! 数据复用 `navigation_targets`（target_type='url'）与统一导航路由，
//! 不新建网址数据库或浏览器启动服务。

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Clock3,
  Copy,
  Globe2,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Star,
  Trash2,
} from "lucide-react";
import WorkbenchPageHeader from "../../../workbench/WorkbenchPageHeader";
import WorkspaceSplit from "../../../workbench/WorkspaceSplit";
import { ConfirmDialog, DropdownMenu, EmptyState, SearchField } from "../../ui";
import type { DropdownMenuItem } from "../../ui";
import { useUiStore } from "../../../store/useUiStore";
import { useNavigationStore } from "../../../store/useNavigationStore";
import {
  navDeleteTarget,
  navNavigate,
  navTargetRunningStates,
  navUpdateTarget,
  resultMessage,
} from "../../../lib/navigation";
import { copyText } from "../../../lib/clipboard";
import { errorMessage } from "../../../lib/errors";
import { useLocale } from "../../../hooks/useLocale";
import WebsiteFavicon from "./WebsiteFavicon";
import WebsiteEditorDialog from "./WebsiteEditorDialog";
import {
  browserCandidates,
  browserItems,
  browserViewCounts,
  filterBrowserItems,
  type BrowserItem,
  type BrowserView,
} from "./browserModel";
import "./browser-page.css";

interface Props {
  /** 返回应用库（同一 apps 路由内的视图切换）。 */
  onBack: () => void;
}

const VIEWS: ReadonlyArray<{ id: BrowserView; labelKey: "browser.rail.all" | "browser.rail.favorite" | "browser.rail.recent" }> = [
  { id: "all", labelKey: "browser.rail.all" },
  { id: "favorite", labelKey: "browser.rail.favorite" },
  { id: "recent", labelKey: "browser.rail.recent" },
];

export default function BrowserWorkspace({ onBack }: Props) {
  const { t } = useLocale();
  const showToast = useUiStore((state) => state.showToast);
  const { targets, targetsLoaded, targetsError, loadTargets } = useNavigationStore();

  const [view, setView] = useState<BrowserView>("all");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState<
    { mode: "add" } | { mode: "edit"; target: BrowserItem } | null
  >(null);
  const [pendingDelete, setPendingDelete] = useState<BrowserItem | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set());
  const [faviconEpoch, setFaviconEpoch] = useState<Record<string, number>>({});
  const [browserStates, setBrowserStates] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!targetsLoaded) void loadTargets(true);
  }, [targetsLoaded, loadTargets]);

  const items = useMemo(() => browserItems(targets), [targets]);
  const browsers = useMemo(() => browserCandidates(targets), [targets]);
  const counts = useMemo(() => browserViewCounts(items), [items]);
  const visible = useMemo(() => filterBrowserItems(items, view, query), [items, view, query]);

  /** 单网址覆盖浏览器的实时可用性：只查真实被引用的目标，不轮询。 */
  const overrideIdsKey = useMemo(
    () =>
      [...new Set(items.map((item) => item.browserTargetId).filter(Boolean))].sort().join(","),
    [items],
  );
  useEffect(() => {
    const ids = overrideIdsKey ? overrideIdsKey.split(",") : [];
    if (ids.length === 0) {
      setBrowserStates({});
      return;
    }
    let alive = true;
    void navTargetRunningStates(ids)
      .then((states) => {
        if (alive) setBrowserStates(states);
      })
      .catch(() => {
        // 可用性只影响提示，不阻塞打开；查询失败保持未知（不虚假标注）。
        if (alive) setBrowserStates({});
      });
    return () => {
      alive = false;
    };
  }, [overrideIdsKey]);

  const browserName = useCallback(
    (id: string | null) =>
      id ? targets.find((target) => target.id === id)?.display_name ?? "" : "",
    [targets],
  );

  const notify = useCallback(
    (message: string, kind: "info" | "success" | "error" = "info") => {
      showToast(message, { kind });
    },
    [showToast],
  );

  const open = useCallback(
    async (item: BrowserItem) => {
      if (busyIds.has(item.id)) return;
      setBusyIds((current) => new Set(current).add(item.id));
      try {
        const result = await navNavigate(item.id);
        notify(
          resultMessage(result, item.name),
          result.success ? (result.fallback_used ? "info" : "success") : "error",
        );
        if (result.success) await loadTargets(true);
      } catch (cause) {
        notify(t("browser.toast.openFailed", { error: errorMessage(cause) }), "error");
      } finally {
        setBusyIds((current) => {
          const next = new Set(current);
          next.delete(item.id);
          return next;
        });
      }
    },
    [busyIds, loadTargets, notify, t],
  );

  const toggleFavorite = useCallback(
    async (item: BrowserItem) => {
      try {
        await navUpdateTarget(item.id, { favorite: !item.favorite });
        await loadTargets(true);
        notify(
          item.favorite ? t("browser.toast.unfavorited") : t("browser.toast.favorited"),
          "success",
        );
      } catch (cause) {
        notify(t("browser.toast.favoriteFailed", { error: errorMessage(cause) }), "error");
      }
    },
    [loadTargets, notify, t],
  );

  const copyUrl = useCallback(
    async (item: BrowserItem) => {
      const ok = await copyText(item.url);
      notify(
        ok ? t("browser.toast.copied") : t("browser.toast.copyFailed"),
        ok ? "success" : "error",
      );
    },
    [notify, t],
  );

  const refreshIcon = useCallback(
    (item: BrowserItem) => {
      setFaviconEpoch((current) => ({ ...current, [item.id]: (current[item.id] ?? 0) + 1 }));
      notify(t("browser.toast.refreshingIcon"), "info");
    },
    [notify, t],
  );

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || deleteBusy) return;
    setDeleteBusy(true);
    try {
      await navDeleteTarget(pendingDelete.id);
      await loadTargets(true);
      notify(t("browser.toast.deleted"), "success");
      setPendingDelete(null);
    } catch (cause) {
      notify(t("browser.toast.deleteFailed", { error: errorMessage(cause) }), "error");
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, loadTargets, notify, pendingDelete, t]);

  const menuItems = useCallback(
    (item: BrowserItem): DropdownMenuItem[] => [
      {
        key: "edit",
        label: t("browser.card.edit"),
        icon: <Pencil size={12} aria-hidden="true" />,
        onSelect: () => setEditor({ mode: "edit", target: item }),
      },
      {
        key: "copy",
        label: t("browser.card.copy"),
        icon: <Copy size={12} aria-hidden="true" />,
        onSelect: () => void copyUrl(item),
      },
      {
        key: "refresh",
        label: t("browser.card.refreshIcon"),
        icon: <RefreshCw size={12} aria-hidden="true" />,
        onSelect: () => refreshIcon(item),
      },
      {
        key: "favorite",
        label: item.favorite
          ? t("browser.card.unfavorite")
          : t("browser.card.favorite"),
        icon: <Star size={12} aria-hidden="true" />,
        onSelect: () => void toggleFavorite(item),
      },
      { key: "sep", separator: true },
      {
        key: "delete",
        label: t("browser.card.delete"),
        icon: <Trash2 size={12} aria-hidden="true" />,
        danger: true,
        onSelect: () => setPendingDelete(item),
      },
    ],
    [copyUrl, refreshIcon, t, toggleFavorite],
  );

  const emptyState = (() => {
    if (!targetsLoaded && !targetsError) {
      return (
        <div className="wf-empty-steps" role="status">
          <Loader2 size={13} className="spin" aria-hidden="true" /> {t("browser.loading")}
        </div>
      );
    }
    if (targetsError) {
      return (
        <div className="wf-error-block" role="alert">
          <span>
            <AlertTriangle size={13} aria-hidden="true" />{" "}
            {t("browser.loadFailed", { error: targetsError })}
          </span>
          <button type="button" className="btn sm" onClick={() => void loadTargets(true)}>
            {t("browser.retry")}
          </button>
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <EmptyState
          framed
          icon={<Globe2 size={22} aria-hidden="true" />}
          title={t("browser.empty.title")}
          hint={t("browser.empty.hint")}
          action={
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditor({ mode: "add" })}
            >
              <Plus size={13} aria-hidden="true" /> {t("browser.add")}
            </button>
          }
        />
      );
    }
    return null;
  })();

  return (
    <div className="browser-panel page-fill">
      <WorkbenchPageHeader
        icon={Globe2}
        title={t("browser.title")}
        subtitle={t("browser.subtitle")}
        actions={
          <>
            <button type="button" className="btn" onClick={onBack}>
              <ArrowLeft size={13} aria-hidden="true" /> {t("browser.backToApps")}
            </button>
            <button
              type="button"
              className="btn primary"
              onClick={() => setEditor({ mode: "add" })}
            >
              <Plus size={13} aria-hidden="true" /> {t("browser.add")}
            </button>
          </>
        }
      />

      <WorkspaceSplit
        id="browser"
        sidebarLabel={t("browser.rail.aria")}
        sidebar={
          <div className="browser-rail">
            <div className="workspace-rail-head">
              <span className="workspace-rail-eyebrow">BROWSER</span>
              <h2>{t("browser.rail.heading")}</h2>
            </div>
            <nav className="apps-rail-nav" aria-label={t("browser.rail.aria")}>
              {VIEWS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`apps-rail-item${view === entry.id ? " is-active" : ""}`}
                  aria-pressed={view === entry.id}
                  onClick={() => setView(entry.id)}
                >
                  <span>{t(entry.labelKey)}</span>
                  <em aria-hidden="true">{counts[entry.id]}</em>
                </button>
              ))}
            </nav>
            <p className="apps-rail-note">{t("browser.rail.note")}</p>
          </div>
        }
      >
        <div className="page-scroll browser-body">
          <div className="browser-toolbar">
            <SearchField
              className="browser-search"
              size="compact"
              value={query}
              onChange={setQuery}
              placeholder={t("browser.searchPlaceholder")}
              ariaLabel={t("browser.searchAria")}
              clearLabel={t("browser.clearSearch")}
            />
            <span className="browser-count">
              {t("browser.count", { count: visible.length })}
            </span>
          </div>

          {emptyState}

          {targetsLoaded && !targetsError && items.length > 0 && visible.length === 0 ? (
            <EmptyState
              icon={<Globe2 size={20} aria-hidden="true" />}
              title={t("browser.emptyFiltered.title")}
              hint={
                query.trim()
                  ? t("browser.emptyQuery", { query: query.trim() })
                  : view === "favorite"
                    ? t("browser.emptyFavorite")
                    : t("browser.emptyRecent")
              }
              action={
                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setQuery("");
                    setView("all");
                  }}
                >
                  {t("browser.clearFilter")}
                </button>
              }
            />
          ) : null}

          {visible.length > 0 ? (
            <div className="browser-grid" aria-label={t("browser.gridAria")}>
              {visible.map((item) => {
                const browserId = item.browserTargetId;
                const unavailable = browserId
                  ? browserStates[browserId] === "unavailable"
                  : false;
                const launching = busyIds.has(item.id);
                return (
                  <article
                    key={item.id}
                    className={`browser-card${launching ? " is-launching" : ""}`}
                  >
                    <button
                      type="button"
                      className="browser-card-open"
                      onClick={() => void open(item)}
                      disabled={launching}
                      aria-label={t("browser.card.openAria", { name: item.name })}
                    >
                      <WebsiteFavicon
                        url={item.url}
                        refreshKey={faviconEpoch[item.id] ?? 0}
                        onResult={(ok) =>
                          notify(
                            ok
                              ? t("browser.toast.iconRefreshed")
                              : t("browser.toast.iconRefreshFailed"),
                            ok ? "success" : "error",
                          )
                        }
                      />
                      <span className="browser-card-text">
                        <span className="browser-card-name" data-tip={item.name}>
                          {item.name}
                        </span>
                        <span className="browser-card-host">{item.host}</span>
                        {browserId ? (
                          <span
                            className={`browser-card-browser${unavailable ? " is-bad" : ""}`}
                          >
                            {unavailable
                              ? t("browser.card.browserUnavailable", {
                                  name: browserName(browserId) || t("browser.card.specifiedBrowser"),
                                })
                              : t("browser.card.browser", {
                                  name: browserName(browserId) || t("browser.card.specifiedBrowser"),
                                })}
                          </span>
                        ) : null}
                      </span>
                      {launching ? (
                        <Loader2 size={14} className="spin" aria-hidden="true" />
                      ) : null}
                    </button>
                    <div className="browser-card-actions">
                      <button
                        type="button"
                        className={`icon-btn sm${item.favorite ? " default-on" : ""}`}
                        aria-pressed={item.favorite}
                        aria-label={
                          item.favorite
                            ? t("browser.card.unfavoriteAria", { name: item.name })
                            : t("browser.card.favoriteAria", { name: item.name })
                        }
                        data-tip={
                          item.favorite
                            ? t("browser.card.unfavorite")
                            : t("browser.card.favorite")
                        }
                        onClick={() => void toggleFavorite(item)}
                      >
                        <Star
                          size={12}
                          aria-hidden="true"
                          fill={item.favorite ? "currentColor" : "none"}
                        />
                      </button>
                      <DropdownMenu
                        menuLabel={t("browser.card.moreAria", { name: item.name })}
                        items={menuItems(item)}
                        trigger={(props) => (
                          <button
                            {...props}
                            type="button"
                            className="icon-btn sm"
                            aria-label={t("browser.card.moreAria", { name: item.name })}
                            data-tip={t("browser.card.more")}
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </button>
                        )}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          ) : null}

          {view === "recent" && visible.length > 0 ? (
            <p className="browser-footnote">
              <Clock3 size={12} aria-hidden="true" /> {t("browser.recentNote")}
            </p>
          ) : null}
        </div>
      </WorkspaceSplit>

      {editor ? (
        <WebsiteEditorDialog
          key={editor.mode === "edit" ? editor.target.id : "add"}
          mode={editor.mode}
          target={editor.mode === "edit" ? editor.target : null}
          browsers={browsers}
          onClose={() => setEditor(null)}
          onSaved={async () => {
            setEditor(null);
            await loadTargets(true);
            notify(t("browser.toast.saved"), "success");
          }}
        />
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        title={t("browser.confirmDelete.title")}
        detail={
          pendingDelete ? (
            <>
              <p>{t("browser.confirmDelete.body", { name: pendingDelete.name })}</p>
              <code className="browser-confirm-url">{pendingDelete.url}</code>
            </>
          ) : null
        }
        confirmLabel={t("browser.card.delete")}
        cancelLabel={t("browser.dialog.cancel")}
        danger
        busy={deleteBusy}
        onConfirm={() => void confirmDelete()}
        onCancel={() => {
          if (!deleteBusy) setPendingDelete(null);
        }}
      />
    </div>
  );
}
