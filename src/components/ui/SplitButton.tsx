//! 全局「快捷 + 更多菜单」分裂按钮：左侧执行主操作，右侧独立展开菜单。
//!
//! 视觉与文件工作区的「文件夹」按钮一致：两段共享外轮廓，左段去掉右圆角、
//! 右段去掉左圆角并留 1px 分隔线；primary 变体沿用主按钮色，不再出现两个
//! 飘开的独立按钮。菜单仍由 DropdownMenu 提供键盘与定位语义。

import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import Spinner from "./Spinner";
import DropdownMenu, { type DropdownMenuItem } from "./DropdownMenu";
import type { PopupAlignment, PopupSide } from "./positioning";

export type SplitButtonVariant = "primary" | "secondary";
export type SplitButtonSize = "sm" | "md";
/** 外观（docs/ui-themes/26 §12 选型）：`default` = A 经典分段；`island` = C 浮岛渐变。 */
export type SplitButtonAppearance = "default" | "island";

export interface SplitButtonProps {
  /** 左侧快捷按钮文案。 */
  label: string;
  /** 左侧快捷按钮图标；busy 时替换为加载图标。 */
  icon?: ReactNode;
  onQuickAction: () => void;
  /** 左侧按钮的无障碍名称；缺省用 label。 */
  quickAriaLabel?: string;
  quickTip?: string;
  disabled?: boolean;
  busy?: boolean;
  /** 右侧菜单项。 */
  menuItems: ReadonlyArray<DropdownMenuItem>;
  /** 菜单无障碍名称，例如「更多添加方式」。 */
  menuAriaLabel: string;
  menuLabel?: string;
  menuTip?: string;
  menuPlacement?: "bottom" | "bottom-start" | "bottom-end" | "top" | "top-start" | "top-end";
  menuSide?: PopupSide;
  menuAlignment?: PopupAlignment;
  menuMinWidth?: number;
  variant?: SplitButtonVariant;
  size?: SplitButtonSize;
  /** 外观：`default`（A 经典分段）或 `island`（C 浮岛渐变）。 */
  appearance?: SplitButtonAppearance;
  /** 外层容器附加类；用于页面级宽度/隐藏策略，不改两段的分割外观。 */
  className?: string;
  /** 左侧文案附加类；页面可在窄容器隐藏文字、只留图标。 */
  labelClassName?: string;
}

export default function SplitButton({
  label,
  icon,
  onQuickAction,
  quickAriaLabel,
  quickTip,
  disabled = false,
  busy = false,
  menuItems,
  menuAriaLabel,
  menuLabel,
  menuTip,
  menuPlacement = "bottom-start",
  menuSide,
  menuAlignment,
  menuMinWidth,
  variant = "secondary",
  size = "sm",
  appearance = "default",
  className = "",
  labelClassName = "",
}: SplitButtonProps) {
  const buttonSize = size === "sm" ? "sm" : "";
  const variantClass = variant === "primary" ? "primary" : "";
  const buttonClass = (...extra: string[]) =>
    ["btn", buttonSize, variantClass, ...extra].filter(Boolean).join(" ");

  return (
    <div
      className={`split-btn split-btn--${variant} split-btn--${size}${
        appearance === "island" ? " split-btn--island" : ""
      }${className ? ` ${className}` : ""}`}
      role="group"
      aria-label={`${label}：快捷操作与更多方式`}
    >
      <button
        type="button"
        className={buttonClass("split-btn__main")}
        aria-label={quickAriaLabel ?? label}
        data-tip={quickTip}
        disabled={disabled || busy}
        onClick={onQuickAction}
      >
        {busy ? <Spinner size={13} aria-hidden="true" /> : icon}
        <span className={`split-btn__label${labelClassName ? ` ${labelClassName}` : ""}`}>
          {label}
        </span>
      </button>
      <DropdownMenu
        items={menuItems}
        menuLabel={menuLabel}
        placement={menuPlacement}
        side={menuSide}
        alignment={menuAlignment}
        menuMinWidth={menuMinWidth}
        trigger={({ ref, expanded, onClick, onKeyDown }) => (
          <button
            ref={ref}
            type="button"
            className={buttonClass("split-btn__caret")}
            aria-haspopup="menu"
            aria-expanded={expanded}
            aria-label={menuAriaLabel}
            data-tip={menuTip}
            onClick={onClick}
            onKeyDown={onKeyDown}
          >
            <ChevronDown size={13} aria-hidden="true" />
          </button>
        )}
      />
    </div>
  );
}
