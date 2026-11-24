//! Agent 统一图标「智能体核心」。
//!
//! 语义：六边形芯片轮廓（可执行的算力单元）+ 两只眼与一条口线（有身份的智能体形象），
//! 表达 Agent 既是「内核」也是「数字员工」。替代此前的 Lucide Bot 机械头，避免与同类工具的
//! 机器人图标混淆。
//!
//! 项目里所有「表示 Agent」的位置都只用这一个组件，禁止各页面自行复制 SVG 源码。
//!
//! 约定：
//! - 内联 SVG，不引入外部 SVG 文件请求，也不引入第三方依赖；
//! - 颜色一律 currentColor，跟随父元素文字色（正常/悬停/选中/禁用都由现有状态色驱动，
//!   组件自己不带品牌色、渐变、阴影或背景底板）；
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
      {/* 六边形内核：尖顶朝上、左右对称，上下各留 2.9 空白，14px 下不糊边 */}
      <path d="M12 2.9 19.8 7.4 19.8 16.6 12 21.1 4.2 16.6 4.2 7.4 Z" />
      {/* 双眼与口线：把「内核」读成有身份的智能体，而不是纯芯片 */}
      <circle cx="9.55" cy="11.3" r="1.3" />
      <circle cx="14.45" cy="11.3" r="1.3" />
      <path d="M9.6 14.85h4.8" />
    </svg>
  );
}
