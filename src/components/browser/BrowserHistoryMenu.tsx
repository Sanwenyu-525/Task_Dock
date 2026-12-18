//! 浏览历史菜单：列出持久化的最近访问记录，点击在当前标签内嵌打开，支持清空。
//!
//! 与书签菜单相同：打开期间注册 `overlayStack`（menu 层），由 `BrowserPanel`
//! 感知后隐藏原生子 WebView，避免下拉被遮挡。

import { useEffect, useRef, useState } from "react";
import { History } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import { hostHintOf, useBrowserStore } from "./browserStore";

const MAX_MENU_ITEMS = 30;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

/** 按本地时间格式化为 `MM-DD HH:mm`（跨年时带年份）；无效时间返回空串。 */
export function formatVisitedAt(raw: string, now: Date = new Date()): string {
  const date = new Date(raw);
  if (!raw || Number.isNaN(date.getTime())) return "";
  const dayPart = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const prefix = date.getFullYear() === now.getFullYear() ? "" : `${date.getFullYear()}-`;
  return `${prefix}${dayPart} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function BrowserHistoryMenu() {
  const { t } = useLocale();
  const entries = useBrowserStore((s) => s.history);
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

  const toggle = () => {
    setOpen((value) => {
      const next = !value;
      if (next) void useBrowserStore.getState().refreshHistory();
      return next;
    });
  };

  const openUrl = (url: string) => {
    setOpen(false);
    void useBrowserStore.getState().submitNavigation(url).catch(() => undefined);
  };

  const visibleEntries = entries.slice(0, MAX_MENU_ITEMS);

  return (
    <div className="browser-history" ref={rootRef}>
      <button
        type="button"
        className={`browser-icon-btn${open ? " is-active" : ""}`}
        aria-label={t("browser.history")}
        title={t("browser.history")}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
      >
        <History size={15} aria-hidden="true" />
      </button>
      {open && (
        <div className="browser-history-menu" role="menu" aria-label={t("browser.historyAria")}>
          <div className="browser-history-header">
            <span className="browser-history-heading">{t("browser.history")}</span>
            {entries.length > 0 && (
              <button
                type="button"
                className="browser-history-clear"
                onClick={() => void useBrowserStore.getState().clearHistory()}
              >
                {t("browser.historyClear")}
              </button>
            )}
          </div>
          {visibleEntries.length === 0 ? (
            <p className="browser-history-empty">{t("browser.historyEmpty")}</p>
          ) : (
            <div className="browser-history-list">
              {visibleEntries.map((entry) => {
                const fallbackHost = hostHintOf(entry.url);
                const title = entry.title.trim() || fallbackHost;
                const time = formatVisitedAt(entry.visitedAt);
                return (
                  <button
                    key={entry.url}
                    type="button"
                    role="menuitem"
                    className="browser-history-item"
                    title={entry.url}
                    aria-label={t("browser.historyOpenAria", { title })}
                    onClick={() => openUrl(entry.url)}
                  >
                    <span className="browser-history-item-title">{title}</span>
                    <span className="browser-history-item-meta">
                      <span className="browser-history-item-url">{fallbackHost}</span>
                      {time && <span className="browser-history-item-time">{time}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}