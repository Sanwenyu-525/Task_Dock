//! 章节切换下拉：正文卡顶栏「第 N 章」触发器，按卷分组列出全书章节。
//!
//! 与原型 `#chap-menu` 对齐：
//! - 当前章品牌高亮边框 + 打勾；
//! - ↑/↓ 移动、Enter 选中、Esc 关闭；外部点击关闭；
//! - 选中后回调既有 `onSelect`，由上层完成正文 / 目录高亮 / 本章资料同步。
//!
//! 本组件只持有「打开/关闭 + 键盘焦点序号」本地状态，不持有章节业务数据；
//! 分组数据由上层经 `groups` 传入，便于复用既有目录排序与筛选口径。

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Check, ChevronDown } from "lucide-react";
import type { NovelChapterSummary } from "./types";
import { chapterLabel, UNFILED_VOLUME_LABEL } from "./chapterLabels";
import "./manuscriptChapterSwitcher.css";

/** 一个卷分组（含未分卷）。 */
export interface ChapterSwitcherGroup {
  volumeId: string | null;
  title: string;
  rows: NovelChapterSummary[];
}

export interface ManuscriptChapterSwitcherProps {
  selectedId: string | null;
  groups: readonly ChapterSwitcherGroup[];
  /** 触发器展示文案（卷序/章序 + 章名）。 */
  triggerLabel: string;
  disabled?: boolean;
  onSelect: (id: string) => void;
}

interface FlatRow {
  row: NovelChapterSummary;
}

export function ManuscriptChapterSwitcher({
  selectedId,
  groups,
  triggerLabel,
  disabled = false,
  onSelect,
}: ManuscriptChapterSwitcherProps) {
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const flat = useMemo<FlatRow[]>(
    () => groups.flatMap((group) => group.rows.map((row) => ({ row }))),
    [groups],
  );

  const close = useCallback((refocusTrigger: boolean) => {
    setOpen(false);
    if (refocusTrigger) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const openMenu = useCallback(() => {
    const selected = flat.findIndex((item) => item.row.id === selectedId);
    setActiveIndex(selected >= 0 ? selected : 0);
    setOpen(true);
  }, [flat, selectedId]);

  const toggle = useCallback(() => {
    if (open) close(false);
    else openMenu();
  }, [open, close, openMenu]);

  // 外部点击关闭：点击落在触发器 / 菜单之外时收起。
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open, close]);

  // 打开后把当前章 / 键盘焦点项滚到可视区并聚焦。
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const option = menuRef.current?.querySelector<HTMLButtonElement>(
      `[data-switcher-index="${activeIndex}"]`,
    );
    option?.focus({ preventScroll: true });
    option?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  const choose = useCallback(
    (id: string) => {
      close(true);
      onSelect(id);
    },
    [close, onSelect],
  );

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) openMenu();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      close(true);
    }
  };

  const moveActive = (delta: number) => {
    if (flat.length === 0) return;
    setActiveIndex((current) => {
      const next = current + delta;
      if (next < 0) return flat.length - 1;
      if (next >= flat.length) return 0;
      return next;
    });
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        moveActive(1);
        break;
      case "ArrowUp":
        event.preventDefault();
        moveActive(-1);
        break;
      case "Home":
        event.preventDefault();
        setActiveIndex(0);
        break;
      case "End":
        event.preventDefault();
        setActiveIndex(flat.length - 1);
        break;
      case "Enter":
      case " ": {
        event.preventDefault();
        const target = flat[activeIndex];
        if (target) choose(target.row.id);
        break;
      }
      case "Escape":
        event.preventDefault();
        close(true);
        break;
      default:
        break;
    }
  };

  let flatCursor = -1;

  return (
    <div className="msx-switcher" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        className="msx-switcher-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="切换章节"
        disabled={disabled}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="msx-switcher-trigger-label">{triggerLabel}</span>
        <ChevronDown size={13} aria-hidden="true" className="msx-switcher-trigger-chev" />
      </button>
      {/* 菜单只在展开时挂载：收起态不把全书章节塞进主面板 DOM（长篇 5000+ 章时避免无谓节点）。 */}
      {open && (
      <div
        ref={menuRef}
        id={menuId}
        role="listbox"
        aria-label="切换章节"
        className="msx-switcher-menu"
        onKeyDown={onMenuKeyDown}
      >
        {groups.map((group) => {
          const groupKey = group.volumeId ?? `unfiled-${UNFILED_VOLUME_LABEL}`;
          return (
            <div key={groupKey}>
              <div className="msx-switcher-group" aria-hidden="true">
                <span className="msx-switcher-group-title">{group.title}</span>
                <em className="msx-switcher-group-count">{group.rows.length}</em>
              </div>
              {group.rows.map((row) => {
                flatCursor += 1;
                const index = flatCursor;
                const selected = row.id === selectedId;
                return (
                  <button
                    key={row.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    data-switcher-index={index}
                    tabIndex={index === activeIndex ? 0 : -1}
                    className={`msx-switcher-option${index === activeIndex ? " is-kbd" : ""}`}
                    onClick={() => choose(row.id)}
                  >
                    <span className="msx-switcher-idx">{index + 1}</span>
                    <span className="msx-switcher-title">{chapterLabel(row.title)}</span>
                    <span className="msx-switcher-count">{row.wordCount} 字</span>
                    <span className="msx-switcher-check">
                      {selected ? <Check size={14} aria-hidden="true" /> : null}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      )}
    </div>
  );
}
