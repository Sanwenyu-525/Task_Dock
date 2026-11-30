//! 预览夹具的公共演示基元。
//!
//! 这些按钮和状态行只用于场景夹具，属于受信任代码；它们不是生产组件，
//! 也不会被复制进业务页面。

import type { ReactNode } from "react";
import type { DropdownMenuItem } from "../../ui";

export function DemoButton({
  children,
  onClick,
  variant = "secondary",
  disabled = false,
  ariaLabel,
}: {
  children: ReactNode;
  onClick?: () => void;
  variant?: "secondary" | "primary" | "ghost";
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const variantClass = variant === "primary" ? "primary" : variant === "ghost" ? "cl-ghost" : "";
  return (
    <button
      type="button"
      className={`btn sm cl-demo-trigger ${variantClass}`}
      onClick={onClick}
      disabled={disabled}
      aria-label={ariaLabel}
    >
      {children}
    </button>
  );
}

export function DemoNote({ children }: { children: ReactNode }) {
  return <p className="cl-demo-text">{children}</p>;
}

export function DemoStatus({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="cl-demo-status" role="status" aria-live="polite">
      <span className="cl-demo-status-label">{label}</span>
      <span className="cl-demo-status-value">{value}</span>
    </div>
  );
}

/** 构造带真实反馈的演示菜单项：每一项都会写入预览事件日志。 */
export function demoMenuItems(
  log: (message: string) => void,
  options?: { disabledKey?: string },
): DropdownMenuItem[] {
  const action = (label: string) => () => log(`菜单项「${label}」已执行`);
  return [
    { key: "rename", label: "重命名", onSelect: action("重命名") },
    { key: "duplicate", label: "复制一份", onSelect: action("复制一份") },
    { key: "separator", separator: true },
    {
      key: "delete",
      label: "删除",
      danger: true,
      disabled: options?.disabledKey === "delete",
      onSelect: action("删除"),
    },
  ];
}

/** 单选菜单项：选中状态由夹具维护，点击写日志并通过 setProp 回写。 */
export function demoRadioItems(
  log: (message: string) => void,
  current: string,
  setCurrent: (next: string) => void,
): DropdownMenuItem[] {
  const items = [
    { key: "compact", label: "紧凑" },
    { key: "standard", label: "标准" },
    { key: "relaxed", label: "宽松" },
  ];
  return items.map((item) => ({
    key: item.key,
    label: item.label,
    radio: true,
    checked: current === item.key,
    onSelect: () => {
      setCurrent(item.key);
      log(`视图密度切换为「${item.label}」`);
    },
  }));
}
