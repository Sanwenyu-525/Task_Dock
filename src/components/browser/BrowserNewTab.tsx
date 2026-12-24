//! 空白新标签起始页：居中搜索框 + 常用网站快捷入口（来自网址库，收藏优先）。
//! 搜索框与工具栏地址栏是两处独立入口，共用 `submitNavigation` 的解析规则（网址/当前搜索引擎）。

import { useState, useMemo, type FormEvent } from "react";
import { Globe, Search } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useNavigationStore } from "../../store/useNavigationStore";
import WebsiteFavicon from "../ui/WebsiteFavicon";
import { browserErrorMessage, hostHintOf, useBrowserStore } from "./browserStore";
import BrowserNewTabLinks from "./BrowserNewTabLinks";
import { searchEngineLabelKey } from "./searchEngines";

const MAX_QUICK_LINKS = 8;

function isHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export default function BrowserNewTab() {
  const { t } = useLocale();
  const targets = useNavigationStore((s) => s.targets);
  const searchEngine = useBrowserStore((s) => s.searchEngine);
  const searchEngineName = t(searchEngineLabelKey(searchEngine));
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const shortcuts = useMemo(() => {
    const urls = targets.filter(
      (target) => target.target_type === "url" && !target.hidden && isHttpUrl(target.url),
    );
    const favorites = urls.filter((target) => target.favorite);
    const source = favorites.length > 0 ? favorites : urls;
    return [...source]
      .sort((a, b) => (a.display_name || a.url).localeCompare(b.display_name || b.url))
      .slice(0, MAX_QUICK_LINKS);
  }, [targets]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    const value = draft.trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      await useBrowserStore.getState().submitNavigation(value);
      setDraft("");
    } catch (error) {
      useBrowserStore.getState().setNotice(browserErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="browser-newtab">
      {searchEngine === "google" && <BrowserNewTabLinks />}
      <span className="browser-newtab-emblem" aria-hidden="true">
        <Globe size={26} strokeWidth={1.5} />
      </span>
      <form className="browser-newtab-search" role="search" onSubmit={submit}>
        <Search size={15} aria-hidden="true" className="browser-newtab-search-icon" />
        <input
          className="browser-newtab-search-input"
          type="search"
          value={draft}
          placeholder={t("browser.addressPlaceholder")}
          aria-label={t("browser.newTabSearchAria")}
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              setDraft("");
            }
          }}
        />
      </form>
      <p className="browser-newtab-hint">{t("browser.newTabHint", { engine: searchEngineName })}</p>
      {shortcuts.length > 0 && (
        <section className="browser-newtab-shortcuts" aria-label={t("browser.newTabQuickLinks")}>
          <h2 className="browser-newtab-shortcuts-title">{t("browser.newTabQuickLinks")}</h2>
          <div className="browser-newtab-shortcuts-grid">
            {shortcuts.map((target) => {
              const name = target.display_name.trim() || hostHintOf(target.url);
              return (
                <button
                  key={target.id}
                  type="button"
                  className="browser-newtab-shortcut"
                  title={target.url}
                  aria-label={t("browser.openSiteAria", { name })}
                  onClick={() => {
                    void useBrowserStore.getState().submitNavigation(target.url).catch(() => undefined);
                  }}
                >
                  <span className="browser-newtab-shortcut-icon" aria-hidden="true">
                    <WebsiteFavicon url={target.url} name={name} size={32} />
                  </span>
                  <span className="browser-newtab-shortcut-name">{name}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}