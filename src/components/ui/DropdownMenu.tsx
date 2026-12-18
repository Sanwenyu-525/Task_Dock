//! 操作菜单（DropdownMenu）：锚定触发器 + role="menu" 列表。
//!
//! 键盘：↑↓ 移动 · Enter/Space 触发 · Home/End 跳首尾 · Esc 只关本层 ·
//! 字母键快速定位。禁用项不可触发，单选组用 menuitemradio + aria-checked。

import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import Popover, { type PopoverWidthMode } from "./Popover";
import DropdownMenuLevel, { type MenuTree } from "./DropdownMenuLevel";
import type { PopupAlignment, PopupSide } from "./positioning";

interface DropdownMenuItemBase {
  key: string;
  icon?: ReactNode;
  description?: string;
  trailing?: ReactNode;
  disabled?: boolean;
  danger?: boolean;
  /** 单选组：渲染为 menuitemradio 并带 aria-checked */
  radio?: boolean;
  /** 独立开关：不属于互斥单选组。 */
  checkbox?: boolean;
  checked?: boolean;
  onSelect?: () => void;
}

/** 普通可选项 */
export interface DropdownMenuActionItem extends DropdownMenuItemBase {
  separator?: false;
  label: string;
  children?: never;
}

/** 子菜单父项只展开，不执行命令。 */
export interface DropdownMenuSubmenuItem extends DropdownMenuItemBase {
  separator?: false;
  label: string;
  children: ReadonlyArray<DropdownMenuItem>;
  onSelect?: never;
}

/**
 * 分隔线条目：渲染为一条不可点击的分界线，不参与 hover 高亮、焦点、
 * 方向键导航与字母定位。分隔线不是选项，绝不能用空 label 的普通项冒充。
 */
export interface DropdownMenuSeparatorItem extends DropdownMenuItemBase {
  separator: true;
  label?: never;
  children?: never;
  onSelect?: never;
}

export type DropdownMenuItem = DropdownMenuActionItem | DropdownMenuSeparatorItem | DropdownMenuSubmenuItem;

export interface DropdownMenuTriggerProps {
  ref: (el: HTMLElement | null) => void;
  expanded: boolean;
  onClick: () => void;
  onKeyDown: (e: ReactKeyboardEvent<HTMLElement>) => void;
}

/** 菜单外观变体（2026-12-18 视觉选型，四案全部保留）：
 *  classic = A 经典列表（默认）· island = B 浮岛双行 · grid = D 图标磁贴面板
 *  （C 右键上下文见 PointerMenu appearance="context"）。 */
export type DropdownMenuAppearance = "classic" | "island" | "grid";

export interface DropdownMenuProps {
  trigger: (props: DropdownMenuTriggerProps) => ReactNode;
  items: ReadonlyArray<DropdownMenuItem>;
  menuLabel?: string;
  /** bottom/top = 相对触发器水平居中；start/end 对齐左右缘（旧接口，仍有效） */
  placement?: "bottom" | "bottom-start" | "bottom-end" | "top" | "top-start" | "top-end" | "right-start" | "right-end";
  /** 首选主方向与对齐（优先于 placement）：操作菜单默认 bottom-end（右缘对齐） */
  side?: PopupSide;
  alignment?: PopupAlignment;
  /** 将 bottom/top-start 的横向起始边对齐到指定表面，例如卡片。 */
  alignStartTo?: (trigger: HTMLElement) => HTMLElement | null;
  collisionPadding?: number;
  /** 菜单高度上限；不传时跟随本次可用高度（超出即滚动） */
  maxHeight?: number;
  /** 主方向放不下时是否允许翻到左右侧边（默认 true）；指针锚定的右键菜单
   *  必须为 false：菜单应留在指针附近上下翻转，而不是跑到指针左侧/右侧。 */
  flipToSide?: boolean;
  /**
   * 宽度策略：默认 `content`（按内容自然宽度，操作菜单不应被按钮宽度压缩）。
   * 只有明确要求「与触发按钮同宽」时才用 `exact-match`；
   * `min-match` 是旧的 `matchWidth` 语义（不小于按钮，内容更宽时继续增长）。
   */
  widthMode?: PopoverWidthMode;
  /** @deprecated 等价于 `widthMode="min-match"`；操作菜单请保留默认 content。 */
  matchWidth?: boolean;
  /** 菜单目标最小宽度（px）：按最长选项文本 + 图标 + 勾选标记 + 内边距声明，
   *  内容更宽时仍会自然增长，绝不截断选项 */
  menuMinWidth?: number;
  className?: string;
  /** 外观变体：classic 经典列表（默认）/ island 浮岛双行 / grid 图标磁贴面板 */
  appearance?: DropdownMenuAppearance;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 右键菜单的真实来源；省略时记住打开前焦点，null 禁止主动恢复。 */
  restoreFocusTo?: HTMLElement | null;
}

export default function DropdownMenu({
  trigger, items, menuLabel, placement = "bottom-end", side, alignment, alignStartTo,
  collisionPadding, maxHeight, flipToSide = true, widthMode, matchWidth = false,
  menuMinWidth, appearance = "classic", className, disabled = false, onOpenChange, restoreFocusTo,
}: DropdownMenuProps) {
  const [open, setOpen] = useState(false);
  const [openPath, setOpenPath] = useState<string[]>([]);
  const [focusRequest, setFocusRequest] = useState({ path: [] as string[], sequence: 0 });
  const anchorRef = useRef<HTMLElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const sourceRef = useRef<HTMLElement | null>(null);
  const nodes = useRef(new Set<HTMLElement>());
  const openRef = useRef(false);

  function dismiss(restore = false) {
    if (!openRef.current) return;
    openRef.current = false;
    setOpen(false);
    setOpenPath([]);
    // 先归还再执行叶子命令，后续对话框的 autoFocus 不会被菜单 cleanup 抢回。
    const source = restoreFocusTo === undefined ? sourceRef.current : restoreFocusTo;
    if (restore && source?.isConnected) source.focus({ preventScroll: true });
    onOpenChange?.(false);
  }

  function openMenu() {
    if (disabled || openRef.current) return;
    sourceRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openRef.current = true;
    setOpenPath([]);
    setFocusRequest((request) => ({ path: [], sequence: request.sequence + 1 }));
    setOpen(true);
    onOpenChange?.(true);
  }

  function isInside(event: Event) {
    const path = event.composedPath();
    return Array.from(nodes.current).some((node) => path.includes(node) ||
      (event.target instanceof Node && node.contains(event.target)));
  }

  useEffect(() => {
    if (!open) return;
    const onVisibility = () => { if (document.hidden) dismiss(); };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
    };
  });

  useEffect(() => { if (disabled) dismiss(); }, [disabled]);

  const tree: MenuTree = {
    openPath, focusRequest, nodes,
    focus(path) {
      setFocusRequest((request) => ({ path, sequence: request.sequence + 1 }));
    },
    expand(path, key, keyboard) {
      const next = [...path, key];
      setOpenPath(next);
      if (keyboard) tree.focus(next);
    },
    close(depth, restore) {
      const parent = openPath.slice(0, depth);
      setOpenPath(parent);
      if (restore) tree.focus(parent);
    },
    dismiss,
    select(item) {
      if (!openRef.current || item.disabled || item.separator || item.children) return;
      const action = item.onSelect;
      dismiss(true);
      action?.();
    },
    collisionPadding, maxHeight, menuMinWidth,
  };

  return (
    <>
      {trigger({
        ref: (element) => { anchorRef.current = element; },
        expanded: open,
        onClick: () => { if (!disabled) { if (open) dismiss(); else openMenu(); } },
        onKeyDown: (event) => {
          if (disabled || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            event.stopPropagation();
            if (!open) openMenu();
            else tree.focus([]);
          }
        },
      })}
      <Popover
        open={open}
        onOpenChange={(next) => { if (!next) dismiss(); }}
        anchorRef={anchorRef}
        alignStartTo={alignStartTo}
        floatingRef={hostRef}
        placement={placement}
        side={side}
        alignment={alignment}
        collisionPadding={collisionPadding}
        maxHeight={maxHeight}
        flipToSide={flipToSide}
        widthMode={widthMode}
        matchWidth={matchWidth}
        style={menuMinWidth ? ({ "--menu-min-w": `${menuMinWidth}px` } as CSSProperties) : undefined}
        className={`ui-menu-popover appearance-${appearance} ${className ?? ""}`}
        role="menu"
        ariaLabel={menuLabel}
        restoreFocus={false}
        layer={null}
        isInside={isInside}
      >
        {open ? <DropdownMenuLevel items={items} path={[]} tree={tree} hostRef={hostRef} /> : null}
      </Popover>
    </>
  );
}
