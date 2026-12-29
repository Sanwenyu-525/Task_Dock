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
import Popover from "../../../components/ui/Popover";
import { scrollIntoViewIfNeeded } from "../../../components/ui/overlay";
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
  const triggerRef = useRef<HTMLButtonElement>(null);
  const floatingRef = useRef<HTMLDivElement>(null);
  const owner = useMemo(() => ({ selectedId }), [selectedId]);
  const [menuOwner, setMenuOwner] = useState<typeof owner | null>(null);
  const session = useRef<typeof owner | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  const flat = useMemo<FlatRow[]>(
    () => groups.flatMap((group) => group.rows.map((row) => ({ row }))),
    [groups],
  );

  const canOpen = !disabled && flat.length > 0;
  // 桌面正文可能经快捷键、外部定位或项目变更切章。旧标题会话不得继续拥有悬浮菜单。
  const open = menuOwner === owner && canOpen;
  // 目录在菜单打开期间可由 CLI/手机更新。焦点属于具体章节，不属于数组位置。
  const activeIndex = open && activeId !== null ? flat.findIndex(item => item.row.id === activeId) : -1;

  const close = useCallback((refocusTrigger: boolean) => {
    session.current = null;
    setMenuOwner(null);
    if (refocusTrigger) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  const openMenu = useCallback(() => {
    if (!canOpen) return;
    const selected = flat.find(item => item.row.id === selectedId);
    session.current = owner;
    setActiveId((selected ?? flat[0]).row.id);
    setMenuOwner(owner);
  }, [flat, selectedId, canOpen, owner]);

  const toggle = useCallback(() => {
    if (open) close(false);
    else openMenu();
  }, [open, close, openMenu]);

  // 统一 Popover 负责外部点击、滚动、失焦与 Escape。只在焦点还留在菜单时恢复触发器，
  // 且禁止恢复焦点引起正文卡片或页面滚动。
  const onPopoverOpenChange = useCallback((next: boolean) => {
    if (next) openMenu();
    else close(Boolean(floatingRef.current?.contains(document.activeElement)));
  }, [openMenu, close]);

  useEffect(() => {
    if (!menuOwner) return;
    if (!open) {
      // 抽屉/禁用或外部切章时旧浮层已立即不渲染；仅在原焦点随菜单移除后回到可用触发器。
      close(canOpen && document.activeElement === document.body);
    } else if (activeIndex < 0) close(true); // 当前候选章节被删除，不暗中替换为旁边一章。
  }, [menuOwner, open, canOpen, activeIndex, close]);

  // 仅滚动浮层本身，不使用会连带滚动正文及外层页面的 Element.scrollIntoView。
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const menu = floatingRef.current?.querySelector<HTMLDivElement>(".msx-switcher-menu");
    const option = menu?.querySelector<HTMLButtonElement>(
      `[data-switcher-index="${activeIndex}"]`,
    );
    option?.focus({ preventScroll: true });
    const reveal = () => scrollIntoViewIfNeeded(menu ?? null, option);
    reveal();
    // 浮层首次定位或窗口调整后可用高度发生变化，再把当前项滚到列表可视范围。
    if (!menu || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(menu);
    return () => observer.disconnect();
  }, [open, activeIndex]);

  const choose = useCallback(
    (id: string) => {
      if (!open || session.current !== owner || !flat.some(item => item.row.id === id)) return;
      // 同一打开会话只接受一次选择；真实保存/切章仍由父组件统一协调。
      close(true);
      onSelect(id);
    },
    [open, owner, flat, close, onSelect],
  );

  const onTriggerKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (!canOpen || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) openMenu();
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      toggle();
    } else if (event.key === "Escape" && open) {
      event.preventDefault();
      close(true);
    } else if (event.key === "Tab" && open) {
      close(false);
    }
  };

  const moveActive = (delta: number) => {
    if (flat.length === 0) return;
    setActiveId(current => {
      const index = flat.findIndex(item => item.row.id === current);
      if (index < 0) return null;
      return flat[(index + delta + flat.length) % flat.length].row.id;
    });
  };

  const onMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!open || session.current !== owner || event.nativeEvent.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    switch (event.key) {
      case "Tab":
        // 选项在 Portal 中，若直接原生 Tab 会从 body 尾部跳离工具栏。
        // 先还原触发器焦点，不拦截 Tab/Shift+Tab，由浏览器从原 DOM 位置继续。
        close(true);
        break;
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
        setActiveId(flat[0]?.row.id ?? null);
        break;
      case "End":
        event.preventDefault();
        setActiveId(flat[flat.length - 1]?.row.id ?? null);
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
    <div className="msx-switcher" onBlur={event => {
      if (session.current !== owner) return;
      const next = event.relatedTarget;
      // 无 relatedTarget 的窗口失焦交给共享 Popover，候选移除交给目录 effect 恢复焦点。
      if (next instanceof Node && !triggerRef.current?.contains(next) && !floatingRef.current?.contains(next)) close(false);
    }}>
      <button
        ref={triggerRef}
        type="button"
        className="msx-switcher-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label="切换章节"
        aria-description={triggerLabel}
        data-tip={canOpen ? triggerLabel : "章节切换暂不可用"}
        disabled={!canOpen}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
      >
        <span className="msx-switcher-trigger-label">{triggerLabel}</span>
        <ChevronDown size={13} aria-hidden="true" className="msx-switcher-trigger-chev" />
      </button>
      {/* 菜单只在展开时挂载：收起态不把全书章节塞进主面板 DOM（长篇 5000+ 章时避免无谓节点）。 */}
      {open && (
      <Popover
        open={open}
        onOpenChange={onPopoverOpenChange}
        anchorRef={triggerRef}
        floatingRef={floatingRef}
        side="bottom"
        alignment="start"
        widthMode="content"
        maxWidth={304}
        maxHeight={432}
        flipToSide={false}
        restoreFocus={false}
        id={menuId}
        role="listbox"
        ariaLabel="切换章节"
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
      </Popover>
      )}
    </div>
  );
}
