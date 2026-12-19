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
//! 外观（docs/ui-themes/26 §15 选型）：
//! - `default`：加载环 + 文案（既有外观）；
//! - `pill`（B 柔底胶囊条）：横向胶囊 + 柔底小环 + 左对齐双行文案；
//! - `skeleton`（C 骨架屏）：三行 shimmer 骨架 + 文案；
//! - `dots`（D 脉冲光点）：三颗错峰跳动圆点 + 文案。
//!
//! 文案层级：主文案 13px / 500 / `--color-text-secondary`，
//! 说明 12px / 400 / `--color-text-muted`，行内密度整体降一档到 12px / 11px。
//! 规范见 `docs/ui-themes/24-loading-states.md`。

import type { ReactNode } from "react";
import Spinner, { type SpinnerSize } from "./Spinner";

/** 占位密度：整页 / 区块 / 行内。 */
export type LoadingDensity = "page" | "block" | "inline";

/** 占位外观（docs/ui-themes/26 §15 选型）。 */
export type LoadingAppearance = "default" | "pill" | "skeleton" | "dots";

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
  /** 占位外观；默认 `default` 为加载环 + 文案。 */
  appearance?: LoadingAppearance;
  className?: string;
  testId?: string;
}

const SKELETON_ROWS = [0, 1, 2];

export default function LoadingState({
  title,
  hint,
  density = "block",
  size,
  delay = density === "page",
  label,
  appearance = "default",
  className,
  testId,
}: LoadingStateProps) {
  const classes = `ui-loading ui-loading--${density}${delay ? " is-delayed" : ""}${
    appearance === "default" ? "" : ` ui-loading--${appearance}`
  }${className ? ` ${className}` : ""}`;
  const shared = {
    className: classes,
    role: "status" as const,
    "aria-live": "polite" as const,
    "aria-busy": true as const,
    "aria-label": title ? undefined : label || "正在加载",
    "data-density": density,
    "data-appearance": appearance,
    "data-testid": testId,
  };

  if (appearance === "pill") {
    return (
      <div {...shared}>
        <span className="ui-loading-pill">
          <span className="ui-loading-pill-ring" aria-hidden="true" />
          <span className="ui-loading-pill-text">
            {title ? <span className="ui-loading__title">{title}</span> : null}
            {hint ? <span className="ui-loading__hint">{hint}</span> : null}
          </span>
        </span>
      </div>
    );
  }

  if (appearance === "skeleton") {
    return (
      <div {...shared}>
        <span className="ui-loading-sk" aria-hidden="true">
          {SKELETON_ROWS.map((row) => (
            <span className="ui-loading-sk-row" key={row}>
              <span className="ui-loading-sk-avatar" />
              <span className="ui-loading-sk-lines">
                <span className="ui-loading-sk-bar is-short" />
                <span className="ui-loading-sk-bar is-mid" />
              </span>
            </span>
          ))}
        </span>
        {title ? <span className="ui-loading__title">{title}</span> : null}
        {hint ? <span className="ui-loading__hint">{hint}</span> : null}
      </div>
    );
  }

  if (appearance === "dots") {
    return (
      <div {...shared}>
        <span className="ui-loading-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        {title ? <span className="ui-loading__title">{title}</span> : null}
        {hint ? <span className="ui-loading__hint">{hint}</span> : null}
      </div>
    );
  }

  return (
    <div {...shared}>
      <Spinner size={size ?? DEFAULT_SIZE[density]} tone={density === "inline" ? "muted" : "brand"} />
      {title ? <span className="ui-loading__title">{title}</span> : null}
      {hint ? <span className="ui-loading__hint">{hint}</span> : null}
    </div>
  );
}