//! 通用可折叠分区容器：标题 / 图标 / 计数 / 操作插槽 / 内容区 / 空态与加载态。
//!
//! 只负责呈现和交互（折叠、落点高亮、无障碍属性）；内容渲染、数据读取与
//! 打开网址 / 投递文件等动作全部由业务层通过 children 与 headerActions 注入。

import type { DragEvent, ReactNode } from "react";
import { AlertTriangle, ChevronDown, ChevronRight } from "lucide-react";
import Spinner from "../components/ui/Spinner";

import type { GroupColorToken, GroupIconKey } from "../lib/contracts/models/grouping";
import { groupColorClass, groupIcon } from "./visuals";

export interface GroupSectionProps {
  /** 稳定分区 ID（折叠状态与拖拽目标都以它为键）。 */
  id: string;
  name: string;
  iconKey: GroupIconKey;
  colorToken: GroupColorToken;
  builtin?: boolean;
  collapsed: boolean;
  contentId: string;
  /** 标题旁的主计数文案，如「3 个文件」「5 个网址」。 */
  countLabel: string;
  /** 标题无障碍描述（包含计数与辅助信息）。 */
  ariaLabel: string;
  /** 次要说明，如「2 个文件夹（固定区）」。 */
  secondaryLabel?: string;
  loading?: boolean;
  error?: string | null;
  hasItems: boolean;
  emptyTitle: string;
  emptyHint: string;
  emptyAction?: ReactNode;
  loadingTitle?: string;
  loadingHint?: string;
  errorTitle?: string;
  onToggle: () => void;
  /** 标题右侧操作区（加载更多 / 打开全部 / 添加网址 / 拖拽提示）。 */
  headerActions?: ReactNode;
  /** 内部拖拽当前命中。 */
  dropTarget?: boolean;
  /** 外部文件拖入当前命中。 */
  externalDropTarget?: boolean;
  /** DOM class 前缀，默认 `group-section`；`shelf-group` 可复用暂存架既有样式。 */
  classPrefix?: string;
  /** 外层 section class，默认 `group-section`。 */
  sectionClassName?: string;
  /** 额外的 data 属性（如 data-shelf-group-id）。 */
  dataAttributes?: Record<string, string>;
  /** 原生拖拽落点事件（业务层只在这里提交落点，不在 pointermove 写库）。 */
  dropHandlers?: {
    onDragOver?: (event: DragEvent<HTMLElement>) => void;
    onDragLeave?: (event: DragEvent<HTMLElement>) => void;
    onDrop?: (event: DragEvent<HTMLElement>) => void;
  };
  children: ReactNode;
}

export default function GroupSection({
  id,
  name,
  iconKey,
  colorToken,
  builtin,
  collapsed,
  contentId,
  countLabel,
  ariaLabel,
  secondaryLabel,
  loading,
  error,
  hasItems,
  emptyTitle,
  emptyHint,
  emptyAction,
  loadingTitle = "正在读取此分区…",
  loadingHint = "读取完成后会自动显示该分区的内容",
  errorTitle = "分区读取失败",
  onToggle,
  headerActions,
  dropTarget,
  externalDropTarget,
  classPrefix = "group-section",
  sectionClassName = "group-section",
  dataAttributes,
  dropHandlers,
  children,
}: GroupSectionProps) {
  const Icon = groupIcon(iconKey);
  return (
    <section
      className={`${sectionClassName}${dropTarget ? " is-drop-target" : ""}${
        externalDropTarget ? " is-external-drop-target" : ""
      }${collapsed ? " is-collapsed" : ""}`}
      aria-label={`分区：${name}`}
      {...dataAttributes}
      data-group-id={id}
      onDragOver={dropHandlers?.onDragOver}
      onDragLeave={dropHandlers?.onDragLeave}
      onDrop={dropHandlers?.onDrop}
    >
      <div className={`${classPrefix}-section-head`}>
        <button
          type="button"
          className={`${classPrefix}-section-toggle`}
          aria-expanded={!collapsed}
          aria-controls={contentId}
          aria-label={ariaLabel}
          onClick={onToggle}
        >
          <span className={`${classPrefix}-section-chevron`} aria-hidden="true">
            {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          </span>
          <span className={`${classPrefix}-color-dot ${groupColorClass(colorToken)}`}>
            <Icon size={15} aria-hidden="true" />
          </span>
          <span className={`${classPrefix}-section-name`}>{name}</span>
          {builtin && <span className={`${classPrefix}-builtin`}>内置</span>}
          <span className={`${classPrefix}-section-count`}>
            {loading ? "读取中…" : countLabel}
          </span>
          {secondaryLabel && (
            <span className={`${classPrefix}-section-folders`}>{secondaryLabel}</span>
          )}
        </button>
        <div className={`${classPrefix}-section-actions`}>{headerActions}</div>
      </div>
      <div id={contentId} className={`${classPrefix}-section-content`} hidden={collapsed}>
        {collapsed ? null : error ? (
          <div className={`${classPrefix}-empty is-error`} role="alert">
            <span className={`${classPrefix}-empty-icon`} aria-hidden="true">
              <AlertTriangle size={18} />
            </span>
            <p className={`${classPrefix}-empty-title`}>{errorTitle}</p>
            <p className={`${classPrefix}-empty-hint`}>{error}</p>
          </div>
        ) : loading && !hasItems ? (
          <div className={`${classPrefix}-empty is-loading`} role="status" aria-live="polite">
            <span className={`${classPrefix}-empty-icon`} aria-hidden="true">
              <Spinner size={18} />
            </span>
            <p className={`${classPrefix}-empty-title`}>{loadingTitle}</p>
            <p className={`${classPrefix}-empty-hint`}>{loadingHint}</p>
          </div>
        ) : hasItems ? (
          children
        ) : (
          <div className={`${classPrefix}-empty`} role="status">
            <span className={`${classPrefix}-empty-icon`} aria-hidden="true">
              <Icon size={18} />
            </span>
            <p className={`${classPrefix}-empty-title`}>{emptyTitle}</p>
            <p className={`${classPrefix}-empty-hint`}>{emptyHint}</p>
            {emptyAction}
          </div>
        )}
      </div>
    </section>
  );
}
