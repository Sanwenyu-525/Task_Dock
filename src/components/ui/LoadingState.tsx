//! 加载占位（2026-12-13）：加载环 + 可选的「主文案 / 说明」两层文字。
//!
//! 与 `Spinner` 的分工：`Spinner` 只是一个指示，`LoadingState` 负责**占位区块**
//! 的排版与语义（`role="status"` + `aria-live="polite"` + `aria-busy`），页面、面板、
//! 列表行都用它，避免每个页面各写一套「正在加载…」的纯文字。
//!
//! 三档密度对应三种真实场景，不按页面新旧区分：
//! - `page`：整页代码/数据首次加载，占满内容槽并居中，延迟 240ms 出现，
//!   避免本地 chunk 几十毫秒就绪时闪一下加载环；
//! - `block`：卡片、面板、详情栏内部的一次性读取；
//! - `inline`：工具栏、表单行、列表行里的一行提示（12px，跟随宿主行高）。
//!
//! 文案层级：主文案 13px / 500 / `--color-text-secondary`，
//! 说明 12px / 400 / `--color-text-muted`，行内密度整体降一档到 12px / 11px。
//! 规范见 `docs/ui-themes/24-loading-states.md`。

import type { ReactNode } from "react";
import Spinner, { type SpinnerSize } from "./Spinner";

/** 占位密度：整页 / 区块 / 行内。 */
export type LoadingDensity = "page" | "block" | "inline";

const DEFAULT_SIZE: Record<LoadingDensity, SpinnerSize> = {
  page: "xl",
  block: "lg",
  inline: "sm",
};

export interface LoadingStateProps {
  /** 主文案：当前在做什么。省略时只显示加载环（必须给 `label` 供读屏播报）。 */
  title?: string;
  /** 说明：为什么还在等、大概在等什么；不要重复主文案。 */
  hint?: ReactNode;
  density?: LoadingDensity;
  size?: SpinnerSize | number;
  /** 延迟出现；仅整页首次加载默认开启，其余场景应立即出现。 */
  delay?: boolean;
  /** 无主文案时的读屏文案，默认「正在加载」。 */
  label?: string;
  className?: string;
  testId?: string;
}

export default function LoadingState({
  title,
  hint,
  density = "block",
  size,
  delay = density === "page",
  label,
  className,
  testId,
}: LoadingStateProps) {
  const classes = `ui-loading ui-loading--${density}${delay ? " is-delayed" : ""}${
    className ? ` ${className}` : ""
  }`;

  return (
    <div
      className={classes}
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={title ? undefined : label || "正在加载"}
      data-density={density}
      data-testid={testId}
    >
      <Spinner size={size ?? DEFAULT_SIZE[density]} tone={density === "inline" ? "muted" : "brand"} />
      {title ? <span className="ui-loading__title">{title}</span> : null}
      {hint ? <span className="ui-loading__hint">{hint}</span> : null}
    </div>
  );
}
