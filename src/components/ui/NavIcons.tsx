//! 左侧导航重设计图标（2026-12-01 图标提案）。
//!
//! 覆盖提案右栏七枚图标中的六枚；Agent 仍由 `AgentIcon` 统一提供。
//! 统一语言：24 视窗、currentColor 描边、圆角线帽、几何简洁，
//! 与 `AgentIcon` 同一套视觉；入口元数据仍只由 `navigationRegistry` 持有。
//!
//! 约定（与 AgentIcon 一致）：
//! - 主体一律 currentColor，跟随父元素文字色；
//! - 局部强调使用现有主题 Token `--icon-accent`（随浅色/深色主题切换），
//!   不写死品牌色，也不新增颜色变量；
//! - viewBox 固定 `0 0 24 24`，宽高由 `size` 决定；
//! - 默认 `aria-hidden="true"`，可访问名由所在按钮/文字提供。

import type { CSSProperties, ReactNode } from "react";

/** 局部强调描边：复用全局图标强调色 Token，深浅主题自动适配。 */
const ACCENT = { stroke: "var(--icon-accent)" } as const;
/** 局部强调填充（实心数据柱 / 内容块）。 */
const ACCENT_FILL = { fill: "var(--icon-accent)" } as const;
/** 内容块填充：比顶面略实，18px 下仍能看出色块。 */
const ACCENT_BLOCK_FILL = { fill: "var(--icon-accent)", fillOpacity: 0.32 } as const;

export interface NavIconProps {
  /** 图标边长（px）。宽高同值，保持 1:1 等比缩放。 */
  size?: number;
  /** 线宽。 */
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
  "aria-hidden"?: boolean | "true" | "false";
}

function IconFrame({
  size = 18,
  strokeWidth = 1.75,
  className,
  style,
  "aria-hidden": ariaHidden = true,
  token,
  children,
}: NavIconProps & { token: string; children: ReactNode }) {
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
      data-nav-icon={token}
    >
      {children}
    </svg>
  );
}

/** 工作台首页：房屋轮廓 + 三根实心数据柱，表达「首页总览 / 仪表总控」。 */
export function HomeChartIcon(props: NavIconProps) {
  return (
    <IconFrame token="home-chart" {...props}>
      <path d="M3.4 10.3 11 3.6a1.5 1.5 0 0 1 2 0l7.6 6.7v8.8a1.9 1.9 0 0 1-1.9 1.9H5.3a1.9 1.9 0 0 1-1.9-1.9Z" />
      <rect x="7.9" y="15" width="2.4" height="2.7" rx="1.2" fill="currentColor" stroke="none" />
      <rect x="11" y="13" width="2.4" height="4.7" rx="1.2" style={ACCENT_FILL} stroke="none" />
      <rect x="14.1" y="11" width="2.4" height="6.7" rx="1.2" style={ACCENT_FILL} stroke="none" />
    </IconFrame>
  );
}

/** 工作台：窗口 + 标题栏 + 双工作区（填充块），表达「工作台主区」。 */
export function WorkbenchWindowIcon(props: NavIconProps) {
  return (
    <IconFrame token="workbench-window" {...props}>
      <rect x="3" y="4.4" width="18" height="15.2" rx="3" />
      <path d="M3 9h18" />
      <circle cx="6.2" cy="6.8" r="0.9" style={ACCENT_FILL} stroke="none" />
      <circle cx="8.6" cy="6.8" r="0.9" style={ACCENT_FILL} stroke="none" />
      <circle cx="11" cy="6.8" r="0.9" style={ACCENT_FILL} stroke="none" />
      <rect x="5.5" y="11.3" width="5.1" height="5.5" rx="1.1" style={ACCENT_BLOCK_FILL} stroke="none" />
      <rect x="12.4" y="11.3" width="6.1" height="5.5" rx="1.1" style={ACCENT_FILL} stroke="none" />
    </IconFrame>
  );
}

/** 应用：带紫色提手与内扣的工具箱，表达「应用入口 / 工具集合」。 */
export function AppsBoxIcon({ strokeWidth = 1.75, ...rest }: NavIconProps) {
  return (
    <IconFrame token="apps-box" strokeWidth={strokeWidth} {...rest}>
      <path d="M6 8h12a2.6 2.6 0 0 1 2.6 3l-1 6.7a2.8 2.8 0 0 1-2.8 2.4H7.2a2.8 2.8 0 0 1-2.8-2.4l-1-6.7A2.6 2.6 0 0 1 6 8Z" />
      <path
        d="M7.8 7.1V6a2 2 0 0 1 2-2h4.4a2 2 0 0 1 2 2v1.1"
        style={ACCENT}
        strokeWidth={strokeWidth * 1.4}
      />
      {/* 内扣：箱体正面的 U 形提梁，避免读成垃圾桶盖 */}
      <path d="M8.9 12.2Q12 15.8 15.1 12.2" />
    </IconFrame>
  );
}

/** 组件库：三个独立的圆角模块，右上模块使用强调色。 */
export function ComponentHiveIcon({ size = 18, ...props }: NavIconProps) {
  return (
    <IconFrame token="component-hive" size={size} {...props}>
      <rect x="3.4" y="3.4" width="6.9" height="17.2" rx="1.5" />
      <rect x="13.7" y="3.4" width="6.9" height="6.9" rx="1.5" style={ACCENT} />
      <rect x="13.7" y="13.7" width="6.9" height="6.9" rx="1.5" />
    </IconFrame>
  );
}

/** 微件：前后两张卡片，前卡三根实心数据柱，后卡信息线。 */
export function WidgetCardsIcon(props: NavIconProps) {
  return (
    <IconFrame token="widget-cards" {...props}>
      <path d="M8.8 9.3V6.4a2.8 2.8 0 0 1 2.8-2.8h6.2a2.8 2.8 0 0 1 2.8 2.8v6.8a2.8 2.8 0 0 1-2.8 2.8h-2.4" />
      <path d="M11.8 7.1h6.1" style={ACCENT} />
      <path d="M15.8 10h2.1" />
      <path d="M15.8 12.7h2.1" />
      <rect x="3.2" y="9.4" width="11.8" height="11.2" rx="2.8" />
      <rect x="6.9" y="14.5" width="1.7" height="3.3" rx="0.85" style={ACCENT_FILL} stroke="none" />
      <rect x="9.7" y="12.8" width="1.7" height="5" rx="0.85" style={ACCENT_FILL} stroke="none" />
      <rect x="12.5" y="11.3" width="1.7" height="6.5" rx="0.85" style={ACCENT_FILL} stroke="none" />
    </IconFrame>
  );
}

/** 工作流：S 形链路 + 两端空心节点，起点节点使用强调色。 */
export function WorkflowRouteIcon(props: NavIconProps) {
  return (
    <IconFrame token="workflow-route" {...props}>
      <circle cx="17.4" cy="5.8" r="2.6" style={ACCENT} />
      <circle cx="6.6" cy="18.2" r="2.6" />
      <path d="M14.8 5.8H9a3.1 3.1 0 0 0 0 6.2h5.9a3.1 3.1 0 0 1 0 6.2H9.2" />
    </IconFrame>
  );
}
