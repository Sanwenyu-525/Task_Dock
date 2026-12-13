//! 加载环基元（2026-12-13）：带箭头的圆环匀速旋转。
//!
//! 为什么单独做基元而不是继续用 `lucide` 的 `Loader2`：
//! - 图标库的圆弧没有「方向」，也和「刷新」图标长得几乎一样，用户分不清
//!   「正在加载」与「可以刷新」；
//! - 历史上尺寸、描边、转速散落在各页面 CSS 的自定义旋转皮肤里，改一处颜色要
//!   翻十几个文件；现已统一到本组件，遗留写法清点与迁移映射见
//!   `docs/ui-themes/24-loading-states.md`；
//! - 带箭头的圆环能同时表达「进行中」与「方向」，是 Windows / 浏览器加载环的
//!   通行语汇，即使不看文字也读得出「还没结束」。
//!
//! 边界：本组件只负责**一个**加载指示的视觉与动效，不负责文案、留白与布局；
//! 需要「加载环 + 主文案 + 说明」的块级占位请用 `LoadingState`。
//! 颜色走 `currentColor`：`inherit`（默认）跟随宿主文字色，`brand` 品牌色，
//! `muted` 中性灰（实心按钮里不必再单独指定白色）。

import type { CSSProperties } from "react";

/** 尺寸档：全部从 `--space-*` 派生，保持 4px 节奏，不新增像素档位。 */
export type SpinnerSize = "xs" | "sm" | "md" | "lg" | "xl";

/** 色调：跟随宿主文字色（默认）/ 品牌色 / 中性灰。 */
export type SpinnerTone = "inherit" | "brand" | "muted";

const SIZE_VAR: Record<SpinnerSize, string> = {
  xs: "var(--space-3)",
  sm: "var(--space-3-5)",
  md: "var(--space-4)",
  lg: "var(--space-5)",
  xl: "var(--space-6)",
};

export interface SpinnerProps {
  /** 尺寸档或精确像素（12–32 之间可读；小于 12 时箭头会糊成一团）。 */
  size?: SpinnerSize | number;
  tone?: SpinnerTone;
  /** 旋转周期（秒）。默认 0.9s；表格行内等密集场景可放慢到 1.1–1.4s。 */
  speed?: number;
  /** 读屏用途说明。不传视为纯装饰（`aria-hidden`）；需要播报请传文字。 */
  label?: string;
  /** 兼容从 `Loader2` 迁移过来的描边参数：本组件按尺寸等比绘制，取值仅作保留。 */
  strokeWidth?: number;
  className?: string;
  style?: CSSProperties;
}

export default function Spinner({
  size = "md",
  // 默认跟随宿主文字色：实心按钮里不必单独指定白色，也保持与旧 `Loader2`
  // （stroke = currentColor）一致的迁移结果；块级占位由 `LoadingState` 显式给品牌色。
  tone = "inherit",
  speed,
  label,
  className,
  style,
}: SpinnerProps) {
  const sizeValue = typeof size === "number" ? `${size}px` : SIZE_VAR[size];
  const vars = {
    "--spinner-size": sizeValue,
    ...(speed ? { "--spinner-speed": `${speed}s` } : null),
    ...style,
  } as CSSProperties;

  return (
    <span
      className={`ui-spinner${className ? ` ${className}` : ""}`}
      data-tone={tone}
      style={vars}
      role={label ? "img" : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : true}
    >
      <svg className="ui-spinner__svg" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        {/* 轨道：整圈淡色底，让「还剩多少」有参照 */}
        <circle className="ui-spinner__track" cx="12" cy="12" r="8" />
        {/* 进度弧：整圆的 75%，弧端正好落在 12 点，箭头从这里指向顺时针方向 */}
        <circle
          className="ui-spinner__arc"
          cx="12"
          cy="12"
          r="8"
          strokeDasharray="37.7 12.57"
        />
        {/* 箭头：贴在弧端、指向旋转方向（顺时针 → 顶端向右） */}
        <path className="ui-spinner__arrow" d="M15.25 4 L11.9 1.9 L11.9 6.1 Z" />
      </svg>
    </span>
  );
}
