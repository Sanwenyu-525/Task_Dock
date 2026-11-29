//! 业务页面面板外壳（2026-11-29，UI 治理 §5.4）。
//!
//! 只做布局与语义：标题栏 / 操作栏 / 工具栏 / 可滚动内容区 / loading|error|empty 三态。
//! 不持有业务状态、不调 IPC；状态文案由调用方经 `stateContent` 传入（推荐复用
//! `WorkspaceState` / `EmptyState`），未传时才给通用兜底文案。
//!
//! 与既有实现的分工：
//! - `PanelKit` 是胶囊窗口专用（拖拽热区、`cap-*`、PanelCloseProvider），不复用；
//! - `.ui-panel` 此前不存在，本组件是业务页面唯一面板壳，页面不再自写标题栏 + 滚动区。

import type { ReactNode } from "react";
import WorkspaceState from "./WorkspaceState";

export type WorkspacePanelState = "loading" | "error" | "empty";

const STATE_FALLBACK: Record<
  WorkspacePanelState,
  { kind: "loading" | "error" | "no-data"; title: string }
> = {
  loading: { kind: "loading", title: "正在加载…" },
  error: { kind: "error", title: "加载失败" },
  empty: { kind: "no-data", title: "这里还没有内容" },
};

export interface WorkspacePanelProps {
  /** 面板标题；默认渲染为 h3，可按页面层级调整。 */
  title: ReactNode;
  subtitle?: ReactNode;
  /** 标题栏右侧操作；最多一个视觉主操作。 */
  actions?: ReactNode;
  /** 标题栏与内容之间的工具栏（搜索 / 筛选 / 视图切换）。 */
  toolbar?: ReactNode;
  children?: ReactNode;
  /** 三态；设置后内容区不渲染 children。 */
  state?: WorkspacePanelState;
  /** 三态内容；未传时使用通用兜底文案。 */
  stateContent?: ReactNode;
  titleAs?: "h2" | "h3" | "h4";
  className?: string;
  bodyClassName?: string;
  testId?: string;
}

export default function WorkspacePanel({
  title,
  subtitle,
  actions,
  toolbar,
  children,
  state,
  stateContent,
  titleAs = "h3",
  className,
  bodyClassName,
  testId,
}: WorkspacePanelProps) {
  const TitleTag = titleAs;
  const fallback = state ? STATE_FALLBACK[state] : null;

  return (
    <section
      className={`workspace-panel${className ? ` ${className}` : ""}`}
      data-state={state}
      aria-busy={state === "loading" || undefined}
      data-testid={testId}
    >
      <header className="workspace-panel__head">
        <div className="workspace-panel__heading">
          <TitleTag className="workspace-panel__title">{title}</TitleTag>
          {subtitle ? <p className="workspace-panel__subtitle">{subtitle}</p> : null}
        </div>
        {actions ? <div className="workspace-panel__actions">{actions}</div> : null}
      </header>
      {toolbar ? <div className="workspace-panel__toolbar">{toolbar}</div> : null}
      <div className={`workspace-panel__body${bodyClassName ? ` ${bodyClassName}` : ""}`}>
        {state && fallback
          ? stateContent ?? <WorkspaceState kind={fallback.kind} title={fallback.title} />
          : children}
      </div>
    </section>
  );
}
