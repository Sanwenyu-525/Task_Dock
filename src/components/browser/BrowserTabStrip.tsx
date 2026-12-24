//! 浏览器标签栏：新建 / 切换 / 关闭 / 拖拽排序标签，显示加载、音频与静音状态、站点图标与标题；
//! 标签组（v24）：标签可归入彩色标签组，组头可展开/收起，右键菜单管理分组、重命名、颜色与关闭；
//! 标签右键菜单（重新加载、静音/取消静音、复制网址、加入/移出标签组、关闭其他/右侧标签、重新打开关闭的标签）。

import {
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { Plus, Volume2, VolumeX, X } from "lucide-react";
import { useLocale } from "../../hooks/useLocale";
import { registerOverlay } from "../../lib/overlayStack";
import type { BrowserTabGroup, BrowserTabGroupColor } from "../../lib/browser";
import { hostHintOf, useBrowserStore, type BrowserTab } from "./browserStore";
import {
  buildStripItems,
  MAX_TAB_GROUPS,
  normalizeTabGroupName,
  TAB_GROUP_COLORS,
} from "./tabGroups";
import BrowserTabIcon from "./BrowserTabIcon";

type TabMenuState =
  | { kind: "tab"; tabId: string; x: number; y: number }
  | { kind: "group"; groupId: string; x: number; y: number };

const TAB_GROUP_COLOR_LABEL_KEYS = {
  grey: "browser.tabGroupColorGrey",
  blue: "browser.tabGroupColorBlue",
  red: "browser.tabGroupColorRed",
  yellow: "browser.tabGroupColorYellow",
  green: "browser.tabGroupColorGreen",
  pink: "browser.tabGroupColorPink",
  purple: "browser.tabGroupColorPurple",
  cyan: "browser.tabGroupColorCyan",
  orange: "browser.tabGroupColorOrange",
} as const satisfies Record<BrowserTabGroupColor, string>;

/** 组头内联重命名：Enter/失焦提交，Esc 取消；只提交一次，避免提交后失焦重复触发。 */
function GroupRenameInput({
  groupId,
  initialName,
  ariaLabel,
  onDone,
}: {
  groupId: string;
  initialName: string;
  ariaLabel: string;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(initialName);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, []);

  const commit = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    const next = normalizeTabGroupName(draft);
    if (next) useBrowserStore.getState().renameTabGroup(groupId, next);
    onDone();
  };

  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDone();
  };

  return (
    <input
      ref={inputRef}
      type="text"
      className="browser-tabgroup-rename"
      value={draft}
      aria-label={ariaLabel}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
      onBlur={commit}
    />
  );
}

export default function BrowserTabStrip() {
  const { t } = useLocale();
  const tabs = useBrowserStore((s) => s.tabs);
  const groups = useBrowserStore((s) => s.groups);
  const activeId = useBrowserStore((s) => s.activeId);
  const canReopenClosedTab = useBrowserStore((s) => s.closedTabs.length > 0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropTargetId, setDropTargetId] = useState<string | null>(null);
  const [menu, setMenu] = useState<TabMenuState | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);

  // 标签较多产生横向滚动时，保证活动标签（或折叠态活动组头）始终滚入可见区域。
  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const activeEl =
      container.querySelector<HTMLElement>(".browser-tab.is-active") ??
      container.querySelector<HTMLElement>(".browser-tabgroup.is-active .browser-tabgroup-head");
    if (activeEl && typeof activeEl.scrollIntoView === "function") {
      activeEl.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }, [activeId, tabs.length, groups]);

  // 正在重命名的组被关闭/取消编组后退出编辑态。
  useEffect(() => {
    if (renamingGroupId && !groups.some((group) => group.id === renamingGroupId)) {
      setRenamingGroupId(null);
    }
  }, [groups, renamingGroupId]);

  const menuTab = menu?.kind === "tab" ? tabs.find((tab) => tab.id === menu.tabId) ?? null : null;
  const menuGroup =
    menu?.kind === "group" ? groups.find((group) => group.id === menu.groupId) ?? null : null;
  const menuOpen = Boolean(menuTab || menuGroup);

  // 右键菜单打开期间注册全局弹层（隐藏原生子 WebView），外部点击/Esc 关闭。
  useEffect(() => {
    if (!menu || !menuOpen) return;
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
  }, [menu, menuOpen]);

  // 菜单指向的标签/组已不存在（关闭/取消编组等）时自动收起菜单。
  useEffect(() => {
    if (menu && !menuOpen) setMenu(null);
  }, [menu, menuOpen]);

  const menuTabIndex = menuTab ? tabs.findIndex((tab) => tab.id === menuTab.id) : -1;
  const menuTabGroup = menuTab?.groupId
    ? groups.find((group) => group.id === menuTab.groupId) ?? null
    : null;

  const stripItems = buildStripItems(tabs, groups, activeId);

  const menuPosition = (clientX: number, clientY: number, estimatedHeight: number) => {
    const width = typeof window !== "undefined" ? window.innerWidth : 1024;
    const height = typeof window !== "undefined" ? window.innerHeight : 768;
    return {
      x: Math.max(8, Math.min(clientX, width - 220)),
      y: Math.max(8, Math.min(clientY, height - estimatedHeight)),
    };
  };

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
    // v24 拖拽只在同组内或散标签之间生效，跨组/跨边界不显示落点。
    const source = tabs.find((tab) => tab.id === draggingId);
    const target = tabs.find((tab) => tab.id === tabId);
    if (!source || !target || source.groupId !== target.groupId) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    if (dropTargetId !== tabId) setDropTargetId(tabId);
  };

  const onTabDrop = (event: DragEvent<HTMLDivElement>, tabId: string) => {
    event.preventDefault();
    const sourceId = draggingId || event.dataTransfer?.getData("text/plain") || "";
    const source = tabs.find((tab) => tab.id === sourceId);
    const target = tabs.find((tab) => tab.id === tabId);
    if (source && target && source.id !== target.id && source.groupId === target.groupId) {
      useBrowserStore.getState().moveTab(source.id, target.id);
    }
    setDraggingId(null);
    setDropTargetId(null);
  };

  const openTabMenu = (event: ReactMouseEvent, tabId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ kind: "tab", tabId, ...menuPosition(event.clientX, event.clientY, 380) });
  };

  const openGroupMenu = (event: ReactMouseEvent, groupId: string) => {
    event.preventDefault();
    event.stopPropagation();
    setMenu({ kind: "group", groupId, ...menuPosition(event.clientX, event.clientY, 260) });
  };

  const copyTabUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      useBrowserStore.getState().setNotice(t("browser.copyFailed"));
    }
  };

  const renderTab = (tab: BrowserTab) => {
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
        onContextMenu={(event) => openTabMenu(event, tab.id)}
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
        {active && (
          <>
            <span
              className="browser-tab-shoulder browser-tab-shoulder-left"
              aria-hidden="true"
            />
            <span
              className="browser-tab-shoulder browser-tab-shoulder-right"
              aria-hidden="true"
            />
          </>
        )}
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
  };

  const renderGroupHead = (group: BrowserTabGroup, memberCount: number) => {
    if (renamingGroupId === group.id) {
      return (
        <GroupRenameInput
          key="rename"
          groupId={group.id}
          initialName={group.name}
          ariaLabel={t("browser.tabGroupRenameAria", { name: group.name })}
          onDone={() => setRenamingGroupId(null)}
        />
      );
    }
    const headAria = t("browser.tabGroupHeadAria", { name: group.name, count: memberCount });
    return (
      <button
        key="head"
        type="button"
        className="browser-tabgroup-head"
        aria-expanded={!group.collapsed}
        aria-label={headAria}
        title={headAria}
        onClick={() => useBrowserStore.getState().toggleTabGroupCollapsed(group.id)}
        onContextMenu={(event) => openGroupMenu(event, group.id)}
        onDoubleClick={(event) => event.stopPropagation()}
      >
        <span className="browser-tabgroup-dot" aria-hidden="true" />
        <span className="browser-tabgroup-name">{group.name}</span>
        {group.collapsed && (
          <span className="browser-tabgroup-count" aria-hidden="true">
            {memberCount}
          </span>
        )}
      </button>
    );
  };

  return (
    <div
      className="browser-tabstrip"
      role="tablist"
      aria-label={t("browser.tabsAria")}
      onDoubleClick={(event) => {
        // 双击标签栏空白处新建标签页（与常见浏览器一致）。
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(
            ".browser-tab, .browser-tab-new, .browser-tab-menu, .browser-tabgroup, .browser-tabgroup-head, .browser-tabgroup-rename",
          )
        ) {
          return;
        }
        useBrowserStore.getState().newTab();
      }}
    >
      <div className="browser-tabstrip-scroll" ref={scrollRef}>
        {stripItems.map((item) => {
          if (item.kind === "tab") return renderTab(item.tab);
          const { group, tabs: members, activeTabId } = item;
          return (
            <div
              key={`group-${group.id}`}
              className={`browser-tabgroup${group.collapsed ? " is-collapsed" : ""}${
                activeTabId ? " is-active" : ""
              }`}
              data-group-color={group.color}
              role="group"
              aria-label={group.name}
            >
              {renderGroupHead(group, members.length)}
              {!group.collapsed && (
                <div className="browser-tabgroup-tabs">{members.map((tab) => renderTab(tab))}</div>
              )}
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
          <div className="browser-tab-menu-sep" role="separator" />
          {menuTabGroup ? (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-menu-item"
              onClick={() => {
                setMenu(null);
                useBrowserStore.getState().removeTabFromGroup(menuTab.id);
              }}
            >
              {t("browser.tabGroupRemove", { name: menuTabGroup.name })}
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-menu-item"
              disabled={groups.length >= MAX_TAB_GROUPS}
              onClick={() => {
                setMenu(null);
                useBrowserStore.getState().createTabGroup(menuTab.id);
              }}
            >
              {t("browser.tabGroupAddNew")}
            </button>
          )}
          {groups
            .filter((group) => group.id !== menuTabGroup?.id)
            .map((group) => (
              <button
                key={group.id}
                type="button"
                role="menuitem"
                className="browser-tab-menu-item"
                onClick={() => {
                  setMenu(null);
                  useBrowserStore.getState().addTabToGroup(menuTab.id, group.id);
                }}
              >
                {t(menuTabGroup ? "browser.tabGroupMoveTo" : "browser.tabGroupAddTo", {
                  name: group.name,
                })}
              </button>
            ))}
          <div className="browser-tab-menu-sep" role="separator" />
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
            disabled={menuTabIndex < 0 || menuTabIndex >= tabs.length - 1}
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
      {menu && menuGroup && (
        <div
          ref={menuRef}
          className="browser-tab-menu"
          role="menu"
          aria-label={t("browser.tabGroupMenuAria")}
          style={{ left: menu.x, top: menu.y }}
        >
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            onClick={() => {
              setMenu(null);
              setRenamingGroupId(menuGroup.id);
            }}
          >
            {t("browser.tabGroupRename")}
          </button>
          <div className="browser-tab-menu-label">{t("browser.tabGroupColorAria")}</div>
          <div
            className="browser-tabgroup-swatches"
            role="group"
            aria-label={t("browser.tabGroupColorAria")}
          >
            {TAB_GROUP_COLORS.map((color) => {
              const label = t(TAB_GROUP_COLOR_LABEL_KEYS[color]);
              return (
                <button
                  key={color}
                  type="button"
                  role="menuitemradio"
                  aria-checked={menuGroup.color === color}
                  aria-label={label}
                  title={label}
                  data-group-color={color}
                  className="browser-tabgroup-swatch"
                  onClick={() => {
                    setMenu(null);
                    useBrowserStore.getState().setTabGroupColor(menuGroup.id, color);
                  }}
                />
              );
            })}
          </div>
          <div className="browser-tab-menu-sep" role="separator" />
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            onClick={() => {
              setMenu(null);
              useBrowserStore.getState().toggleTabGroupCollapsed(menuGroup.id);
            }}
          >
            {t(menuGroup.collapsed ? "browser.tabGroupExpand" : "browser.tabGroupCollapse")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            onClick={() => {
              setMenu(null);
              useBrowserStore.getState().ungroupTabGroup(menuGroup.id);
            }}
          >
            {t("browser.tabGroupUngroup")}
          </button>
          <button
            type="button"
            role="menuitem"
            className="browser-tab-menu-item"
            onClick={() => {
              setMenu(null);
              void useBrowserStore.getState().closeTabGroup(menuGroup.id);
            }}
          >
            {t("browser.tabGroupClose")}
          </button>
        </div>
      )}
    </div>
  );
}