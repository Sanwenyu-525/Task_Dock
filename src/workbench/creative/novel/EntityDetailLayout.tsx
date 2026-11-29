//! 世界观条目只读详情的共享骨架（2026-11-29）。
//!
//! 背景：地点 / 势力 / 物品 / 能力 / 历史事件五类详情此前各自维护一份几乎相同的
//! 两栏骨架（grid + 头部 + 卡片 + 字段表 + 章节行），列宽、断点与占位样式重复五份，
//! 任一页修正都要改五处。本文件只收「骨架」：布局、头部、卡片、字段表、章节行；
//! 类型专属区块（成员、关联关系、影响、时间线、同类条目等）仍留在各视图。
//!
//! 边界：
//! - 只在 `creative/novel` 内部复用，不进入 `src/components/ui`，不新建平行组件体系；
//! - 不持有业务状态、不调 IPC；数据与写入口仍由 WorldviewPanel 传入；
//! - 颜色 / 间距 / 字号 / 圆角全部走语义 Token（entityDetail.css）；
//! - 无字段一律走 `placeholder` 文案，不编造数据。

import type { ReactNode } from "react";
import { Pencil } from "lucide-react";
import type { ChapterRefGroup } from "./settingDetailProps";
import "./entityDetail.css";

export interface EntityDetailLayoutProps {
  main: ReactNode;
  rail?: ReactNode;
}

/** 主栏 + 右栏；窄容器（ui-page ≤1100）右栏落到主栏下方。 */
export function EntityDetailLayout({ main, rail }: EntityDetailLayoutProps) {
  return (
    <div className="novel-entity-layout">
      <div className="novel-entity-main">{main}</div>
      {rail ? <aside className="novel-entity-rail">{rail}</aside> : null}
    </div>
  );
}

export interface EntityDetailHeaderProps {
  /** 条目的 kind，用于复用 novel.css 的类型色板。 */
  kind: string;
  icon: ReactNode;
  name: string;
  kindLabel: string;
  /** 头部元信息行（类型 / 章节引用 / 派生计数等）。 */
  meta?: ReactNode;
  archived: boolean;
  editLabel: string;
  onEdit: () => void;
}

/** 五类详情共用头部：类型图标 + 名称/类型 + 元信息 + 编辑入口 + 归档只读说明。 */
export function EntityDetailHeader({
  kind,
  icon,
  name,
  kindLabel,
  meta,
  archived,
  editLabel,
  onEdit,
}: EntityDetailHeaderProps) {
  return (
    <header className="novel-entity-card novel-entity-head">
      <span
        className="novel-row-kind-icon novel-entity-cover"
        data-kind={kind}
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="novel-entity-head-id">
        <div className="novel-entity-title-row">
          <strong className="novel-entity-title">{name}</strong>
          <span className="novel-chip">{kindLabel}</span>
        </div>
        {meta ? <div className="novel-entity-meta">{meta}</div> : null}
      </div>
      <div className="novel-entity-actions">
        <button
          type="button"
          className="novel-btn-ghost"
          disabled={archived}
          aria-label={editLabel}
          aria-disabled={archived}
          onClick={onEdit}
        >
          <Pencil size={13} aria-hidden="true" />
          编辑
        </button>
        {archived ? (
          <span className="novel-entity-placeholder">项目已归档，当前为只读状态</span>
        ) : null}
      </div>
    </header>
  );
}

/** 头部元信息项：图标 + 文案；文案中的无字段取值由调用方用占位 span 标注。 */
export function EntityMetaItem({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="novel-entity-meta-item">
      {icon}
      {children}
    </span>
  );
}

export interface EntityDetailCardProps {
  title: ReactNode;
  /** 标题右侧口径说明（同类范围 / 章数 / 匹配规则）。 */
  hint?: ReactNode;
  ariaLabel?: string;
  className?: string;
  children: ReactNode;
}

/** 详情卡片：标题区 + 内容区；纯布局，不决定内容真假。 */
export function EntityDetailCard({
  title,
  hint,
  ariaLabel,
  className,
  children,
}: EntityDetailCardProps) {
  return (
    <section
      className={`novel-entity-card${className ? ` ${className}` : ""}`}
      aria-label={ariaLabel ?? (typeof title === "string" ? title : undefined)}
    >
      <header className="novel-entity-card-head">
        <h3 className="novel-entity-card-title">{title}</h3>
        {hint ? <span className="novel-entity-hint">{hint}</span> : null}
      </header>
      {children}
    </section>
  );
}

/** 字段表：字段名 + 取值；五类详情共享同一列宽与断点。 */
export function EntityFieldList({ children }: { children: ReactNode }) {
  return <dl className="novel-entity-fields">{children}</dl>;
}

export interface EntityFieldProps {
  label: string;
  /** 字段名前的状态圆点 / 图标（可访问性交给字段名文本，图标本身 aria-hidden）。 */
  labelIcon?: ReactNode;
  /** 无真实取值：渲染「暂未提供」并降级为占位色。 */
  placeholder?: boolean;
  children?: ReactNode;
}

/** 单个字段行；`placeholder` 时未传 children 自动写「暂未提供」。 */
export function EntityField({ label, labelIcon, placeholder = false, children }: EntityFieldProps) {
  return (
    <div className="novel-entity-field">
      <dt>
        {labelIcon}
        {label}
      </dt>
      <dd className={placeholder ? "novel-entity-placeholder" : undefined}>
        {children ?? "暂未提供"}
      </dd>
    </div>
  );
}

/** 出场 / 关联章节行：按章节去重并保持全书顺序（排序由 settingDetailProps 负责）。 */
export function EntityChapterList({ chapters }: { chapters: ChapterRefGroup[] }) {
  if (chapters.length === 0) return null;
  return (
    <ul className="novel-entity-chapter-list">
      {chapters.map((chapter) => (
        <li key={chapter.key} className="novel-entity-chapter-row">
          <span className="novel-entity-chapter-title">{chapter.label}</span>
          {chapter.note ? (
            <span className="novel-entity-chapter-note">{chapter.note}</span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
