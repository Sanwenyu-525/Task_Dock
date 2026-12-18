//! 空状态基元（验收 UI-09）。
//!
//! 迁移前同一产品有 4 套空态：`.empty-state` 图标圆、`.clip-empty`、
//! `.wf-empty` 虚线框、`.planning-empty-hero` 纯文本。本组件沿用既有的
//! `.empty-state / .empty-icon / .empty-title / .empty-hint` 视觉，
//! 新增 `framed`（添加类空态，虚线框）与 `titleAs`（需要标题语义时用 h3）。
//!
//! 零数据 + 品牌插画（任务页气泡）仍由 TasksPanel 自己维护，不进本组件：
//! 那是产品资产，不是通用空态。

import type { ReactNode } from "react";

/** 空态尺寸：sm 紧凑卡片内；md 默认（既有视觉）；lg 页面级；fill 撑满大画布。 */
export type EmptyStateSize = "sm" | "md" | "lg" | "fill";

/** 空态版面：stack 竖版居中；inline 横向内联条。 */
export type EmptyStateLayout = "stack" | "inline";

export interface EmptyStateProps {
  /** 可选：只有一句说明、没有独立标题的空态可省略。 */
  title?: string;
  hint?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  /** 次操作插槽：渲染在主操作之后，视觉降级由调用方按钮样式决定。 */
  secondaryAction?: ReactNode;
  /** 追加在标题/说明/操作之后的自定义内容：多段说明、次操作、错误块。
   *  只扩展插槽顺序，不引入第二套空态视觉；版面仍由 `.empty-state` 承担。 */
  children?: ReactNode;
  /** 添加类空态：虚线描边 + 近白底，与「筛选为空」区分。 */
  framed?: boolean;
  /** 版面：stack 竖版居中（默认）；inline 横向内联条（图标 + 文字 + 右侧操作），
   *  用于嵌在列表里、不占高度的单条空态。 */
  layout?: EmptyStateLayout;
  /** 柔光浮标：图标后加一层径向柔光并轻微上浮，仅首次引导这类一次性场景使用。 */
  glow?: boolean;
  /** 尺寸档位；默认 md，不改变既有调用方类名与视觉。 */
  size?: EmptyStateSize;
  /** 根节点语义：错误空态传 alert，加载/状态说明传 status。 */
  role?: "alert" | "status";
  /** 需要参与文档大纲时传 h3；默认 div（不制造多余标题层级）。 */
  titleAs?: "div" | "h3";
  className?: string;
  /** 渲染到根节点的 data-testid；用于替换手写 `.empty-state` 时保持测试锚点。 */
  testId?: string;
}

export default function EmptyState({
  title,
  hint,
  icon,
  action,
  secondaryAction,
  children,
  framed = false,
  layout = "stack",
  glow = false,
  size = "md",
  role,
  titleAs = "div",
  className,
  testId,
}: EmptyStateProps) {
  const TitleTag = titleAs;
  // md 是既有默认值：不追加类名，保持旧调用方的 DOM 与视觉完全不变。
  const sizeClass = size === "md" ? "" : ` is-${size}`;
  const layoutClass = layout === "inline" ? " is-inline" : "";
  const glowClass = glow ? " is-glow" : "";
  return (
    <div
      className={`empty-state${framed ? " is-framed" : ""}${sizeClass}${layoutClass}${glowClass}${className ? ` ${className}` : ""}`}
      role={role}
      data-testid={testId}
    >
      {icon ? (
        <div className="empty-icon" aria-hidden="true">
          {icon}
        </div>
      ) : null}
      {title ? <TitleTag className="empty-title">{title}</TitleTag> : null}
      {hint ? <div className="empty-hint">{hint}</div> : null}
      {action ? <div className="empty-action">{action}</div> : null}
      {secondaryAction ? (
        <div className="empty-action empty-action--secondary">{secondaryAction}</div>
      ) : null}
      {children}
    </div>
  );
}
