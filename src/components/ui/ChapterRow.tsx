//! 卷章行（公共组件）：卷章结构列表中的单章条目 —— 状态圆点 + 标题 + 字数（+「当前」徽标）。
//!
//! 外观（docs/ui-themes/26 §18 选型）：
//! - default：柔底 + 强调圆点（原小说概览基线）；
//! - outline：描边胶囊（C）—— 悬停 30% 强调描边 + 5% 轻染，当前章 100% 强调描边 + 柔底；
//! - badge：当前章徽标（D）—— 渐变柔底 + 22% 内描边 + 光环圆点 + 右侧「当前」徽标。
//!
//! 行为统一：`current` 对应 `data-current="true"` 与 `aria-current="true"`；
//! 悬停与当前态叠加时底色再加深一档，提示「可点」。样式在 `chapter-row.css`。

import "./chapter-row.css";

export type ChapterRowAppearance = "default" | "outline" | "badge";

export interface ChapterRowProps {
  /** 章节标题（纯文本；超长省略并保留 title 提示） */
  title: string;
  /** 右侧字数文案（如「345 字」「未写」）；省略时不渲染 */
  words?: string;
  /** 未写字数：字数文字转警示色（与 `words="未写"` 搭配） */
  empty?: boolean;
  /** 当前写作章（上次停笔 / 最近保存的那一章） */
  current?: boolean;
  /** badge 外观下的徽标文字，默认「当前」；纯装饰，读屏走 aria-current */
  currentLabel?: string;
  /** 视觉外观；默认 `default`。小说概览选 `outline`（描边胶囊） */
  appearance?: ChapterRowAppearance;
  disabled?: boolean;
  className?: string;
  onClick?: () => void;
}

export default function ChapterRow({
  title,
  words,
  empty = false,
  current = false,
  currentLabel = "当前",
  appearance = "default",
  disabled = false,
  className,
  onClick,
}: ChapterRowProps) {
  return (
    <button
      type="button"
      className={`ui-chapter-row${
        appearance === "default" ? "" : ` ui-chapter-row--${appearance}`
      }${className ? ` ${className}` : ""}`}
      data-current={current ? "true" : "false"}
      data-appearance={appearance}
      aria-current={current ? "true" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="ui-chapter-row-dot" aria-hidden="true" />
      <span className="ui-chapter-row-title" title={title}>
        {title}
      </span>
      <span className="ui-chapter-row-right">
        {appearance === "badge" ? (
          <span className="ui-chapter-row-badge" aria-hidden="true">
            {currentLabel}
          </span>
        ) : null}
        {words ? (
          <span className="ui-chapter-row-words" data-empty={empty ? "true" : "false"}>
            {words}
          </span>
        ) : null}
      </span>
    </button>
  );
}