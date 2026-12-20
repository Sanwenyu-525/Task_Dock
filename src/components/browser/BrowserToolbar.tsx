//! 浏览器工具栏：后退 / 前进 / 刷新或停止、地址栏、下载与开发者工具入口。

import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft, ArrowRight, Bookmark, Code2, Download, Globe, History, RotateCw, Search, Star, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { useWorkbenchPageActive } from "../../lib/windowHost";
import { registerOverlay } from "../../lib/overlayStack";
import {
  browserErrorMessage,
  useBrowserStore,
} from "./browserStore";
import { browserFocusHost } from "../../lib/browser";
import { navSaveTarget, navUpdateTarget, type NavTarget } from "../../lib/navigation";
import { useNavigationStore } from "../../store/useNavigationStore";
import BrowserBookmarksMenu from "./BrowserBookmarksMenu";
import BrowserHistoryMenu from "./BrowserHistoryMenu";
import BrowserZoomMenu from "./BrowserZoomMenu";
import BrowserSearchEngineMenu from "./BrowserSearchEngineMenu";
import { buildAddressSuggestions, type AddressSuggestion } from "./addressSuggestions";
import { searchEngineLabelKey } from "./searchEngines";

function findTargetByUrl(targets: NavTarget[], url: string | null): NavTarget | undefined {
  if (!url) return undefined;
  let normalized: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    normalized = parsed.toString();
  } catch {
    return undefined;
  }
  return targets.find((target) => {
    if (target.target_type !== "url" || target.hidden) return false;
    try {
      return new URL(target.url).toString() === normalized;
    } catch {
      return target.url.trim() === url.trim();
    }
  });
}

export interface BrowserToolbarProps {
  downloadsOpen: boolean;
  onToggleDownloads: () => void;
}

export default function BrowserToolbar({ downloadsOpen, onToggleDownloads }: BrowserToolbarProps) {
  const { t } = useLocale();
  const tabs = useBrowserStore((s) => s.tabs);
  const activeId = useBrowserStore((s) => s.activeId);
  const downloads = useBrowserStore((s) => s.downloads);
  const history = useBrowserStore((s) => s.history);
  const activeTab = tabs.find((tab) => tab.id === activeId) ?? null;
  const focusAddressRequest = useBrowserStore((s) => s.focusAddressRequest);
  const searchEngine = useBrowserStore((s) => s.searchEngine);
  const searchEngineName = t(searchEngineLabelKey(searchEngine));
  const pageActive = useWorkbenchPageActive();
  const visible = pageActive !== false;
  const isBlankTab = activeTab !== null && !activeTab.url;
  const targets = useNavigationStore((s) => s.targets);
  const [draft, setDraft] = useState(activeTab?.url ?? "");
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const addressRef = useRef<HTMLDivElement>(null);
  const suggestions = useMemo(
    () => buildAddressSuggestions(draft, tabs, targets, activeId, history),
    [draft, tabs, targets, activeId, history],
  );
  const showSuggestions = suggestOpen && visible && suggestions.length > 0;

  // 标签切换或页面跳转（含重定向）后同步地址栏；不在用户输入过程中覆盖。
  useEffect(() => {
    setDraft(activeTab?.url ?? "");
    setSuggestOpen(false);
    setHighlightIndex(-1);
  }, [activeId, activeTab?.url]);

  // 建议下拉会覆盖内容区，而原生子 WebView 始终在 HTML 之上：
  // 打开期间注册 `overlayStack`（menu 层），由 `BrowserPanel` 隐藏子 WebView。
  useEffect(() => {
    if (!showSuggestions) return;
    const close = () => {
      setSuggestOpen(false);
      setHighlightIndex(-1);
    };
    const release = registerOverlay({
      kind: "menu",
      onEscape: close,
      root: addressRef.current,
    });
    const onPointerDown = (event: PointerEvent) => {
      if (addressRef.current && !addressRef.current.contains(event.target as Node)) close();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      release();
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [showSuggestions]);

  // 离开浏览器模块时收起建议，返回后不自动弹出。
  useEffect(() => {
    if (!visible) {
      setSuggestOpen(false);
      setHighlightIndex(-1);
    }
  }, [visible]);

  // 空白新标签页只保留地址栏这一个输入框：新建/切换到空白标签时自动聚焦。
  useEffect(() => {
    if (!visible || !isBlankTab) return;
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [visible, activeId, isBlankTab]);

  // Ctrl+L / Alt+D：把键盘焦点从子 WebView 交还宿主主 WebView，再聚焦并全选地址栏。
  const handledFocusRequest = useRef(0);
  useEffect(() => {
    if (!visible) return;
    if (focusAddressRequest === handledFocusRequest.current) return;
    handledFocusRequest.current = focusAddressRequest;
    void browserFocusHost().catch(() => undefined);
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
      setSuggestOpen(false);
      setHighlightIndex(-1);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAddressRequest, visible]);

  const navigateTo = async (raw: string) => {
    const value = raw.trim();
    if (!value) return;
    setSuggestOpen(false);
    setHighlightIndex(-1);
    try {
      await useBrowserStore.getState().submitNavigation(value);
      inputRef.current?.blur();
    } catch (error) {
      useBrowserStore.getState().setNotice(browserErrorMessage(error));
    }
  };

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    void navigateTo(draft);
  };

  const pickSuggestion = (suggestion: AddressSuggestion) => {
    setDraft(suggestion.input);
    void navigateTo(suggestion.input);
  };

  const onAddressChange = (value: string) => {
    setDraft(value);
    setSuggestOpen(value.trim().length > 0);
    setHighlightIndex(-1);
  };

  const onAddressKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      if (suggestions.length === 0) return;
      event.preventDefault();
      if (!showSuggestions) {
        setSuggestOpen(true);
        setHighlightIndex(0);
      } else {
        setHighlightIndex((index) => (index + 1) % suggestions.length);
      }
    } else if (event.key === "ArrowUp") {
      if (!showSuggestions) return;
      event.preventDefault();
      setHighlightIndex((index) => (index <= 0 ? suggestions.length - 1 : index - 1));
    } else if (event.key === "Enter") {
      if (showSuggestions && highlightIndex >= 0 && suggestions[highlightIndex]) {
        event.preventDefault();
        pickSuggestion(suggestions[highlightIndex]!);
      }
    } else if (event.key === "Escape") {
      if (showSuggestions) {
        event.preventDefault();
        event.stopPropagation();
        setSuggestOpen(false);
        setHighlightIndex(-1);
      }
    } else if (event.key === "Tab") {
      setSuggestOpen(false);
      setHighlightIndex(-1);
    }
  };

  const hasWebview = activeTab?.hasWebview === true;
  const pendingDownloads = downloads.filter((record) => record.state === "requested").length;
  const matchedTarget = findTargetByUrl(targets, activeTab?.url ?? null);
  const isFavorited = matchedTarget?.favorite === true;

  const toggleFavorite = async () => {
    if (!activeTab?.url || favoriteBusy) return;
    setFavoriteBusy(true);
    try {
      if (matchedTarget) {
        await navUpdateTarget(matchedTarget.id, { favorite: !matchedTarget.favorite });
      } else {
        const displayName = (activeTab.title.trim() || activeTab.url).slice(0, 120);
        const saved = await navSaveTarget({
          target_type: "url",
          display_name: displayName,
          url: activeTab.url,
          overwrite_name: true,
        });
        await navUpdateTarget(saved.id, { favorite: true });
      }
      await useNavigationStore.getState().loadTargets(true);
    } catch (error) {
      useBrowserStore.getState().setNotice(browserErrorMessage(error));
    } finally {
      setFavoriteBusy(false);
    }
  };

  const openDevtools = async () => {
    if (!activeTab || !hasWebview) return;
    await useBrowserStore.getState().openDevtools();
  };

  return (
    <div className="browser-toolbar">
      <div className="browser-nav-buttons">
        <button
          type="button"
          className="browser-icon-btn"
          aria-label={t("browser.back")}
          title={t("browser.back")}
          disabled={!hasWebview || !activeTab?.canGoBack}
          onClick={() => void useBrowserStore.getState().back()}
        >
          <ArrowLeft size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="browser-icon-btn"
          aria-label={t("browser.forward")}
          title={t("browser.forward")}
          disabled={!hasWebview || !activeTab?.canGoForward}
          onClick={() => void useBrowserStore.getState().forward()}
        >
          <ArrowRight size={16} aria-hidden="true" />
        </button>
        {activeTab?.loading ? (
          <button
            type="button"
            className="browser-icon-btn"
            aria-label={t("browser.stop")}
            title={t("browser.stop")}
            onClick={() => void useBrowserStore.getState().stop()}
          >
            <X size={16} aria-hidden="true" />
          </button>
        ) : (
          <button
            type="button"
            className="browser-icon-btn"
            aria-label={t("browser.reload")}
            title={t("browser.reload")}
            disabled={!hasWebview}
            onClick={() => void useBrowserStore.getState().reload()}
          >
            <RotateCw size={15} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="browser-address-wrap" ref={addressRef}>
        <form className="browser-address-form" onSubmit={submit}>
          <input
            ref={inputRef}
            className="browser-address-input"
            type="text"
            role="combobox"
            value={draft}
            placeholder={t("browser.addressPlaceholder")}
            aria-label={t("browser.addressAria")}
            aria-expanded={showSuggestions}
            aria-controls="browser-address-suggestions"
            aria-autocomplete="list"
            aria-activedescendant={
              showSuggestions && highlightIndex >= 0
                ? `browser-address-option-${highlightIndex}`
                : undefined
            }
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => onAddressChange(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
            onKeyDown={onAddressKeyDown}
          />
        </form>
        {showSuggestions && (
          <ul
            id="browser-address-suggestions"
            className="browser-address-suggestions"
            role="listbox"
            aria-label={t("browser.addressSuggestionsAria")}
          >
            {suggestions.map((suggestion, index) => {
              const highlighted = index === highlightIndex;
              const title =
                suggestion.kind === "search"
                  ? t("browser.addressSearchFor", { query: suggestion.title })
                  : suggestion.title;
              const subtitle =
                suggestion.kind === "search"
                  ? t("browser.addressSearchWith", { engine: searchEngineName })
                  : suggestion.subtitle;
              return (
                <li
                  key={suggestion.id}
                  id={`browser-address-option-${index}`}
                  role="option"
                  aria-selected={highlighted}
                  className={`browser-address-suggestion${highlighted ? " is-highlighted" : ""}`}
                  onMouseDown={(event) => event.preventDefault()}
                  onMouseEnter={() => setHighlightIndex(index)}
                  onClick={() => pickSuggestion(suggestion)}
                >
                  <span className="browser-address-suggestion-icon" aria-hidden="true">
                    {suggestion.kind === "search" ? (
                      <Search size={14} />
                    ) : suggestion.kind === "tab" ? (
                      <Globe size={14} />
                    ) : suggestion.kind === "history" ? (
                      <History size={14} />
                    ) : (
                      <Bookmark size={14} />
                    )}
                  </span>
                  <span className="browser-address-suggestion-text">
                    <span className="browser-address-suggestion-title">{title}</span>
                    <span className="browser-address-suggestion-subtitle">{subtitle}</span>
                  </span>
                  {suggestion.kind !== "search" && (
                    <span className="browser-address-suggestion-kind">
                      {suggestion.kind === "tab"
                        ? t("browser.addressKindTab")
                        : suggestion.kind === "history"
                          ? t("browser.addressKindHistory")
                          : t("browser.addressKindBookmark")}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="browser-toolbar-actions">
        <BrowserSearchEngineMenu />
        <BrowserZoomMenu />
        <button
          type="button"
          className={`browser-icon-btn${isFavorited ? " is-active" : ""}`}
          aria-label={isFavorited ? t("browser.unfavorite") : t("browser.favorite")}
          aria-pressed={isFavorited}
          title={isFavorited ? t("browser.unfavorite") : t("browser.favorite")}
          disabled={!activeTab?.url || favoriteBusy}
          onClick={() => void toggleFavorite()}
        >
          <Star size={15} aria-hidden="true" fill={isFavorited ? "currentColor" : "none"} />
        </button>
        <BrowserBookmarksMenu />
        <BrowserHistoryMenu />
        <button
          type="button"
          className={`browser-icon-btn${downloadsOpen ? " is-active" : ""}`}
          aria-label={t("browser.downloads")}
          aria-pressed={downloadsOpen}
          title={t("browser.downloads")}
          onClick={onToggleDownloads}
        >
          <Download size={15} aria-hidden="true" />
          {pendingDownloads > 0 && (
            <span className="browser-icon-badge" aria-hidden="true">
              {pendingDownloads}
            </span>
          )}
        </button>
        <button
          type="button"
          className="browser-icon-btn"
          aria-label={t("browser.devtools")}
          title={t("browser.devtools")}
          disabled={!hasWebview}
          onClick={() => void openDevtools()}
        >
          <Code2 size={15} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}