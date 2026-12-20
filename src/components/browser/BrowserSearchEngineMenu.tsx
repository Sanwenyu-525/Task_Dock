//! 搜索引擎切换菜单（v21）：显示当前引擎并列出内置引擎，点击切换并持久化。
//!
//! 菜单覆盖内容区，而原生子 WebView 始终在 HTML 之上：打开期间注册
//! `overlayStack`（menu 层），由 `BrowserPanel` 感知后隐藏子 WebView。

import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import { useBrowserStore } from "./browserStore";
import { SEARCH_ENGINES, searchEngineLabelKey } from "./searchEngines";

export default function BrowserSearchEngineMenu() {
  const { t } = useLocale();
  const searchEngine = useBrowserStore((s) => s.searchEngine);
  const engineName = t(searchEngineLabelKey(searchEngine));
  const triggerLabel = t("browser.searchEngineCurrentAria", { engine: engineName });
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

  const choose = (engine: (typeof SEARCH_ENGINES)[number]["id"]) => {
    setOpen(false);
    void useBrowserStore.getState().setSearchEngine(engine);
  };

  return (
    <div className="browser-search-engine" ref={rootRef}>
      <button
        type="button"
        className={`browser-icon-btn browser-search-engine-trigger${open ? " is-active" : ""}`}
        aria-label={triggerLabel}
        title={triggerLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Search size={14} aria-hidden="true" />
        <span className="browser-search-engine-label">{engineName}</span>
        <ChevronDown size={12} aria-hidden="true" />
      </button>
      {open && (
        <div
          className="browser-search-engine-menu"
          role="menu"
          aria-label={t("browser.searchEngineMenuAria")}
        >
          {SEARCH_ENGINES.map((engine) => {
            const selected = engine.id === searchEngine;
            return (
              <button
                key={engine.id}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                className={`browser-search-engine-item${selected ? " is-selected" : ""}`}
                onClick={() => choose(engine.id)}
              >
                <span className="browser-search-engine-check" aria-hidden="true">
                  {selected && <Check size={14} />}
                </span>
                <span>{t(engine.labelKey)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}