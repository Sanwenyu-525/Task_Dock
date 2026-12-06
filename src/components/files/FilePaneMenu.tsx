//! 文件窗格坐标菜单的生产宿主；只装配公共菜单，不读取目录或业务 Store。
import { useEffect, useRef, type CSSProperties } from "react";
import DropdownMenu, { type DropdownMenuItem } from "../ui/DropdownMenu";

export interface FilePaneMenuProps {
  x: number;
  y: number;
  items: readonly DropdownMenuItem[];
  menuLabel: string;
  restoreFocusTo?: HTMLElement | null;
  onClose: () => void;
}

export default function FilePaneMenu({ x, y, items, menuLabel, restoreFocusTo, onClose }: FilePaneMenuProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const fired = useRef(false);
  useEffect(() => {
    if (fired.current) return;
    fired.current = true;
    triggerRef.current?.click();
  }, []);
  const anchorStyle: CSSProperties = {
    position: "fixed", left: x, top: y, width: 0, height: 0,
    opacity: 0, pointerEvents: "none", border: 0, padding: 0,
  };
  const focusProps = { restoreFocusTo };
  return <DropdownMenu
    {...focusProps}
    menuLabel={menuLabel}
    placement="bottom-start"
    flipToSide={false}
    trigger={({ ref, onClick, onKeyDown }) => <button
      ref={(el) => { triggerRef.current = el; if (typeof ref === "function") ref(el); }}
      type="button" aria-hidden="true" tabIndex={-1} style={anchorStyle}
      onClick={onClick} onKeyDown={onKeyDown}
    />}
    items={items}
    onOpenChange={(open) => { if (!open) onClose(); }}
  />;
}
