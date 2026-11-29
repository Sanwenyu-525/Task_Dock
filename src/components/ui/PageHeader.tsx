//! 页面内容区标题区（2026-11-29，UI 治理 §7.1 / §5.4）。
//!
//! 结构：上下文（Eyebrow / 面包屑）→ 标题 → 副标题 → 次操作 + 主操作。
//! 只做布局与语义，不持有业务状态、不调 IPC。
//!
//! 与 `WorkbenchPageHeader` 的分工：
//! - `WorkbenchPageHeader`（外壳）负责项目 / 模块级页头（图标块 + 标题 + 动作），
//!   已由工作台外壳渲染，页面不得重复项目名与模块导航；
//! - 本组件是页面内容区的标题区，供业务页统一标题层级与主次操作，不重复项目上下文。

import type { ReactNode } from "react";

export interface PageHeaderProps {
  /** 页面唯一主标题。 */
  title: ReactNode;
  /** 一句话说明页面目的，最多两行。 */
  subtitle?: ReactNode;
  /** 标题上方的上下文：面包屑 / Eyebrow / 计数。 */
  context?: ReactNode;
  /** 主操作；最多一个视觉主按钮。 */
  primary?: ReactNode;
  /** 次操作；渲染在主操作左侧，使用次级 / ghost 样式。 */
  secondary?: ReactNode;
  /** 标题层级；默认 h2，需要参与文档大纲时按页面调整。 */
  titleAs?: "h1" | "h2";
  className?: string;
  testId?: string;
}

export default function PageHeader({
  title,
  subtitle,
  context,
  primary,
  secondary,
  titleAs = "h2",
  className,
  testId,
}: PageHeaderProps) {
  const TitleTag = titleAs;
  return (
    <header className={`ui-page-header${className ? ` ${className}` : ""}`} data-testid={testId}>
      <div className="ui-page-header__main">
        {context ? <div className="ui-page-header__context">{context}</div> : null}
        <TitleTag className="ui-page-header__title">{title}</TitleTag>
        {subtitle ? <p className="ui-page-header__subtitle">{subtitle}</p> : null}
      </div>
      {primary || secondary ? (
        <div className="ui-page-header__actions">
          {secondary ? <div className="ui-page-header__secondary">{secondary}</div> : null}
          {primary ? <div className="ui-page-header__primary">{primary}</div> : null}
        </div>
      ) : null}
    </header>
  );
}
