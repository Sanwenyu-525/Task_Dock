//! 工作空间状态渲染统一入口（2026-11-28，UI 治理 02 §3）。
//!
//! 背景：小说与通用工作空间里的状态块大多是手写 `div.ws-state`，只有色调差异，
//! 结果「搜索无结果」「初始无数据」「加载失败」都落到同一句「暂无内容」，
//! 用户无法判断下一步该做什么。本组件把**状态语义**与视觉解耦：
//! - `kind` 决定语义、角色与徽标，不决定业务文案；
//! - 文案和动作由调用方传入（公共组件不持有领域状态、不调领域 IPC）；
//! - 空数据 / 无结果 / 未接入 / 加载失败 / 只读互不复用同一文案。
//!
//! 与 `EmptyState` 的关系：页面级大空态继续用 `EmptyState`（同一套视觉）；
//! 本组件补的是「状态分类 + 行内密度 + 语义徽标」，不新建第二套皮肤。

import type { ReactNode } from "react";
import Spinner from "./Spinner";
import "./workspace-state.css";

export type WorkspaceStateKind =
  | "no-data"
  | "no-results"
  | "no-selection"
  | "loading"
  | "refreshing"
  | "error"
  | "stale-error"
  | "unavailable"
  | "permission"
  | "archived"
  | "prerequisite";

type Tone = "muted" | "warn" | "error" | "info";

const KIND_META: Record<
  WorkspaceStateKind,
  { tone: Tone; badge?: string; role: "alert" | "status"; busy?: boolean }
> = {
  "no-data": { tone: "muted", role: "status" },
  "no-results": { tone: "muted", role: "status" },
  "no-selection": { tone: "muted", role: "status" },
  loading: { tone: "muted", role: "status", busy: true },
  refreshing: { tone: "info", role: "status", busy: true },
  error: { tone: "error", role: "alert" },
  "stale-error": { tone: "warn", role: "status" },
  unavailable: { tone: "muted", role: "status", badge: "未接入" },
  permission: { tone: "warn", role: "status", badge: "无权限" },
  archived: { tone: "info", role: "status", badge: "只读" },
  prerequisite: { tone: "warn", role: "status", badge: "缺少前置" },
};

/** 进行中的状态才画加载环：空数据、失败等静止状态不加动画，避免「还在转」的误读。 */
const BUSY_KINDS: ReadonlySet<WorkspaceStateKind> = new Set(["loading", "refreshing"]);

/** 状态块外观（docs/ui-themes/26 §16 选型）：default 经典居中；bar 横向内联条；floating 柔光浮卡；dashed 虚线落区。 */
export type WorkspaceStateAppearance = "default" | "bar" | "floating" | "dashed";

export interface WorkspaceStateProps {
  kind: WorkspaceStateKind;
  /** 一句话说明「当前发生什么」。必填：禁止用「暂无内容」兜底所有状态。 */
  title: string;
  /** 为什么为空、缺少什么前置条件；刷新失败时说明展示的是旧数据。 */
  hint?: ReactNode;
  /** 一个主要下一步动作；没有可执行动作时不要传无效按钮。 */
  action?: ReactNode;
  /** 行内密度：工具栏 / 卡片内的单行提示；默认块级。 */
  density?: "block" | "inline";
  /** 视觉外观；默认 `default`（居中的状态块）。 */
  appearance?: WorkspaceStateAppearance;
  icon?: ReactNode;
  className?: string;
  testId?: string;
}

export default function WorkspaceState({
  kind,
  title,
  hint,
  action,
  density = "block",
  appearance = "default",
  icon,
  className,
  testId,
}: WorkspaceStateProps) {
  const meta = KIND_META[kind];
  const full = `ws-state ws-state--${density}${
    appearance === "default" ? "" : ` ws-state--${appearance}`
  }${className ? ` ${className}` : ""}`;

  return (
    <div
      className={full}
      data-state={kind}
      data-tone={meta.tone}
      data-appearance={appearance}
      role={meta.role}
      // status 语义显式声明 polite live region（05 §6.1）：刷新/过期提示出现时
      // 由读屏软件播报，不打断用户；alert 语义自带 assertive，不重复声明。
      aria-live={meta.role === "status" ? "polite" : undefined}
      aria-busy={meta.busy || undefined}
      data-testid={testId}
    >
      {meta.badge ? <span className="ws-badge ws-state__badge">{meta.badge}</span> : null}
      {BUSY_KINDS.has(kind) ? (
        <span className="ws-state__spinner">
          <Spinner size={density === "inline" ? "sm" : "lg"} tone={kind === "refreshing" ? "brand" : "muted"} />
        </span>
      ) : null}
      {icon ? <span className="ws-state__icon" aria-hidden="true">{icon}</span> : null}
      <span className="ws-state__body">
        <span className="ws-state__title">{title}</span>
        {hint ? <span className="ws-state__hint">{hint}</span> : null}
      </span>
      {action ? <span className="ws-state__action">{action}</span> : null}
    </div>
  );
}
