//! 单选下拉（Select-Only Combobox 模式）。
//!
//! 焦点始终留在触发按钮上，展开态用 `aria-activedescendant` 指向当前高亮项，
//! 因此键盘用户不会在 DOM 焦点与视觉高亮之间「掉队」。
//!
//! 行为：点击展开/收起 · 外部点击关闭 · Escape 只关本层 · ↑↓ 导航 ·
//! Enter/Space 选择 · Home/End 跳首尾 · Tab 正常离开 · 禁用项不可选。

import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { ChevronDown, Check } from "lucide-react";
import type { Placement } from "@floating-ui/react";
import Popover from "./Popover";
import { scrollIntoViewIfNeeded } from "./overlay";
import { useListNavigation } from "./useListNavigation";
import { t as i18n } from "../../i18n";

export interface SelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
  icon?: ReactNode;
  hint?: string;
  /** 分组标题：仅 `Combobox` 的 `appearance="command"` 用于渲染分组小标题。 */
  group?: string;
}

/** 下拉外观变体（2026-12-18 视觉选型，四案全部保留）：
 *  classic = A 经典同宽 · island = B 浮岛胶囊 · chips = D 分段胶囊（C 搜索分组见 Combobox command）。 */
export type SelectAppearance = "classic" | "island" | "chips";

export interface SelectProps<T extends string = string> {
  value: T | "" | null | undefined;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
  triggerClassName?: string;
  size?: "sm" | "md";
  /** 外观变体：classic 经典同宽（默认）/ island 浮岛胶囊 / chips 分段胶囊矩阵 */
  appearance?: SelectAppearance;
  /** 浮层与触发按钮的水平对齐：默认 start（左边缘对齐，向右展开）。
   *  `end` 保留给右侧工具按钮/顶栏右缘；`auto` 允许按可用空间在 start/end 间切换。 */
  align?: "start" | "center" | "end" | "auto";
  /** 显式 placement 覆盖（含上下方向与对齐）；提供后优先于 align */
  placement?: Placement;
  /** 触发按钮宽度策略 */
  block?: boolean;
  /** 列表目标最小宽度（px）：只在极少数需要额外留白的场景使用。
   *  默认策略是「严格等于触发按钮宽度」（exact-match），长选项在内部省略。 */
  menuMinWidth?: number;
  /** 触发器悬停提示：只用于截断或补充信息（如完整目标路径），不作控件标签。 */
  title?: string;
}

export default function Select<T extends string = string>({
  value,
  options,
  onChange,
  placeholder = i18n("select.placeholder"),
  disabled = false,
  ariaLabel,
  id,
  className,
  triggerClassName,
  size = "md",
  appearance = "classic",
  align = "start",
  placement,
  block = false,
  menuMinWidth,
  title,
}: SelectProps<T>) {
  // 默认左对齐（浮层左边缘与按钮左边缘一致，向右展开）；显式 placement 优先。
  // auto 以 start 为基准，由 Popover 的 flipAlignment 按可用空间切换。
  // 分段胶囊（chips）弹层固定宽且居中于触发器下方，其余外观保持既有 start 对齐语义。
  const resolvedPlacement: Placement =
    placement ??
    (align === "center" || (appearance === "chips" && align === "start")
      ? "bottom"
      : `bottom-${align === "auto" ? "start" : align}`);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const anchorRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { first, last, step, typeahead } = useListNavigation(options, (option) =>
    option.disabled ? undefined : option.label,
  );

  const selectedIndex = options.findIndex((o) => o.value === value);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  // 展开后把高亮项滚进可视区域
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const item = listRef.current?.querySelector<HTMLElement>(`#${cssEscape(listId)}-opt-${activeIndex}`);
    scrollIntoViewIfNeeded(listRef.current, item);
  }, [open, activeIndex, listId]);

  function openMenu(startIndex?: number) {
    const idx = startIndex ?? (selectedIndex >= 0 ? selectedIndex : first());
    setActiveIndex(idx);
    setOpen(true);
  }

  function commit(index: number) {
    const opt = options[index];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    anchorRef.current?.focus();
  }

  function onTriggerKeyDown(e: ReactKeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    const from = open ? activeIndex : selectedIndex;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        openMenu(step(from, 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        openMenu(step(from, -1));
        return;
      case "Enter":
      case " ":
        e.preventDefault();
        if (open) commit(activeIndex);
        else openMenu();
        return;
      case "Home":
        if (open) {
          e.preventDefault();
          setActiveIndex(first());
        }
        return;
      case "End":
        if (open) {
          e.preventDefault();
          setActiveIndex(last());
        }
        return;
      case "Tab":
        // Tab 正常离开：收起菜单但不拦截焦点移动
        if (open) setOpen(false);
        return;
      default:
        if (open && e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
          setActiveIndex(typeahead(activeIndex, e.key));
        }
    }
  }

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        id={id}
        className={`ui-select-trigger size-${size} appearance-${appearance} ${block ? "block" : ""} ${
          open ? "is-open" : ""
        } ${selected ? "" : "is-placeholder"} ${triggerClassName ?? ""} ${className ?? ""}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listId}-opt-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        title={title}
        aria-disabled={disabled || undefined}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="ui-select-value">
          {appearance === "chips" ? <span className="ui-select-dot" aria-hidden="true" /> : null}
          {selected ? (
            appearance === "island" ? (
              <>
                {selected.icon ? <span className="ui-select-icon">{selected.icon}</span> : null}
                <span className="ui-select-text">
                  <span className="ui-select-label" title={selected.label}>
                    {selected.label}
                  </span>
                  {selected.hint ? <span className="ui-select-hint">{selected.hint}</span> : null}
                </span>
              </>
            ) : (
              <>
                {selected.icon ? <span className="ui-select-icon">{selected.icon}</span> : null}
                {/* 宽度已锁定为触发按钮宽度：长文案在按钮内省略，title 提供完整值 */}
                <span className="ui-select-label" title={selected.label}>
                  {selected.label}
                </span>
                {appearance === "chips" ? null : selected.hint ? (
                  <span className="ui-select-hint">{selected.hint}</span>
                ) : null}
              </>
            )
          ) : appearance === "island" ? (
            <span className="ui-select-text">
              <span className="ui-select-label">{placeholder}</span>
            </span>
          ) : (
            <span className="ui-select-label">{placeholder}</span>
          )}
        </span>
        <ChevronDown size={13} className="ui-select-caret" aria-hidden="true" />
      </button>

      <Popover
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        placement={resolvedPlacement}
        alignment={!placement && align === "auto" ? "auto" : undefined}
        widthMode={appearance === "chips" ? "content" : "exact-match"}
        style={menuMinWidth ? ({ "--menu-min-w": `${menuMinWidth}px` } as CSSProperties) : undefined}
        className={`ui-select-popover appearance-${appearance}`}
        role="listbox"
        id={listId}
        ariaLabel={ariaLabel}
      >
        <div className="ui-listbox" ref={listRef}>
          {options.length === 0 && (
            <div className="ui-listbox-empty">{i18n("select.empty")}</div>
          )}
          {options.map((o, i) => {
            const isSelected = o.value === value;
            const isActive = i === activeIndex;
            return (
              <div
                key={o.value}
                id={`${listId}-opt-${i}`}
                role="option"
                aria-selected={isSelected}
                aria-disabled={o.disabled || undefined}
                className={`ui-option ${isSelected ? "is-selected" : ""} ${isActive ? "is-active" : ""} ${
                  o.disabled ? "is-disabled" : ""
                }`}
                data-tip={o.hint ? `${o.label} · ${o.hint}` : o.label}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => !o.disabled && setActiveIndex(i)}
                onClick={() => commit(i)}
              >
                {appearance === "island" ? (
                  <>
                    {o.icon ? <span className="ui-option-icon">{o.icon}</span> : null}
                    <span className="ui-option-text">
                      <span className="ui-option-label">{o.label}</span>
                      {o.hint ? <span className="ui-option-hint">{o.hint}</span> : null}
                    </span>
                    {isSelected && (
                      <span className="ui-option-check" aria-hidden="true">
                        <Check size={12} />
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    {o.icon ? <span className="ui-option-icon">{o.icon}</span> : null}
                    <span className="ui-option-label">{o.label}</span>
                    {/* 勾选标记紧邻 hint（类型/说明）左侧，不再挂在行尾：
                        名字始终左对齐，右侧只剩「✓ 类型」一组收束信息。chips 用实底选中态代替勾。 */}
                    {isSelected && appearance !== "chips" && (
                      <Check size={13} className="ui-option-check" aria-hidden="true" />
                    )}
                    {o.hint ? <span className="ui-option-hint">{o.hint}</span> : null}
                  </>
                )}
              </div>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

/** id 里的特殊字符转义（CSS 选择器安全）。 */
function cssEscape(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") return CSS.escape(value);
  return value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`);
}
