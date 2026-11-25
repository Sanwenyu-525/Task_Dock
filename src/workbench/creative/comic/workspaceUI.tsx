//! 漫剧工作空间布局基元：统一「工作区标题 + 面板 + 滚动区 + 空态」，
//! 让各业务模块只关心内容，不再各写一套边距、边框和滚动规则。
//!
//! 仅做展示层组织，不持有业务状态、不改变任何 IPC/持久化行为。

import type { ReactNode } from "react";

/** 页面级工作区：标题区固定，主体区域独立占满剩余高度。 */
export function ComicWorkspace({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={`comic-workspace${className ? ` ${className}` : ""}`}>
      {children}
    </div>
  );
}

/** 工作区标题：eyebrow 是对象类型，title 是当前对象，meta 是关键状态。 */
export function ComicWorkspaceHeader({
  eyebrow,
  title,
  meta,
  actions,
  description,
}: {
  eyebrow: string;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  description?: ReactNode;
}) {
  return (
    <header className="comic-workspace-header">
      <div className="comic-workspace-heading">
        <span className="comic-workspace-eyebrow">{eyebrow}</span>
        <h2>{title}</h2>
        {meta ? <div className="comic-workspace-meta">{meta}</div> : null}
        {description ? <p className="comic-workspace-description">{description}</p> : null}
      </div>
      {actions ? <div className="comic-workspace-actions">{actions}</div> : null}
    </header>
  );
}

/** 一块有边界的生产面板；滚动只发生在 body 内。 */
export function ComicPanel({
  title,
  meta,
  actions,
  children,
  className,
  bodyClassName,
  muted = false,
  ariaLabel,
}: {
  title?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
  muted?: boolean;
  ariaLabel?: string;
}) {
  return (
    <section
      className={`comic-panel${muted ? " is-muted" : ""}${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel}
    >
      {title || meta || actions ? (
        <header className="comic-panel-head">
          <div className="comic-panel-heading">
            {title ? <h3>{title}</h3> : null}
            {meta ? <span className="comic-panel-meta">{meta}</span> : null}
          </div>
          {actions ? <div className="comic-panel-actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className={`comic-panel-body${bodyClassName ? ` ${bodyClassName}` : ""}`}>
        {children}
      </div>
    </section>
  );
}

/** 工作区主体网格。右侧检查器只在真正需要时出现。 */
export function ComicWorkbench({
  sidebar,
  children,
  inspector,
  className,
}: {
  sidebar?: ReactNode;
  children: ReactNode;
  inspector?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`comic-workbench${sidebar ? " has-sidebar" : ""}${
        inspector ? " has-inspector" : ""
      }${className ? ` ${className}` : ""}`}
    >
      {sidebar ? <div className="comic-workbench-sidebar">{sidebar}</div> : null}
      <div className="comic-workbench-main">{children}</div>
      {inspector ? <div className="comic-workbench-inspector">{inspector}</div> : null}
    </div>
  );
}

/** 统一的次要空态：说明下一步做什么，不留大片无意义空白。 */
export function ComicEmpty({
  title,
  hint,
  action,
}: {
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="comic-empty">
      <strong>{title}</strong>
      {hint ? <span>{hint}</span> : null}
      {action ? <div className="comic-empty-action">{action}</div> : null}
    </div>
  );
}

/** 紧凑指标，只用于真实统计，不承载装饰性数字；传 onClick 时成为真实模块入口。 */
export function ComicMetric({
  label,
  value,
  suffix,
  onClick,
}: {
  label: string;
  value: ReactNode;
  suffix?: string;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span>{label}</span>
      <strong>
        {value}
        {suffix ? <em>{suffix}</em> : null}
      </strong>
    </>
  );
  if (onClick) {
    return (
      <button type="button" className="comic-metric is-link" onClick={onClick}>
        {content}
      </button>
    );
  }
  return <div className="comic-metric">{content}</div>;
}
