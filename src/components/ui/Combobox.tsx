//! 可搜索下拉（Combobox）：输入关键字动态过滤，支持键盘全流程。
//!
//! 输入框本身就是焦点宿主，展开态用 `aria-activedescendant` 指向高亮项；
//! 与 Select 共用同一套 Popover 定位与弹层栈，因此 Escape 语义一致。

import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Check, ChevronDown, Search, X } from "lucide-react";
import type { Placement } from "@floating-ui/react";
import Popover from "./Popover";
import { scrollIntoViewIfNeeded } from "./overlay";
import type { SelectOption } from "./Select";
import useImeComposition from "../../hooks/useImeComposition";

export interface ComboboxProps<T extends string = string> {
  value: T | "" | null | undefined;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  searchPlaceholder?: string;
  emptyText?: string;
  ariaLabel?: string;
  id?: string;
  disabled?: boolean;
  className?: string;
  size?: "sm" | "md";
  /** 自定义过滤（默认按 label 子串匹配） */
  filter?: (option: SelectOption<T>, query: string) => boolean;
  /** 未选中时的占位文案 */
  placeholder?: string;
  /** 是否允许「空查询展开完整列表」（默认 true）。
   *  false = 纯搜索模式：不显示下拉箭头，聚焦/点击空输入不展开全量列表，
   *  只有输入检索词时才展示匹配项；提交、失焦或清空后重置检索词。 */
  browse?: boolean;
  /** 纯搜索模式清空按钮的可访问名称 */
  clearLabel?: string;
  /** 浮层水平对齐：默认 start，与 Select 保持一致；`auto` 按可用空间切换 */
  align?: "start" | "center" | "end" | "auto";
  /** 显式 placement 覆盖（含上下方向与对齐）；提供后优先于 align */
  placement?: Placement;
  /** 可选的候选分批呈现；搜索与键盘仍覆盖全部选项，默认一次呈现全部。 */
  pageSize?: number;
  /** 外观变体：classic 搜索下拉（默认）/ command 搜索分组（分组小标题 + 高亮强调条 + 底部计数栏）。
   *  分组标题取 `SelectOption.group`，未提供时按原顺序平铺。 */
  appearance?: "classic" | "command";
}

export default function Combobox<T extends string = string>({
  value,
  options,
  onChange,
  searchPlaceholder = "搜索…",
  emptyText = "无匹配结果",
  ariaLabel,
  id,
  disabled = false,
  className,
  size = "md",
  filter,
  placeholder = "请选择",
  browse = true,
  clearLabel = "清除搜索",
  align = "start",
  placement,
  pageSize,
  appearance = "classic",
}: ComboboxProps<T>) {
  // 与 Select 共用同一套对齐规则：默认左边缘对齐，auto 由 Popover 按空间切换。
  const resolvedPlacement: Placement =
    placement ?? (align === "center" ? "bottom" : `bottom-${align === "auto" ? "start" : align}`);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  // undefined 等待首次异步候选；已有高亮则按值跟踪，而不是借用相同下标。
  const [activeValue, setActiveValue] = useState<T | null | undefined>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const composition = useImeComposition();
  // 纯搜索模式：没有「选中值」，检索词是临时动作而不是状态，
  // 因此关闭时清空，避免输入框残留文字被误读成已筛选页面。
  const searchOnly = browse === false;

  const selected = options.find((o) => o.value === value) ?? null;

  const filterOptions = useCallback((search: string) => {
    const q = search.trim().toLowerCase();
    if (!q) return options;
    if (filter) return options.filter((o) => filter(o, q));
    return options.filter((o) => o.label.toLowerCase().includes(q) || String(o.hint ?? "").toLowerCase().includes(q));
  }, [options, filter]);
  const filtered = useMemo(() => filterOptions(query), [filterOptions, query]);
  const firstValue = filtered[0]?.value;
  useEffect(() => {
    if (open && firstValue !== undefined) {
      setActiveValue((current) => current === undefined ? firstValue : current);
    }
  }, [open, firstValue]);

  const batched = pageSize !== undefined;
  const batchSize = batched ? Math.max(1, Math.floor(pageSize)) : filtered.length || 1;
  const highlightedValue = activeValue === undefined ? firstValue : activeValue;
  const highlightedIndex = filtered.findIndex((option) => option.value === highlightedValue);
  const highlight = (index: number) => setActiveValue(filtered[index]?.value ?? null);
  const batchStart = batched ? Math.floor(Math.max(0, highlightedIndex) / batchSize) * batchSize : 0;
  const batchEnd = Math.min(filtered.length, batchStart + batchSize);
  const visible = batched ? (open ? filtered.slice(batchStart, batchEnd) : []) : filtered;

  useEffect(() => {
    if (!open) return;
    const item = listRef.current?.querySelector<HTMLElement>(`#${listId}-opt-${highlightedIndex}`);
    scrollIntoViewIfNeeded(listRef.current, item);
  }, [open, highlightedIndex, listId]);

  function openMenu() {
    // 展开时清空检索词：用户看到的是完整列表，输入即从第一项开始筛
    setQuery("");
    // 用完整 options 定位当前项（此时检索词尚未生效，filtered 不可靠）
    setActiveValue(selected?.value ?? options[0]?.value);
    setOpen(true);
  }

  function closeMenu() {
    setOpen(false);
    if (searchOnly) {
      setQuery("");
      setActiveValue(null);
    }
  }

  function clearQuery() {
    setQuery("");
    setActiveValue(null);
    setOpen(false);
    inputRef.current?.focus();
  }

  function commit(index: number) {
    const opt = filtered[index];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    closeMenu();
    inputRef.current?.focus();
  }

  function onKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (composition.isComposing(e)) return;
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open) {
          // 纯搜索模式不在空列表上「浏览」：没有检索词就没有可展开的内容
          if (!searchOnly) openMenu();
          return;
        }
        highlight(Math.min(filtered.length - 1, highlightedIndex + 1));
        return;
      case "ArrowUp":
        e.preventDefault();
        if (!open) {
          if (!searchOnly) openMenu();
          return;
        }
        highlight(Math.max(0, highlightedIndex - 1));
        return;
      case "Enter":
        if (open && (highlightedIndex >= 0 || activeValue != null)) {
          e.preventDefault();
          if (highlightedIndex >= 0) commit(highlightedIndex);
        }
        return;
      case "Home":
        if (open) {
          e.preventDefault();
          highlight(0);
        }
        return;
      case "End":
        if (open) {
          e.preventDefault();
          highlight(filtered.length - 1);
        }
        return;
      case "Tab":
        if (open) closeMenu();
        return;
      default:
        return;
    }
  }

  const commandMode = appearance === "command";

  // command 搜索分组：按 `option.group` 保持原顺序切组，未填分组的项归入无标题组。
  const commandGroups = useMemo(() => {
    if (!commandMode) return [];
    const groups: Array<{ title: string; items: Array<{ option: SelectOption<T>; index: number }> }> = [];
    visible.forEach((option, position) => {
      const index = batchStart + position;
      const title = option.group ?? "";
      const last = groups[groups.length - 1];
      if (last && last.title === title) last.items.push({ option, index });
      else groups.push({ title, items: [{ option, index }] });
    });
    return groups;
  }, [commandMode, visible, batchStart]);

  function renderOption(o: SelectOption<T>, i: number) {
    const isSelected = o.value === value;
    return (
      <div
        key={o.value}
        id={`${listId}-opt-${i}`}
        role="option"
        aria-selected={isSelected}
        aria-disabled={o.disabled || undefined}
        aria-posinset={batched ? i + 1 : undefined}
        aria-setsize={batched ? filtered.length : undefined}
        className={`ui-option ${isSelected ? "is-selected" : ""} ${i === highlightedIndex ? "is-active" : ""} ${
          o.disabled ? "is-disabled" : ""
        }`}
        data-tip={o.hint ? `${o.label} · ${o.hint}` : o.label}
        onMouseDown={(e) => e.preventDefault()}
        onMouseEnter={() => setActiveValue(o.value)}
        onClick={() => commit(i)}
      >
        {o.icon ? <span className="ui-option-icon">{o.icon}</span> : null}
        <span className="ui-option-label">{o.label}</span>
        {o.hint ? <span className="ui-option-hint">{o.hint}</span> : null}
        {isSelected && <Check size={13} className="ui-option-check" aria-hidden="true" />}
      </div>
    );
  }

  return (
    <>
      <div
        ref={anchorRef}
        className={`ui-combobox size-${size} appearance-${appearance} ${open ? "is-open" : ""} ${className ?? ""}`}
        onClick={() => {
          if (disabled) return;
          inputRef.current?.focus();
          // 纯搜索模式：点空输入框只聚焦，不拿全量列表当「下拉」展开
          if (!open && !searchOnly) openMenu();
        }}
      >
        {/* 放大镜常显：展开/收起时输入文字起始位置与右侧箭头位置都固定，
            避免占位文案在聚焦瞬间左右跳动。 */}
        <Search size={12} className="ui-combobox-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          id={id}
          type="text"
          className="ui-combobox-input input-embedded"
          role="combobox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open && highlightedIndex >= 0 ? `${listId}-opt-${highlightedIndex}` : undefined}
          aria-autocomplete="list"
          aria-label={ariaLabel}
          autoComplete="off"
          disabled={disabled}
          placeholder={searchOnly ? placeholder : open ? searchPlaceholder : (selected?.label ?? placeholder)}
          value={open ? query : (searchOnly ? "" : selected?.label ?? "")}
          onChange={(e) => {
            const next = e.target.value;
            setQuery(next);
            setActiveValue(filterOptions(next)[0]?.value);
            // 纯搜索模式：删空检索词就收起结果，回到初始搜索态
            setOpen(searchOnly ? next.trim().length > 0 : true);
          }}
          onFocus={() => {
            if (!open && !searchOnly) openMenu();
          }}
          onBlur={(e) => {
            // 焦点在控件内部移动（如落到清空按钮）不算离开，不收起结果
            if (anchorRef.current?.contains(e.relatedTarget as Node | null)) return;
            closeMenu();
          }}
          onKeyDown={onKeyDown}
          onCompositionStart={composition.onCompositionStart}
          onCompositionEnd={composition.onCompositionEnd}
        />
        {searchOnly ? (
          <button
            type="button"
            className={`ui-combobox-clear icon-btn sm${query ? "" : " is-hidden"}`}
            aria-label={clearLabel}
            aria-hidden={!query}
            tabIndex={query ? 0 : -1}
            data-tip={query ? clearLabel : undefined}
            onMouseDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              clearQuery();
            }}
          >
            <X size={11} aria-hidden="true" />
          </button>
        ) : (
          <ChevronDown size={13} className="ui-combobox-caret" aria-hidden="true" />
        )}
      </div>

      <Popover
        open={open}
        onOpenChange={(next) => {
          if (next) setOpen(true);
          else closeMenu();
        }}
        anchorRef={anchorRef}
        placement={resolvedPlacement}
        alignment={!placement && align === "auto" ? "auto" : undefined}
        widthMode="exact-match"
        className={`ui-combobox-popover appearance-${appearance}${batched ? " ui-combobox-paged" : ""}`}
        role={batched ? undefined : "listbox"}
        id={batched ? undefined : listId}
        ariaLabel={batched ? undefined : ariaLabel}
      >
        <div className="ui-listbox" ref={listRef}>
          <div role={batched ? "listbox" : undefined} id={batched ? listId : undefined} aria-label={batched ? ariaLabel : undefined}>
          {filtered.length === 0 && <div className="ui-listbox-empty">{emptyText}</div>}
          {commandMode
            ? commandGroups.map((group, groupIndex) => (
                <div className="ui-command-group" key={`${group.title}-${groupIndex}`}>
                  {group.title ? (
                    <div className="ui-command-group-title" role="presentation">
                      {group.title}
                    </div>
                  ) : null}
                  {group.items.map(({ option, index }) => renderOption(option, index))}
                </div>
              ))
            : visible.map((o, index) => renderOption(o, batchStart + index))}
          </div>
          {batched && filtered.length > batchSize && <div className="ui-listbox-empty">
            <p role="status">第 {batchStart + 1}–{batchEnd} 项 / 共 {filtered.length} 项；前面还有 {batchStart} 项，后面还有 {filtered.length - batchEnd} 项。可继续搜索。</p>
            <button type="button" className="btn ghost xs" tabIndex={-1} disabled={batchStart === 0}
              onMouseDown={event => event.preventDefault()} onClick={() => highlight(Math.max(0, batchStart - batchSize))}>上一批</button>
            <button type="button" className="btn ghost xs" tabIndex={-1} disabled={batchEnd === filtered.length}
              onMouseDown={event => event.preventDefault()} onClick={() => highlight(batchEnd)}>下一批</button>
          </div>}
        </div>
        {commandMode && (
          <div className="ui-command-foot">
            <span className="ui-command-keys">↑↓ 选择 · Enter 确认 · Esc 关闭</span>
            <span className="ui-command-count">{filtered.length} 项结果</span>
          </div>
        )}
      </Popover>
    </>
  );
}
