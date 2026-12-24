//! 卷行（公共组件）：卷章结构列表中一个分卷的折叠标题行 —— 圆形箭头底座 + 卷名 + 章节统计。
//!
//! 外观（docs/ui-themes/26 §19 选型：D 箭头圆底座）：
//! - 悬停：只点亮 20px 圆形箭头底座（5% 强调柔底 + 30% 强调内描边 + 强调色图标），
//!   卷名转强调色；不铺整行底色，避免与下方章节行的悬停 / 选中态抢层级；
//! - 选中（`active` = 卷内含当前章）：不常驻高亮，只在「已折叠」时给箭头底座
//!   `--accent-soft` 常驻弱提示 + 卷名前 5px 强调圆点；展开后自动消失
//!   （当前章由章节行的选中态承担，同一信息不重复编码）。
//!
//! 行为统一：`expanded` 对应 `data-open="true|false"` 与 `aria-expanded`；
//! 折叠时箭头旋转 -90°。样式在 `volume-row.css`。

import { ChevronDown } from "lucide-react";

import "./volume-row.css";

export interface VolumeRowProps {
  /** 卷名（纯文本；超长省略并保留 title 提示） */
  title: string;
  /** 右侧统计文案（如「2 章 · 345 字」）；省略时不渲染 */
  meta?: string;
  /** 是否展开，默认 true；折叠时箭头旋转 -90° */
  expanded?: boolean;
  /** 卷内含当前章：只在折叠态给出弱提示，展开时不出现 */
  active?: boolean;
  /** 折叠内容区域 id（写入 `aria-controls`） */
  controlsId?: string;
  disabled?: boolean;
  className?: string;
  onToggle?: () => void;
}

export default function VolumeRow({
  title,
  meta,
  expanded = true,
  active = false,
  controlsId,
  disabled = false,
  className,
  onToggle,
}: VolumeRowProps) {
  const collapsedHint = active && !expanded;
  return (
    <button
      type="button"
      className={`ui-volume-row${className ? ` ${className}` : ""}`}
      data-open={expanded ? "true" : "false"}
      data-active={active ? "true" : "false"}
      aria-expanded={expanded}
      aria-controls={controlsId}
      disabled={disabled}
      onClick={onToggle}
    >
      <ChevronDown size={14} className="ui-volume-row-chevron" aria-hidden="true" />
      <span className="ui-volume-row-dot" aria-hidden="true" />
      <span className="ui-volume-row-title" title={title}>
        {title}
      </span>
      {meta ? (
        <span className="ui-volume-row-meta">
          {collapsedHint ? <span className="ui-volume-row-hint">（含当前章）</span> : null}
          {meta}
        </span>
      ) : null}
    </button>
  );
}