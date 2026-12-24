//! 描线返回箭头按钮（公共 UI）。
//!
//! 进入页面 / 子视图时箭头按笔画描出（0.28s ease-out）；
//! 调用方在真正切回上一级前把 `leaving` 设为 true，箭头按原路收回（0.18s ease-in）
//! 再卸载，避免「页面已切走但箭头还没退场」的突兀感。
//! 按钮本身是受控展示组件：只触发 `onClick`，不管理路由或视图状态。

import { ChevronLeft } from "lucide-react";
import "./motion-back-button.css";

export interface MotionBackButtonProps {
  onClick: () => void;
  ariaLabel?: string;
  /** 离场中：触发描线收回动画，调用方在动画结束后切换视图。 */
  leaving?: boolean;
  disabled?: boolean;
  /** 图标像素尺寸，默认 16。 */
  size?: number;
  /** 透传为胶囊 / 全局 tooltip 的 data-tip 文案。 */
  tooltip?: string;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  className?: string;
}

export function MotionBackButton({
  onClick,
  ariaLabel = "返回",
  leaving = false,
  disabled = false,
  size = 16,
  tooltip,
  tooltipPlacement = "left",
  className,
}: MotionBackButtonProps) {
  return (
    <button
      type="button"
      className={`ui-motion-back-button${leaving ? " is-leaving" : ""}${className ? " " + className : ""}`}
      aria-label={ariaLabel}
      data-tip={tooltip || undefined}
      data-tip-placement={tooltip ? tooltipPlacement : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <ChevronLeft size={size} strokeWidth={2.1} aria-hidden="true" />
    </button>
  );
}

export default MotionBackButton;