//! 回收站右键菜单：固定定位的指针菜单，只负责项渲染与选中顺序。
//!
//! 指针定位、Portal、Escape（进弹层栈，绝不触发窗口级隐藏）、外部点击与焦点陷阱
//! 全部交给 PointerMenu；本组件只保留回收站菜单的项渲染与动作顺序。

import type { ReactNode } from "react";

import PointerMenu from "../ui/PointerMenu";

function RecycleFreeMenu({
  x,
  y,
  items,
  menuLabel,
  onClose,
}: {
  x: number;
  y: number;
  items: ReadonlyArray<{
    key: string;
    label: string;
    icon?: ReactNode;
    disabled?: boolean;
    danger?: boolean;
    onSelect?: () => void;
  }>;
  menuLabel: string;
  onClose: () => void;
}) {
  // 指针定位、Portal、Escape（进弹层栈，绝不触发窗口级隐藏）、外部点击与焦点陷阱
  // 全部交给 PointerMenu；本组件只保留回收站菜单的项渲染与动作顺序。
  const firstEnabled = items.findIndex((item) => !item.disabled);
  return (
    <PointerMenu
      open
      x={x}
      y={y}
      label={menuLabel}
      onClose={onClose}
      className="rc-ctx-menu"
      minWidth={140}
    >
      {items.map((item, index) => (
        <button
          key={item.key}
          type="button"
          role="menuitem"
          className={`rc-ctx-item${item.danger ? " is-danger" : ""}`}
          disabled={item.disabled}
          {...(index === firstEnabled ? { "data-autofocus": true } : {})}
          onClick={() => {
            onClose();
            item.onSelect?.();
          }}
        >
          {item.icon}
          <span>{item.label}</span>
        </button>
      ))}
    </PointerMenu>
  );
}

export default RecycleFreeMenu;
