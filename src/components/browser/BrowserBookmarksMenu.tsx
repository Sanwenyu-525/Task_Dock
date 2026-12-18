//! 书签菜单：列出既有网址库的收藏与分组网址，点击在当前标签内嵌打开。
//!
//! 下拉面板会覆盖内容区，而原生子 WebView 始终在 HTML 之上：打开期间注册
//! `overlayStack`（menu 层），由 `BrowserPanel` 感知后隐藏子 WebView。

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Bookmark } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useNavigationStore } from "../../store/useNavigationStore";
import { registerOverlay } from "../../lib/overlayStack";
import WebsiteFavicon from "../ui/WebsiteFavicon";
import { useBrowserStore } from "./browserStore";
import type { MessageKey } from "../../i18n";

function httpUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export default function BrowserBookmarksMenu() {
  const { t } = useLocale();
  const targets = useNavigationStore((s) => s.targets);
  const groups = useNavigationStore((s) => s.browserGroups);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const release = registerOverlay({
      kind: "menu",
      onEscape: () => setOpen(false),
      root: rootRef.current,
    });
    const onPointerDown = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      release();
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [open]);

  const urls = targets.filter(
    (target) => target.target_type === "url" && !target.hidden && httpUrl(target.url) !== null,
  );
  const favorites = urls.filter((target) => target.favorite);
  const sortedGroups = [...groups].sort((a, b) => a.sort_order - b.sort_order);
  // 收藏项只在「已收藏」出现一次：分组与未分组段都排除收藏，
  // 否则同一网址会在菜单里出现两遍（用户可见的重复条目）。
  const grouped = sortedGroups
    .map((group) => ({
      id: group.id,
      name: group.name,
      items: urls.filter(
        (target) => !target.favorite && target.browser_group_id === group.id,
      ),
    }))
    .filter((section) => section.items.length > 0);
  const ungrouped = urls.filter(
    (target) =>
      !target.favorite &&
      (!target.browser_group_id || !groups.some((g) => g.id === target.browser_group_id)),
  );
  const hasAny = favorites.length > 0 || grouped.length > 0 || ungrouped.length > 0;

  const openUrl = (url: string) => {
    setOpen(false);
    void useBrowserStore.getState().submitNavigation(url).catch(() => undefined);
  };

  const renderItem = (target: (typeof urls)[number]): ReactNode => {
    const name = target.display_name.trim() || (() => {
      try {
        return new URL(target.url).host;
      } catch {
        return target.url;
      }
    })();
    return (
      <button
        key={target.id}
        type="button"
        role="menuitem"
        className="browser-bookmark-card"
        title={target.url}
        aria-label={t("browser.bookmarkOpenAria", { name })}
        onClick={() => openUrl(target.url)}
      >
        <span className="browser-bookmark-card-icon" aria-hidden="true">
          <WebsiteFavicon url={target.url} name={name} size={24} />
        </span>
        <span className="browser-bookmark-card-name">{name}</span>
      </button>
    );
  };

  const section = (titleKey: MessageKey, key: string, items: typeof urls) =>
    items.length > 0 ? (
      <div key={key} className="browser-bookmarks-section">
        <div className="browser-bookmarks-section-title">{t(titleKey)}</div>
        <div className="browser-bookmarks-grid">{items.map(renderItem)}</div>
      </div>
    ) : null;

  return (
    <div className="browser-bookmarks" ref={rootRef}>
      <button
        type="button"
        className={`browser-icon-btn${open ? " is-active" : ""}`}
        aria-label={t("browser.bookmarks")}
        title={t("browser.bookmarks")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Bookmark size={15} aria-hidden="true" />
      </button>
      {open && (
        <div className="browser-bookmarks-menu" role="menu" aria-label={t("browser.bookmarksAria")}>
          {!hasAny ? (
            <p className="browser-bookmarks-empty">{t("browser.bookmarksEmpty")}</p>
          ) : (
            <>
              {section("browser.favorited", "favorites", favorites)}
              {grouped.map((group) => (
                <div key={group.id} className="browser-bookmarks-section">
                  <div className="browser-bookmarks-section-title">{group.name}</div>
                  <div className="browser-bookmarks-grid">{group.items.map(renderItem)}</div>
                </div>
              ))}
              {section("browser.bookmarksUngrouped", "ungrouped", ungrouped)}
            </>
          )}
        </div>
      )}
    </div>
  );
}