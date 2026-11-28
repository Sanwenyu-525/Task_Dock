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

export interface EmptyStateProps {
  /** 可选：只有一句说明、没有独立标题的空态可省略。 */
  title?: string;
  hint?: ReactNode;
  icon?: ReactNode;
  action?: ReactNode;
  /** 追加在标题/说明/操作之后的自定义内容：多段说明、次操作、错误块。
   *  只扩展插槽顺序，不引入第二套空态视觉；版面仍由 `.empty-state` 承担。 */
  children?: ReactNode;
  /** 添加类空态：虚线描边 + 近白底，与「筛选为空」区分。 */
  framed?: boolean;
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
  children,
  framed = false,
  role,
  titleAs = "div",
  className,
  testId,
}: EmptyStateProps) {
  const TitleTag = titleAs;
  return (
    <div
      className={`empty-state${framed ? " is-framed" : ""}${className ? ` ${className}` : ""}`}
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
      {children}
    </div>
  );
}
