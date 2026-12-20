//! 浏览器标签栏：新建 / 切换 / 关闭 / 拖拽排序标签，显示加载、音频与静音状态、站点图标与标题；
//! 右键菜单（重新加载、静音/取消静音、复制网址、关闭其他/右侧标签、重新打开关闭的标签）。

import { useEffect, useRef, useState, type DragEvent, type MouseEvent as ReactMouseEvent } from "react";
import { Plus, Volume2, VolumeX, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import { hostHintOf, useBrowserStore } from "./browserStore";
import BrowserTabIcon from "./BrowserTabIcon";

interface TabMenuState {
  tabId: string;
  x: number;
  y: number;
}

export default function BrowserTabStrip() {
  const { t } = useLocale();
  const tabs = useBrowserStore((s) => s.tabs);
  const activeId = useBrowserStore((s) => s.activeId);
  const canReopenClosedTab = useBrowserStore((s) => s.closedTabs.length > 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [menu, setMenu] = useState<TabMenuState | null>(null);

  // 标签较多产生横向滚动时，保证活动标签始终滚入可见区域。
  useEffect(() => {
    const activeTabEl = scrollRef.current?.querySelector<HTMLElement>(
      ".browser-tab.is-active",
    );
    if (activeTabEl && typeof activeTabEl.scrollIntoView === "function") {
      activeTabEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeId, tabs.length]);

  // 右键菜单打开期间注册全局弹层（隐藏原生子 WebView），外部点击/Esc 关闭。
  useEffect(() => {
    if (!menu) return;
    const release = registerOverlay({
      kind: "menu",
      onEscape: () => setMenu(null),
      root: menuRef.current,
    });
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenu(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      release();
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [menu]);

  const menuTab = menu ? tabs.find((tab) => tab.id === menu.tabId) ?? null : null;
  const menuIndex = menu ? tabs.findIndex((tab) => tab.id === menu.tabId) : -1;

  const onTabDragStart = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    setMenu(null);
    setDraggingId(tabId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", tabId);
    }
  };

  const onTabDragOver = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    if (!draggingId || draggingId === tabId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    if (dropTargetId !== tabId) setDropTargetId(tabId);
  };

  const onTabDrop = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    event.preventDefault();
    const sourceId = draggingId || event.dataTransfer?.getData("text/plain") || "";
    if (sourceId && sourceId !== tabId) {
      useBrowserStore.getState().moveTab(sourceId, tabId);
    }
    setDraggingId(null);
    setDropTargetId(null);
  };

  const openContextMenu = (event: ReactMouseEvent, tabId: string) => {
    event.preventDefault();
    event.stopPropagation();
    const width = typeof window !== "undefined" ? window.innerWidth : 1024;
    const height = typeof window !== "undefined" ? window.innerHeight : 768;
    setMenu({
      tabId,
      x: Math.max(8, Math.min(event.clientX, width - 200)),
      y: Math.max(8, Math.min(event.clientY, height - 256)),
    });
  };

  const copyTabUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      useBrowserStore.getState().setNotice(t("browser.copyFailed"));
    }
  };

  return (
    <div
      className="browser-tabstrip"
      role="tablist"
      aria-label={t("browser.tabsAria")}
      onDoubleClick={(event) => {
        // 双击标签栏空白处新建标签页（与常见浏览器一致）。
        const target = event.target as HTMLElement | null;
        if (target?.closest(".browser-tab, .browser-tab-new, .browser-tab-menu")) return;
        useBrowserStore.getState().newTab();
      }}
    >
      <div className="browser-tabstrip-scroll" ref={scrollRef}>
        {tabs.map((tab) => {
          const active = tab.id === activeId;
          const title = tab.title.trim() || (tab.url ? hostHintOf(tab.url) : t("browser.newTab"));
          return (
            <div
              key={tab.id}
              role="tab"
              aria-selected={active}
              tabIndex={active ? 0 : -1}
              draggable
              className={`browser-tab${active ? " is-active" : ""}${
                draggingId === tab.id ? " is-dragging" : ""
              }${dropTargetId === tab.id ? " is-drop-target" : ""}`}
              title={tab.url ?? title}
              onClick={() => useBrowserStore.getState().activateTab(tab.id)}
              onContextMenu={(event) => openContextMenu(event, tab.id)}
              onDragStart={(event) => onTabDragStart(event, tab.id)}
              onDragOver={(event) => onTabDragOver(event, tab.id)}
              onDragLeave={() => {
                if (dropTargetId === tab.id) setDropTargetId(null);
              }}
              onDrop={(event) => onTabDrop(event, tab.id)}
              onDragEnd={() => {
                setDraggingId(null);
                setDropTargetId(null);
              }}
              onAuxClick={(event) => {
                if (event.button === 1) {
                  event.preventDefault();
                  void useBrowserStore.getState().closeTab(tab.id);
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  useBrowserStore.getState().activateTab(tab.id);
                }
              }}
            >
              {tab.playingAudio || tab.muted ? (
                <button
                  type="button"
                  className={`browser-tab-audio${tab.muted ? " is-muted" : ""}`}
                  aria-label={t(tab.muted ? "browser.unmuteTabNamed" : "browser.muteTabNamed", {
                    title,
                  })}
                  title={t(tab.muted ? "browser.unmuteTabNamed" : "browser.muteTabNamed", {
                    title,
                  })}
                  tabIndex={active ? 0 : -1}
                  onClick={(event) => {
                    event.stopPropagation();
                    void useBrowserStore.getState().toggleTabMuted(tab.id);
                  }}
                >
                  {tab.muted ? (
                    <VolumeX size={15} aria-hidden="true" />
                  ) : (
                    <Volume2 size={15} aria-hidden="true" />
                  )}
                </button>
              ) : (
                <span className="browser-tab-icon" aria-hidden="true">
                  <BrowserTabIcon tab={tab} />
                </span>
              )}
              <span className="browser-tab-title">{title}</span>
              <button
                type="button"
                className="browser-tab-close"
                aria-label={t("browser.closeTabNamed", { title })}
                title={t("browser.closeTab")}
                tabIndex={active ? 0 : -1}
                onClick={(event) => {
                  event.stopPropagation();
                  void useBrowserStore.getState().closeTab(tab.id);
                }}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="browser-icon-btn browser-tab-new"
        aria-label={t("browser.newTabButton")}
        title={t("browser.newTabButton")}
        onClick={() => useBrowserStore.getState().newTab()}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
      <div className="browser-tabstrip-fill" aria-hidden="true" />
      {menu && menuTab && (
        <div
          ref={menuRef}
          className="browser-tab-menu"
          role="menu"
          aria-label={t("browser.tabMenuAria")}
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            disabled={!menuTab.hasWebview}
            onClick={() => {
              setMenu(null);
              void useBrowserStore.getState().reloadTab(menuTab.id);
            }}
          >
            {t("browser.tabReload")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            disabled={!menuTab.url}
            onClick={() => {
              setMenu(null);
              void useBrowserStore.getState().toggleTabMuted(menuTab.id);
            }}
          >
            {t(menuTab.muted ? "browser.unmuteTab" : "browser.muteTab")}
          </button>
          {menuTab.url && (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-menu-item"
              onClick={() => {
                const url = menuTab.url!;
                setMenu(null);
                void copyTabUrl(url);
              }}
            >
              {t("browser.tabCopyUrl")}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            disabled={tabs.length <= 1}
            onClick={() => {
              setMenu(null);
              void useBrowserStore.getState().closeOtherTabs(menuTab.id);
            }}
          >
            {t("browser.tabCloseOthers")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            disabled={menuIndex < 0 || menuIndex >= tabs.length - 1}
            onClick={() => {
              setMenu(null);
              void useBrowserStore.getState().closeTabsToRight(menuTab.id);
            }}
          >
            {t("browser.tabCloseRight")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            disabled={!canReopenClosedTab}
            onClick={() => {
              setMenu(null);
              useBrowserStore.getState().reopenClosedTab();
            }}
          >
            {t("browser.tabReopenClosed")}
          </button>
        </div>
      )}
    </div>
  );
}