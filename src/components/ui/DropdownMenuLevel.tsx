//! 菜单单层：复用列表导航与 Popover；只有最深可见层注册 Escape。
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { t } from "../../i18n";
import type { DropdownMenuItem } from "./DropdownMenu";
import Popover from "./Popover";
import { scrollIntoViewIfNeeded, useOverlayLayer } from "./overlay";
import { useListNavigation } from "./useListNavigation";
import { isMovingToSubmenu, type MenuPoint } from "./menuPointerIntent";

const SUBMENU_GAP = 6;

export interface MenuTree {
  openPath: string[];
  focusRequest: { path: string[]; sequence: number };
  nodes: RefObject<Set<HTMLElement>>;
  focus(path: string[]): void;
  expand(path: string[], key: string, keyboard: boolean): void;
  close(depth: number, restore: boolean): void;
  dismiss(restore?: boolean): void;
  select(item: DropdownMenuItem): void;
  collisionPadding?: number;
  maxHeight?: number;
  menuMinWidth?: number;
}

function enabled(item: DropdownMenuItem) {
  return !item.separator && !item.disabled && (!item.children || item.children.some((child) => !child.separator));
}

function navigationLabel(item: DropdownMenuItem) {
  return enabled(item) ? item.label : undefined;
}

interface LevelProps {
  items: ReadonlyArray<DropdownMenuItem>;
  path: string[];
  tree: MenuTree;
  hostRef: RefObject<HTMLDivElement | null>;
  onEnter?: () => void;
}

export default function DropdownMenuLevel({ items, path, tree, hostRef, onEnter }: LevelProps) {
  const navigation = useListNavigation(items, navigationLabel);
  const [activeKey, setActiveKey] = useState(() => {
    const checked = path.length === 0 ? items.find((item) => item.checked && enabled(item)) : undefined;
    return checked?.key ?? items[navigation.first()]?.key;
  });
  const menuId = useId();
  const [inlineChild, setInlineChild] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const childHost = useRef<HTMLDivElement | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<DropdownMenuItem | null>(null);
  const previous = useRef<MenuPoint | null>(null);
  const origin = useRef<MenuPoint | null>(null);
  const latest = useRef({ tree, items });
  latest.current = { tree, items };
  const branchKey = tree.openPath[path.length];
  const branch = items.find((item) => item.key === branchKey && enabled(item) && item.children);
  const childAnchor = useRef<HTMLElement | null>(null);
  childAnchor.current = branch ? buttons.current.get(branch.key) ?? null : null;
  const activeIndex = items.findIndex((item) => item.key === activeKey);

  function cancelHover() {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    pending.current = null;
  }

  function hover(item: DropdownMenuItem, delay: number) {
    cancelHover();
    pending.current = item;
    timer.current = setTimeout(() => {
      timer.current = null;
      pending.current = null;
      const current = latest.current.items.find((entry) => entry.key === item.key);
      if (!current || !enabled(current)) return;
      setActiveKey(current.key);
      if (current.children) latest.current.tree.expand(path, current.key, false);
      else latest.current.tree.close(path.length, false);
    }, delay);
  }

  useEffect(() => {
    const node = menuRef.current;
    if (node) tree.nodes.current.add(node);
    return () => {
      if (node) tree.nodes.current.delete(node);
      cancelHover();
    };
  }, [tree.nodes, inlineChild]);

  useLayoutEffect(() => {
    if (!branch) { setInlineChild(false); return; }
    if (inlineChild) return;
    function checkSpace() {
      const parent = hostRef.current?.getBoundingClientRect();
      const child = childHost.current?.getBoundingClientRect();
      if (!parent?.width || !child?.width) return;
      const padding = tree.collisionPadding ?? 8;
      const sideSpace = Math.max(parent.left - padding, document.documentElement.clientWidth - parent.right - padding);
      const labels = childHost.current?.querySelectorAll<HTMLElement>(".ui-menu-label") ?? [];
      const clipped = Math.max(0, ...Array.from(labels, (label) => label.scrollWidth - label.clientWidth));
      if (sideSpace < child.width + clipped + SUBMENU_GAP) {
        cancelHover();
        setInlineChild(true);
        tree.focus([...path, branch!.key]);
      }
    }
    checkSpace();
    // Floating UI 的 size / flip 在微任务后写位；尺寸变化继续沿用实测节点。
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(checkSpace);
    if (childHost.current) observer?.observe(childHost.current);
    const raf = requestAnimationFrame(checkSpace);
    window.addEventListener("resize", checkSpace);
    return () => { cancelAnimationFrame(raf); observer?.disconnect(); window.removeEventListener("resize", checkSpace); };
  }, [branch, inlineChild, tree, path, hostRef]);

  useEffect(() => {
    const request = tree.focusRequest;
    if (request.path.length !== path.length || request.path.some((key, index) => path[index] !== key)) return;
    const raf = requestAnimationFrame(() => {
      const current = latest.current.items.find((item) => item.key === activeKey && enabled(item));
      const key = current?.key ?? latest.current.items.find(enabled)?.key;
      if (key) {
        setActiveKey(key);
        buttons.current.get(key)?.focus({ preventScroll: true });
        scrollIntoViewIfNeeded(menuRef.current, buttons.current.get(key));
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [tree.focusRequest.sequence]);

  useEffect(() => {
    if (branchKey && !branch) tree.close(path.length, false);
  }, [branchKey, branch, tree, path]);

  useEffect(() => {
    if (!items.some((item) => item.key === activeKey && enabled(item))) {
      setActiveKey(items[navigation.first()]?.key);
    }
  }, [items, activeKey]);

  useOverlayLayer("menu", !branch, () => {
    cancelHover();
    if (path.length) tree.close(path.length - 1, true);
    else tree.dismiss(true);
  }, hostRef);

  function move(index: number) {
    cancelHover();
    const item = items[index];
    if (!item) return;
    setActiveKey(item.key);
    tree.close(path.length, false);
    buttons.current.get(item.key)?.focus({ preventScroll: true });
    scrollIntoViewIfNeeded(menuRef.current, buttons.current.get(item.key));
  }

  function activate(item: DropdownMenuItem | undefined, keyboard: boolean) {
    cancelHover();
    if (!item || !enabled(item)) return;
    setActiveKey(item.key);
    if (item.children) tree.expand(path, item.key, keyboard);
    else tree.select(item);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // 文件区的 Delete、重命名和方向键不能同时消费菜单内事件。
    event.stopPropagation();
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    cancelHover();
    switch (event.key) {
      case "ArrowDown": event.preventDefault(); move(navigation.step(activeIndex, 1)); return;
      case "ArrowUp": event.preventDefault(); move(navigation.step(activeIndex, -1)); return;
      case "Home": event.preventDefault(); move(navigation.first()); return;
      case "End": event.preventDefault(); move(navigation.last()); return;
      case "ArrowRight":
        event.preventDefault();
        if (items[activeIndex]?.children) activate(items[activeIndex], true);
        return;
      case "ArrowLeft":
        event.preventDefault();
        if (path.length) tree.close(path.length - 1, true);
        return;
      case "Enter":
      case " ": event.preventDefault(); activate(items[activeIndex], true); return;
      case "Tab":
        // 先把顺序导航起点放回真实来源，再让浏览器执行默认 Tab。
        tree.dismiss(true);
        return;
      default:
        if (event.key.length === 1 && !event.ctrlKey && !event.altKey && !event.metaKey) {
          event.preventDefault();
          move(navigation.typeahead(activeIndex, event.key));
        }
    }
  }

  function closeIfAnchorHidden() {
    if (!branch) return;
    const row = buttons.current.get(branch.key)?.getBoundingClientRect();
    const viewport = menuRef.current?.getBoundingClientRect();
    if (row && viewport && viewport.height > 0 && (row.bottom <= viewport.top || row.top >= viewport.bottom)) {
      cancelHover();
      tree.close(path.length, false);
    }
  }

  if (inlineChild && branch?.children) {
    return <div className="ui-menu-page" onKeyDown={(event) => event.stopPropagation()}>
      <button type="button" role="menuitem" className="ui-menu-item ui-menu-back" tabIndex={-1}
        aria-label={`${t("ui.menu.back")} ${branch.label}`}
        onClick={(event) => { event.stopPropagation(); tree.close(path.length, true); }}>
        <ChevronLeft size={14} aria-hidden="true" />
        <span>{t("ui.menu.back")}</span>
        <span className="ui-menu-desc">{branch.label}</span>
      </button>
      <DropdownMenuLevel key={branch.key} items={branch.children} path={[...path, branch.key]} tree={tree} hostRef={hostRef} />
    </div>;
  }

  return (
    <>
      <div
        className="ui-menu"
        ref={menuRef}
        onKeyDown={onKeyDown}
        onMouseEnter={onEnter}
        onMouseLeave={cancelHover}
        onMouseMove={(event) => {
          const point = { x: event.clientX, y: event.clientY };
          const rect = childHost.current?.getBoundingClientRect();
          if (pending.current && rect && isMovingToSubmenu(origin.current, previous.current, point, rect)) {
            hover(pending.current, 300);
          }
          previous.current = point;
        }}
        onScroll={closeIfAnchorHidden}
      >
        {items.map((item, index) => {
          if (item.separator) return <div key={item.key} className="ui-menu-sep" role="separator" aria-hidden="true" />;
          const hasChildren = !!item.children?.some((child) => !child.separator);
          const inactive = !enabled(item);
          const itemId = `${menuId}-item-${index}`;
          return (
            <button
              key={item.key}
              ref={(node) => { if (node) buttons.current.set(item.key, node); else buttons.current.delete(item.key); }}
              id={itemId}
              type="button"
              role={item.checkbox ? "menuitemcheckbox" : item.radio ? "menuitemradio" : "menuitem"}
              aria-checked={item.checkbox || item.radio ? !!item.checked : undefined}
              aria-disabled={inactive || undefined}
              disabled={inactive}
              aria-haspopup={hasChildren ? "menu" : undefined}
              aria-expanded={hasChildren ? branch?.key === item.key : undefined}
              aria-controls={hasChildren && branch?.key === item.key ? `${menuId}-submenu` : undefined}
              aria-describedby={item.description ? `${itemId}-description` : undefined}
              tabIndex={!inactive && item.key === activeKey ? 0 : -1}
              className={`ui-menu-item ${item.checked ? "is-checked" : ""} ${item.danger ? "is-danger" : ""} ${inactive ? "is-disabled" : ""} ${item.key === activeKey || branch?.key === item.key ? "is-active" : ""}`}
              onMouseEnter={(event) => {
                cancelHover();
                if (inactive) return;
                const point = { x: event.clientX, y: event.clientY };
                const rect = childHost.current?.getBoundingClientRect();
                const aiming = rect && isMovingToSubmenu(origin.current, previous.current, point, rect);
                if (!aiming) setActiveKey(item.key);
                if (branch?.key !== item.key) hover(item, aiming ? 300 : hasChildren ? 200 : 150);
              }}
              onMouseLeave={(event) => {
                if (branch?.key === item.key) origin.current = { x: event.clientX, y: event.clientY };
                if (!branch) cancelHover();
              }}
              onClick={(event) => { event.stopPropagation(); activate(item, event.detail === 0); }}
            >
              <span className="ui-menu-icon" aria-hidden="true">{item.icon}</span>
              <span className="ui-menu-text">
                <span className="ui-menu-label">{item.label}</span>
                {item.description ? <em id={`${itemId}-description`} className="ui-menu-desc">{item.description}</em> : null}
              </span>
              {item.trailing ? <span className="ui-menu-trailing">{item.trailing}</span> : null}
              {item.radio || item.checkbox ? <span className="ui-menu-check" aria-hidden="true">{item.checked ? <Check size={14} strokeWidth={2.5} /> : null}</span> : null}
              {hasChildren ? <span className="ui-menu-arrow" aria-hidden="true"><ChevronRight size={14} /></span> : null}
            </button>
          );
        })}
      </div>
      {branch?.children ? (
        <Popover
          open
          onOpenChange={() => tree.close(path.length, false)}
          anchorRef={childAnchor}
          floatingRef={childHost}
          side="right"
          alignment="start"
          offsetPx={(placement) => {
            const parent = hostRef.current?.getBoundingClientRect();
            const row = childAnchor.current?.getBoundingClientRect();
            if (!parent || !row) return SUBMENU_GAP;
            // 父项位于外框内，左右展开时分别补偿内边距与滚动条占位。
            const inset = placement.startsWith("left") ? row.left - parent.left : parent.right - row.right;
            return inset + SUBMENU_GAP;
          }}
          flipToSide={false}
          collisionPadding={tree.collisionPadding}
          maxHeight={tree.maxHeight}
          style={tree.menuMinWidth ? ({ "--menu-min-w": `${tree.menuMinWidth}px` } as CSSProperties) : undefined}
          className="ui-menu-popover ui-submenu-popover"
          id={`${menuId}-submenu`}
          role="menu"
          ariaLabel={branch.label}
          layer={null}
          restoreFocus={false}
          dismissOnOutsidePress={false}
        >
          <DropdownMenuLevel key={branch.key} items={branch.children} path={[...path, branch.key]} tree={tree} hostRef={childHost} onEnter={cancelHover} />
        </Popover>
      ) : null}
    </>
  );
}
