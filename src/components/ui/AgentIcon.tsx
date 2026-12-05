//! Agent 统一图标「智能体核心」。
//!
//! 六边形轮廓包围实心四角星芒。星芒使用主题 Token `--icon-accent`，
//! 在导航与行内小尺寸下都保留清晰的轮廓和留白。
//!
//! 项目里所有「表示 Agent」的位置都只用这一个组件，禁止各页面自行复制 SVG 源码。
//!
//! 约定：
//! - 内联 SVG，不引入外部 SVG 文件请求，也不引入第三方依赖；
//! - 主体描边使用 currentColor，跟随父元素状态色，星芒使用主题强调色；
//! - viewBox 固定 `0 0 24 24`，宽高同时由 `size` 决定，等比缩放不裁剪；
//! - 默认 `aria-hidden="true"`：图标不参与朗读，可访问名由所在按钮/文字的 aria-label 提供，
//!   避免同一入口被读两遍。

import type { ComponentType, CSSProperties } from "react";

export type AgentIconProps = {
  /** 图标边长（px）。宽高同值，保持 1:1 等比缩放。 */
  size?: number;
  /** 线宽。小尺寸（≤12px）下轮廓会略微发虚，调用方可单独提到 1.9~2 兼顾辨识度。 */
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
  "aria-hidden"?: boolean | "true" | "false";
};

/** 通用图标组件契约：Lucide 图标与自定义图标都能赋值，便于在同一张表里混排。 */
export type IconComponent = ComponentType<AgentIconProps>;

const ACCENT_FILL = { fill: "var(--icon-accent)" } as const;

export default function AgentIcon({
  size = 18,
  strokeWidth = 1.75,
  className,
  style,
  "aria-hidden": ariaHidden = true,
}: AgentIconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      style={style}
      aria-hidden={ariaHidden}
      focusable="false"
      data-agent-icon="core"
    >
      <path d="M12 2.45 20.1 7.15v9.7L12 21.55l-8.1-4.7v-9.7Z" />
      <path
        d="M12 6.7Q13 11 17.3 12Q13 13 12 17.3Q11 13 6.7 12Q11 11 12 6.7Z"
        style={ACCENT_FILL}
        stroke="none"
      />
    </svg>
  );
}
