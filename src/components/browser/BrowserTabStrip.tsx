//! 浏览器标签栏：新建 / 切换 / 关闭 / 拖拽排序标签，显示加载、音频与静音状态、站点图标与标题；
//! 标签组（v24）：标签可归入彩色标签组，组头可展开/收起，右键菜单管理分组、重命名、颜色与关闭；
//! 标签右键菜单（重新加载、静音/取消静音、复制网址、加入/移出标签组、关闭其他/右侧标签、重新打开关闭的标签）。

import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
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

/**
 * 标签拖拽采用指针手势（pointerdown → 越过阈值算拖拽 → pointerup 提交），不用 HTML5 DnD：
 * Windows WebView2 的原生 OLE 拖拽会吃掉 dragstart 之后的指针时序、dataTransfer 不稳定
 * （见 docs/DRAG_INPUT.md §15.1），真机上表现为标签按住拖不动。
 *
 * 手感采用原型 B 方案「弹簧磁吸」：浮影以阻尼插值追随指针，原位留下占位槽；指针越过
 * 邻位中线即实时换位（邻位弹簧让位），松手后浮影回弹落位；Esc / 指针取消 / 窗口失焦
 * 回退到拖拽起始顺序。
 */
const TAB_DRAG_THRESHOLD = 5;
/** 拖拽松手后补发的 click 抑制窗口（ms）。 */
const TAB_DRAG_CLICK_SUPPRESS_MS = 200;

/** B 方案「弹簧磁吸」手感参数（对齐原型 prototypes/browser-tab-drag/index.html 的 spring 配置）。 */
const SPRING = {
  /** 浮影每帧追随指针的插值系数（随帧时长归一化）；<1 形成轻微延迟磁吸感。 */
  lerp: 0.34,
  /** 最大倾斜角（度），按横向速度限速。 */
  tiltMax: 2.2,
  /** 浮影相对原标签的缩放。 */
  ghostScale: 1.045,
  /** 落位吸附动画时长（ms）与过冲缓动。 */
  settleMs: 260,
  settleEase: "cubic-bezier(0.34, 1.56, 0.64, 1)",
  /** 邻位换位 FLIP 动画时长（ms）与弹簧缓动（轻微过冲）。 */
  flipMs: 420,
  flipEase: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

interface TabDragSession {
  pointerId: number;
  sourceId: string;
  startX: number;
  startY: number;
  active: boolean;
  /** 拖拽起始在扁平标签数组中的下标，取消拖拽时回退到此位置。 */
  originIndex: number;
  offsetX: number;
  offsetY: number;
  w: number;
  h: number;
  gx: number;
  gy: number;
  tilt: number;
  vx: number;
  lastPointerX: number;
  lastPointerY: number;
  lastT: number;
  ghost: HTMLElement | null;
  rafId: number;
}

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
  const [landingId, setLandingId] = useState<string | null>(null);
  const sessionRef = useRef<TabDragSession | null>(null);
  const tabDragCleanupRef = useRef<(() => void) | null>(null);
  const suppressClickUntilRef = useRef(0);
  const landingClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [menu, setMenu] = useState<TabMenuState | null>(null);
  const [renamingGroupId, setRenamingGroupId] = useState<string | null>(null);

  // 卸载时移除可能还在监听的拖拽会话（正常情况下 pointerup/Esc 已清理）。
  useEffect(
    () => () => {
      tabDragCleanupRef.current?.();
      tabDragCleanupRef.current = null;
      if (landingClearTimerRef.current) clearTimeout(landingClearTimerRef.current);
      document.body.classList.remove("browser-tab-dragging", "is-tabbing");
      sessionRef.current?.ghost?.remove();
      sessionRef.current = null;
    },
    [],
  );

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

  const clampDrag = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

  const queryTabEls = (): HTMLElement[] =>
    Array.from(scrollRef.current?.querySelectorAll<HTMLElement>("[data-browser-tab-id]") ?? []);

  const tabElementById = (id: string): HTMLElement | null =>
    scrollRef.current?.querySelector<HTMLElement>(`[data-browser-tab-id="${CSS.escape(id)}"]`) ?? null;

  const resetTabDrag = () => {
    tabDragCleanupRef.current?.();
    tabDragCleanupRef.current = null;
    const session = sessionRef.current;
    if (session?.rafId) cancelAnimationFrame(session.rafId);
    session?.ghost?.remove();
    sessionRef.current = null;
    setDraggingId(null);
    document.body.classList.remove("browser-tab-dragging", "is-tabbing");
  };

  const renderGhost = (d: TabDragSession) => {
    if (!d.ghost) return;
    d.ghost.style.transform =
      `translate3d(${d.gx.toFixed(2)}px, ${d.gy.toFixed(2)}px, 0) ` +
      `rotate(${d.tilt.toFixed(2)}deg) scale(${SPRING.ghostScale})`;
  };

  /** 换位前快照各标签矩形；换位后按首末位置差做弹簧 FLIP 让位动画。 */
  const snapshotTabRects = (): Map<Element, DOMRect> => {
    const map = new Map<Element, DOMRect>();
    for (const el of queryTabEls()) map.set(el, el.getBoundingClientRect());
    return map;
  };

  const flipFrom = (firstMap: Map<Element, DOMRect>) => {
    requestAnimationFrame(() => {
      for (const el of queryTabEls()) {
        const first = firstMap.get(el);
        if (!first) continue;
        const last = el.getBoundingClientRect();
        const dx = first.left - last.left;
        if (Math.abs(dx) > 0.5 && typeof el.animate === "function") {
          el.animate(
            [{ transform: `translateX(${dx}px)` }, { transform: "translateX(0)" }],
            { duration: SPRING.flipMs, easing: SPRING.flipEase },
          );
        }
      }
    });
  };

  /** 浮影中线越过邻位中线即实时换位；仅同组内 / 散标签之间生效（与 moveTab 同一最小边界）。 */
  const maybeReorder = (d: TabDragSession) => {
    const els = queryTabEls();
    const from = els.findIndex((el) => el.dataset.browserTabId === d.sourceId);
    if (from < 0) return;
    const center = d.gx + d.w / 2;
    const tryMove = (neighborEl: HTMLElement, neighborIndex: number) => {
      const neighborId = neighborEl.dataset.browserTabId;
      if (!neighborId) return;
      const live = useBrowserStore.getState();
      const source = live.tabs.find((tab) => tab.id === d.sourceId);
      const target = live.tabs.find((tab) => tab.id === neighborId);
      if (!source || !target || (source.groupId ?? null) !== (target.groupId ?? null)) return;
      const firstMap = snapshotTabRects();
      live.moveTabAtIndex(d.sourceId, neighborIndex);
      flipFrom(firstMap);
    };
    if (from > 0) {
      const prev = els[from - 1]!;
      const rect = prev.getBoundingClientRect();
      if (center < rect.left + rect.width / 2) {
        tryMove(prev, from - 1);
        return;
      }
    }
    if (from < els.length - 1) {
      const next = els[from + 1]!;
      const rect = next.getBoundingClientRect();
      if (center > rect.left + rect.width / 2) tryMove(next, from + 1);
    }
  };

  const tick = (now: number) => {
    const d = sessionRef.current;
    if (!d || !d.active) return;
    const targetX = d.lastPointerX - d.offsetX;
    const targetY = d.lastPointerY - d.offsetY;
    const dt = clampDrag(now - (d.lastT || now), 8, 48);
    d.lastT = now;
    const prevX = d.gx;
    const k = 1 - Math.pow(1 - SPRING.lerp, dt / 16.67);
    d.gx += (targetX - d.gx) * k;
    d.gy += (targetY - d.gy) * k;
    const frameDx = d.gx - prevX;
    d.vx = d.vx * 0.72 + frameDx * 0.28;
    const tiltTarget = clampDrag(d.vx * 0.38, -SPRING.tiltMax, SPRING.tiltMax);
    d.tilt += (tiltTarget - d.tilt) * 0.2;
    renderGhost(d);
    maybeReorder(d);
    d.rafId = requestAnimationFrame(tick);
  };

  const beginDrag = (event: { clientX: number; clientY: number }, session: TabDragSession) => {
    const sourceEl = tabElementById(session.sourceId);
    if (!sourceEl) return;
    const rect = sourceEl.getBoundingClientRect();
    const live = useBrowserStore.getState();
    session.active = true;
    session.originIndex = live.tabs.findIndex((tab) => tab.id === session.sourceId);
    if (!session.w || !session.h) {
      session.offsetX = event.clientX - rect.left;
      session.offsetY = event.clientY - rect.top;
      session.w = rect.width;
      session.h = rect.height;
    }
    session.gx = rect.left;
    session.gy = rect.top;
    session.lastPointerX = event.clientX;
    session.lastPointerY = event.clientY;
    session.lastT = performance.now();
    setMenu(null);
    setDraggingId(session.sourceId);
    document.body.classList.add("browser-tab-dragging", "is-tabbing");

    const ghost = sourceEl.cloneNode(true) as HTMLElement;
    ghost.classList.add("drag-ghost");
    ghost.removeAttribute("role");
    ghost.removeAttribute("aria-selected");
    ghost.removeAttribute("tabindex");
    ghost.removeAttribute("title");
    ghost.removeAttribute("data-browser-tab-id");
    ghost.setAttribute("aria-hidden", "true");
    const ghostClose = ghost.querySelector<HTMLElement>(".browser-tab-close");
    if (ghostClose) {
      ghostClose.setAttribute("tabindex", "-1");
      ghostClose.removeAttribute("aria-label");
      ghostClose.removeAttribute("title");
    }
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    document.body.appendChild(ghost);
    session.ghost = ghost;
    renderGhost(session);
    session.rafId = requestAnimationFrame(tick);
  };

  const finishDrag = (session: TabDragSession) => {
    if (session.rafId) cancelAnimationFrame(session.rafId);
    const wasActive = session.active;
    const ghost = session.ghost;
    const sourceEl = tabElementById(session.sourceId);
    tabDragCleanupRef.current?.();
    tabDragCleanupRef.current = null;
    sessionRef.current = null;
    document.body.classList.remove("browser-tab-dragging", "is-tabbing");
    setDraggingId(null);
    if (!wasActive) return;
    // 拖拽结束（含落回原位/取消）后窗口补发的 click 不能当成标签切换。
    suppressClickUntilRef.current = Date.now() + TAB_DRAG_CLICK_SUPPRESS_MS;
    if (!ghost || !sourceEl) {
      ghost?.remove();
      return;
    }
    const slot = sourceEl.getBoundingClientRect();
    const fromTransform =
      ghost.style.transform ||
      `translate3d(${session.gx.toFixed(2)}px, ${session.gy.toFixed(2)}px, 0) ` +
        `rotate(${session.tilt.toFixed(2)}deg) scale(${SPRING.ghostScale})`;
    const toTransform = `translate3d(${slot.left}px, ${slot.top}px, 0) rotate(0deg) scale(1)`;
    const settle =
      typeof ghost.animate === "function"
        ? ghost.animate(
            [{ transform: fromTransform }, { transform: toTransform }],
            { duration: SPRING.settleMs, easing: SPRING.settleEase, fill: "forwards" },
          )
        : null;
    const land = () => {
      ghost.remove();
      setLandingId(session.sourceId);
      if (landingClearTimerRef.current) clearTimeout(landingClearTimerRef.current);
      landingClearTimerRef.current = setTimeout(() => setLandingId(null), 520);
    };
    if (settle) settle.onfinish = land;
    else land();
  };

  const cancelDrag = (session: TabDragSession) => {
    if (session.rafId) cancelAnimationFrame(session.rafId);
    const wasActive = session.active;
    session.ghost?.remove();
    session.ghost = null;
    tabDragCleanupRef.current?.();
    tabDragCleanupRef.current = null;
    sessionRef.current = null;
    document.body.classList.remove("browser-tab-dragging", "is-tabbing");
    setDraggingId(null);
    if (!wasActive) return;
    suppressClickUntilRef.current = Date.now() + TAB_DRAG_CLICK_SUPPRESS_MS;
    const live = useBrowserStore.getState();
    const current = live.tabs.findIndex((tab) => tab.id === session.sourceId);
    if (current >= 0 && current !== session.originIndex) {
      live.moveTabAtIndex(session.sourceId, session.originIndex);
    }
  };

  const onTabPointerDown = (event: ReactPointerEvent<HTMLDivElement>, tabId: string) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    const target = event.target as HTMLElement | null;
    // 关闭/静音按钮保留自己的点击语义，不进入拖拽手势。
    if (target?.closest(".browser-tab-close, .browser-tab-audio")) return;
    resetTabDrag();
    const captureTarget = event.currentTarget;
    const session: TabDragSession = {
      pointerId: event.pointerId,
      sourceId: tabId,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      originIndex: -1,
      offsetX: 0,
      offsetY: 0,
      w: 0,
      h: 0,
      gx: 0,
      gy: 0,
      tilt: 0,
      vx: 0,
      lastPointerX: event.clientX,
      lastPointerY: event.clientY,
      lastT: 0,
      ghost: null,
      rafId: 0,
    };
    sessionRef.current = session;
    // 偏移量在按下瞬间确定（指针相对槽位的抓取点），阈值触发拖拽时不再用当前指针重算。
    const downSourceEl = tabElementById(tabId);
    if (downSourceEl) {
      const downRect = downSourceEl.getBoundingClientRect();
      session.offsetX = session.startX - downRect.left;
      session.offsetY = session.startY - downRect.top;
      session.w = downRect.width;
      session.h = downRect.height;
    }
    const onMove = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== session.pointerId) return;
      if (!session.active) {
        const dx = moveEvent.clientX - session.startX;
        const dy = moveEvent.clientY - session.startY;
        if (Math.hypot(dx, dy) < TAB_DRAG_THRESHOLD) return;
        beginDrag(moveEvent, session);
        try {
          captureTarget.setPointerCapture?.(session.pointerId);
        } catch {
          // 旧内核 / 测试环境：窗口级监听已足够收尾
        }
      } else {
        session.lastPointerX = moveEvent.clientX;
        session.lastPointerY = moveEvent.clientY;
      }
    };
    const onUp = (upEvent: PointerEvent) => {
      if (upEvent.pointerId !== session.pointerId) return;
      finishDrag(session);
    };
    const onCancel = (cancelEvent: PointerEvent) => {
      if (cancelEvent.pointerId !== session.pointerId) return;
      cancelDrag(session);
    };
    const onKey = (keyEvent: KeyboardEvent) => {
      if (keyEvent.key !== "Escape" || !session.active) return;
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      cancelDrag(session);
    };
    const onBlur = () => cancelDrag(session);
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerup", onUp, true);
    window.addEventListener("pointercancel", onCancel, true);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", onBlur);
    tabDragCleanupRef.current = () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerup", onUp, true);
      window.removeEventListener("pointercancel", onCancel, true);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", onBlur);
      try {
        captureTarget.releasePointerCapture?.(session.pointerId);
      } catch {
        // 捕获已释放 / 节点已卸载：忽略
      }
    };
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
        data-browser-tab-id={tab.id}
        className={`browser-tab${active ? " is-active" : ""}${
          draggingId === tab.id ? " is-placeholder" : ""
        }${landingId === tab.id ? " is-landing" : ""}`}
        title={tab.url ?? title}
        onClick={() => {
          // 指针拖拽松手后补发的 click 不算切换标签。
          if (Date.now() < suppressClickUntilRef.current) return;
          useBrowserStore.getState().activateTab(tab.id);
        }}
        onContextMenu={(event) => openTabMenu(event, tab.id)}
        onPointerDown={(event) => onTabPointerDown(event, tab.id)}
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