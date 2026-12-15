//! 分区卡（公共组件）：分区标题行 + 可折叠内容 + 行卡列表的看板容器。
//!
//! 两种堆叠方式由 `surface` 决定，token 完全一致，只差两处声明：
//! - `card`（默认，生产口径）：分区是一张白卡面（`.surface-card`），行卡透明底 + 1px 描边；
//! - `sunken`（候选）：分区换成下沉底色，行卡改成白卡面，从凹槽里“浮”出来。
//!
//! 与 `grouping/GroupSection` 的分工：那边是带拖拽落点、空态/错误态/加载态的业务容器，
//! 这里只管堆叠方式与排版；不读写 Store、不注册 IPC、不发起请求。

import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import "./groupBoardSection.css";

/** 分区卡内部的一行（网址 / 文件 / 任意条目）。 */
export interface GroupBoardRow {
  /** 稳定键，仅用于 React 列表。 */
  id: string;
  /** 主标题，单行省略。 */
  title: string;
  /** 辅助信息（域名、路径、时间），字号低于标题，单行省略。 */
  subtitle?: string;
  /** 行首图形（favicon、色块或图标）；缺省时用标题首字母占位。 */
  leading?: ReactNode;
  /** 行尾操作（收藏、更多等），由调用方注入。 */
  actions?: ReactNode;
}

/** 分区卡的两种堆叠方式。 */
export type GroupBoardSurface = "card" | "sunken";

export interface GroupBoardSectionProps {
  /** 分区名称。 */
  title: string;
  /** 计数文案，如「3 个网址」；右对齐显示在标题行。 */
  countLabel?: string;
  /** 分区图标（着色由调用方决定）。 */
  icon?: ReactNode;
  /** 标题行右侧操作区（添加、打开全部、更多），与折叠触发按钮分离。 */
  actions?: ReactNode;
  /** 行卡数据；为空且没有 children 时显示空态提示。 */
  rows?: GroupBoardRow[];
  /** 空态提示文案。 */
  emptyHint?: string;
  /** 堆叠方式：`card` 白卡面（默认），`sunken` 下沉底 + 白卡面行。 */
  surface?: GroupBoardSurface;
  /** 非受控初始折叠状态。 */
  defaultCollapsed?: boolean;
  /** 外层附加 class。 */
  className?: string;
  /** 自定义内容，优先于 `rows` 渲染。 */
  children?: ReactNode;
}

export function GroupBoardSection({
  title,
  countLabel,
  icon,
  actions,
  rows,
  emptyHint = "这个分区还没有内容",
  surface = "card",
  defaultCollapsed = false,
  className,
  children,
}: GroupBoardSectionProps) {
  const autoId = useId();
  const bodyId = `group-board-body-${autoId.replace(/[:]/g, "")}`;
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const hasRows = (rows?.length ?? 0) > 0;

  return (
    <section
      className={`group-board-section group-board-section--${surface}${
        surface === "card" ? " surface-card" : ""
      }${collapsed ? " is-collapsed" : ""}${className ? ` ${className}` : ""}`}
      data-section-surface={surface}
      aria-label={`分区：${title}`}
    >
      <div className="group-board-section-head">
        <button
          type="button"
          className="group-board-section-toggle"
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          onClick={() => setCollapsed((value) => !value)}
        >
          <span className="group-board-section-chevron" aria-hidden="true">
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </span>
          {icon ? (
            <span className="group-board-section-icon" aria-hidden="true">
              {icon}
            </span>
          ) : null}
          <span className="group-board-section-name">{title}</span>
          {countLabel ? <span className="group-board-section-count">{countLabel}</span> : null}
        </button>
        {actions ? <div className="group-board-section-actions">{actions}</div> : null}
      </div>
      <div className="group-board-section-body" id={bodyId} hidden={collapsed}>
        {collapsed ? null : hasRows ? (
          <ul className="group-board-rows">
            {rows?.map((row) => (
              <li className="group-board-row" key={row.id}>
                <span className="group-board-row-leading">
                  {row.leading ?? (
                    <span className="group-board-row-mark" aria-hidden="true">
                      {row.title.slice(0, 1).toUpperCase()}
                    </span>
                  )}
                </span>
                <span className="group-board-row-text">
                  <span className="group-board-row-title">{row.title}</span>
                  {row.subtitle ? (
                    <span className="group-board-row-subtitle">{row.subtitle}</span>
                  ) : null}
                </span>
                {row.actions ? <span className="group-board-row-actions">{row.actions}</span> : null}
              </li>
            ))}
          </ul>
        ) : children ? (
          children
        ) : (
          <p className="group-board-section-empty">{emptyHint}</p>
        )}
      </div>
    </section>
  );
}

/** 白卡面分区卡：分区浮在页面底上，行卡透明底 + 描边（生产口径）。 */
export function GroupBoardCard(props: GroupBoardSectionProps) {
  return <GroupBoardSection {...props} surface="card" />;
}

/** 下沉底分区卡：分区是凹槽，行卡换成白卡面浮起来。 */
export function GroupBoardSunken(props: GroupBoardSectionProps) {
  return <GroupBoardSection {...props} surface="sunken" />;
}