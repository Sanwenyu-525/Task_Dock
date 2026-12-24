//! 场景页统一垃圾桶轮廓图标：盖沿 + 提手 + 圆角桶身 + 桶内两条竖线。
//!
//! 场景行浮层、右栏吸底删除按钮共用同一轮廓，避免 lucide Trash2 与自定义
//! 两套垃圾桶形态并存；仅承接视觉，不绑定交互行为。

import type { SVGProps } from "react";

export interface SceneTrashIconProps extends SVGProps<SVGSVGElement> {
  /** 图标尺寸（沿用既有 12/13px 口径）。 */
  size?: number;
}

export function SceneTrashIcon({ size = 13, strokeWidth = 2, className, ...rest }: SceneTrashIconProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
      {...rest}
    >
      <path d="M3 6h18" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      <path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}
