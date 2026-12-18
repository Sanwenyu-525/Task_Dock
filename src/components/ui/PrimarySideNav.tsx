//! 左侧主导航四方案（docs/ui-themes/26-visual-variant-decisions-20261218.md §9）。
//!
//! - `rail`（A 图标轨）：62px 窄轨，仅图标 + 悬停气泡，选中柔底；
//! - `sidebar`（B 展开侧栏）：232px，工作区身份卡 + 可折叠分类 + 引导线；
//! - `island`（C 浮岛胶囊轨）：竖向胶囊，选中药丸弹性滑动，带计数徽标；
//! - `sortable`（D 可拖拽侧栏）：232px，拖拽把手 + 插入指示线，Alt+↑/↓ 键盘重排。
//!
//! 四种外观共用同一组 `items` 与同一个受控 `value` / `onChange`；
//! 选中态只靠柔底 + 强调色，不画左侧竖线（用户 2026-12-18 明确要求）。

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent,
} from "react";
import type { IconComponent } from "./AgentIcon";
import "./primary-side-nav.css";

export type PrimarySideNavAppearance = "rail" | "sidebar" | "island" | "sortable";

export interface PrimarySideNavItem {
  id: string;
  label: string;
  icon?: IconComponent;
  /** 无障碍补充说明，同时作为侧栏条目的 title。 */
  hint?: string;
  /** 侧栏 / 胶囊轨的计数徽标。 */
  count?: number | string;
  /** 侧栏分组名；不填归入「导航」。 */
  group?: string;
  /** 图标轨中沉底显示（如「设置」）。 */
  pinned?: boolean;
}

export interface PrimarySideNavWorkspace {
  name: string;
  subtitle?: string;
}

export interface PrimarySideNavProps {
  "aria-label": string;
  items: readonly PrimarySideNavItem[];
  value: string;
  onChange: (id: string) => void;
  appearance?: PrimarySideNavAppearance;
  /** 仅 sidebar：顶部工作区身份卡。 */
  workspace?: PrimarySideNavWorkspace;
  /** 仅 sidebar / island：头部品牌图标。 */
  headerIcon?: IconComponent;
  /** 仅 sortable：拖拽或 Alt+↑/↓ 重排后的新顺序。 */
  onReorder?: (ids: string[]) => void;
  className?: string;
}

const GripIcon = () => (
  <svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true" focusable="false">
    <circle cx="9" cy="6" r="1.5" />
    <circle cx="15" cy="6" r="1.5" />
    <circle cx="9" cy="12" r="1.5" />
    <circle cx="15" cy="12" r="1.5" />
    <circle cx="9" cy="18" r="1.5" />
    <circle cx="15" cy="18" r="1.5" />
  </svg>
);

const escapeAttr = (value: string) => value.replace(/["\\]/g, "\\$&");

function moveId(order: readonly string[], id: string, targetId: string, after: boolean): string[] {
  const without = order.filter((entry) => entry !== id);
  let index = without.indexOf(targetId);
  if (index < 0) return [...order];
  if (after) index += 1;
  without.splice(index, 0, id);
  return without;
}

interface SidebarGroup {
  id: string;
  label: string;
  items: PrimarySideNavItem[];
}

export default function PrimarySideNav({
  "aria-label": ariaLabel,
  items,
  value,
  onChange,
  appearance = "rail",
  workspace,
  headerIcon: HeaderIcon,
  onReorder,
  className,
}: PrimarySideNavProps) {
  const instanceId = useId();
  const prefix = `primary-side-nav-${instanceId}`;
  const navRef = useRef<HTMLElement | null>(null);
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() => new Set<string>());
  const [order, setOrder] = useState<string[]>(() => items.map((item) => item.id));
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dropMark, setDropMark] = useState<{ id: string; after: boolean } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const pendingFocusRef = useRef<string | null>(null);
  const itemsById = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  const idsKey = items.map((item) => item.id).join("|");

  useEffect(() => {
    setOrder(idsKey ? idsKey.split("|") : []);
  }, [idsKey]);

  const orderedItems = useMemo(
    () => order.map((id) => itemsById.get(id)).filter((item): item is PrimarySideNavItem => Boolean(item)),
    [order, itemsById],
  );

  const groups = useMemo<SidebarGroup[]>(() => {
    const result: SidebarGroup[] = [];
    for (const item of items) {
      const label = item.group ?? "导航";
      const existing = result.find((group) => group.label === label);
      if (existing) existing.items.push(item);
      else result.push({ id: `${prefix}-cat-${result.length}`, label, items: [item] });
    }
    return result;
  }, [items, prefix]);

  /* ── 键盘：四案共用 ↑/↓ 移动焦点 + Home/End；sortable 追加 Alt+↑/↓ ── */
  const moveByKeyboard = useCallback(
    (id: string, delta: number) => {
      const current = order.indexOf(id);
      const nextIndex = current + delta;
      if (current < 0 || nextIndex < 0 || nextIndex >= order.length) return;
      const next = [...order];
      next.splice(current, 1);
      next.splice(nextIndex, 0, id);
      setOrder(next);
      onReorder?.(next);
      pendingFocusRef.current = id;
      const label = itemsById.get(id)?.label ?? id;
      setAnnouncement(`「${label}」已移动到第 ${nextIndex + 1} 位`);
    },
    [itemsById, onReorder, order],
  );

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;
    const target = navRef.current?.querySelector<HTMLButtonElement>(`[data-psn-item="${escapeAttr(pending)}"]`);
    target?.focus();
  }, [order]);

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = (event.target as Element | null)?.closest?.("[data-psn-item]") as HTMLButtonElement | null;
    if (!target) return;
    const id = target.dataset.psnItem;
    if (!id) return;
    if (appearance === "sortable" && event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      moveByKeyboard(id, event.key === "ArrowUp" ? -1 : 1);
      return;
    }
    const nav = navRef.current;
    if (!nav) return;
    const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>("[data-psn-item]"));
    const index = buttons.indexOf(target);
    if (index < 0) return;
    let next: HTMLButtonElement | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = buttons[(index + 1) % buttons.length];
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft") next = buttons[(index - 1 + buttons.length) % buttons.length];
    else if (event.key === "Home") next = buttons[0];
    else if (event.key === "End") next = buttons[buttons.length - 1];
    if (!next) return;
    event.preventDefault();
    next.focus();
  }

  /* ── sortable：拖拽重排 ───────────────────────────────── */
  function commitOrder(next: string[], movedId: string) {
    setOrder(next);
    onReorder?.(next);
    setAnnouncement(`「${itemsById.get(movedId)?.label ?? movedId}」顺序已更新`);
  }

  function handleDragStart(event: DragEvent<HTMLButtonElement>, id: string) {
    setDraggingId(id);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = "move";
      try {
        event.dataTransfer.setData("text/plain", id);
      } catch {
        /* jsdom 等环境下 dataTransfer 可能不可写，拖动状态本身已足够 */
      }
    }
  }

  function handleDragOver(event: DragEvent<HTMLButtonElement>, id: string) {
    if (!draggingId || draggingId === id) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    setDropMark((current) => (current && current.id === id && current.after === after ? current : { id, after }));
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>, id: string) {
    event.preventDefault();
    if (!draggingId || draggingId === id) {
      setDraggingId(null);
      setDropMark(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    const movedId = draggingId;
    setDraggingId(null);
    setDropMark(null);
    commitOrder(moveId(order, movedId, id, after), movedId);
  }

  function handleDragEnd() {
    setDraggingId(null);
    setDropMark(null);
  }

  /* ── island：选中药丸滑动 ─────────────────────────────── */
  const [thumbY, setThumbY] = useState(0);
  const islandRef = useRef<HTMLElement | null>(null);

  const measureThumb = useCallback(() => {
    const nav = islandRef.current;
    if (!nav) return;
    const selected = nav.querySelector<HTMLButtonElement>(`[data-psn-item="${escapeAttr(value)}"]`);
    if (!selected) return;
    setThumbY(selected.offsetTop);
  }, [value]);

  useLayoutEffect(() => {
    if (appearance !== "island") return;
    measureThumb();
    const nav = islandRef.current;
    if (!nav || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureThumb);
    observer.observe(nav);
    return () => observer.disconnect();
  }, [appearance, measureThumb, order]);

  function setNavRef(node: HTMLElement | null) {
    navRef.current = node;
    islandRef.current = node;
  }

  const rootClass = `primary-side-nav primary-side-nav--${appearance}${className ? ` ${className}` : ""}`;
  const live = (
    <span className="primary-side-nav-live" role="status" aria-live="polite">
      {announcement}
    </span>
  );

  /* ── A 图标轨 ─────────────────────────────────────────── */
  if (appearance === "rail") {
    const primary = items.filter((item) => !item.pinned);
    const pinned = items.filter((item) => item.pinned);
    const renderItem = (item: PrimarySideNavItem) => {
      const Icon = item.icon;
      const active = item.id === value;
      return (
        <button
          key={item.id}
          type="button"
          data-psn-item={item.id}
          className={`primary-side-nav-rail-item${active ? " is-active" : ""}`}
          aria-label={item.label}
          aria-current={active ? "page" : undefined}
          onClick={() => onChange(item.id)}
        >
          {Icon ? <Icon size={18} strokeWidth={1.8} aria-hidden /> : <span className="primary-side-nav-dot" aria-hidden />}
          <span className="primary-side-nav-tip" role="tooltip">
            {item.label}
          </span>
        </button>
      );
    };
    return (
      <nav ref={setNavRef} className={rootClass} aria-label={ariaLabel} onKeyDown={handleKeyDown}>
        {HeaderIcon ? (
          <span className="primary-side-nav-mark" aria-hidden>
            <HeaderIcon size={17} strokeWidth={2} />
          </span>
        ) : null}
        {primary.map(renderItem)}
        {pinned.length > 0 ? <span className="primary-side-nav-spacer" aria-hidden /> : null}
        {pinned.map(renderItem)}
      </nav>
    );
  }

  /* ── C 浮岛胶囊轨 ─────────────────────────────────────── */
  if (appearance === "island") {
    return (
      <nav ref={setNavRef} className={rootClass} aria-label={ariaLabel} onKeyDown={handleKeyDown}>
        {HeaderIcon ? (
          <span className="primary-side-nav-island-mark" aria-hidden>
            <HeaderIcon size={16} strokeWidth={1.9} />
          </span>
        ) : null}
        <span className="primary-side-nav-thumb" aria-hidden style={{ transform: `translateY(${thumbY}px)` }} />
        {items.map((item) => {
          const Icon = item.icon;
          const active = item.id === value;
          const showCount = item.count !== undefined && item.count !== "";
          return (
            <button
              key={item.id}
              type="button"
              data-psn-item={item.id}
              className={`primary-side-nav-island-item${active ? " is-active" : ""}`}
              aria-label={item.label}
              aria-current={active ? "page" : undefined}
              onClick={() => onChange(item.id)}
            >
              {Icon ? <Icon size={18} strokeWidth={1.8} aria-hidden /> : <span className="primary-side-nav-dot" aria-hidden />}
              {showCount ? <span className="primary-side-nav-badge">{item.count}</span> : null}
              <span className="primary-side-nav-tip primary-side-nav-tip--island" role="tooltip">
                {item.label}
              </span>
            </button>
          );
        })}
      </nav>
    );
  }

  /* ── B 展开侧栏：可折叠分类 + 引导线 ───────────────────── */
  if (appearance === "sidebar") {
    return (
      <nav ref={setNavRef} className={rootClass} aria-label={ariaLabel} onKeyDown={handleKeyDown}>
        {workspace ? (
          <div className="primary-side-nav-workspace">
            {HeaderIcon ? (
              <span className="primary-side-nav-workspace-icon" aria-hidden>
                <HeaderIcon size={16} strokeWidth={1.8} />
              </span>
            ) : null}
            <span className="primary-side-nav-workspace-text">
              <span className="primary-side-nav-workspace-name">{workspace.name}</span>
              {workspace.subtitle ? <span className="primary-side-nav-workspace-sub">{workspace.subtitle}</span> : null}
            </span>
          </div>
        ) : null}
        <div className="primary-side-nav-scroll">
          {groups.map((group) => {
            const expanded = !collapsedGroups.has(group.label);
            const groupId = `${group.id}-items`;
            return (
              <div className="primary-side-nav-branch" key={group.label}>
                <button
                  type="button"
                  className="primary-side-nav-category"
                  aria-expanded={expanded}
                  aria-controls={groupId}
                  onClick={() =>
                    setCollapsedGroups((current) => {
                      const next = new Set(current);
                      if (next.has(group.label)) next.delete(group.label);
                      else next.add(group.label);
                      return next;
                    })
                  }
                >
                  <span>{group.label}</span>
                  <span className="primary-side-nav-chevron" aria-hidden data-expanded={expanded} />
                </button>
                <div
                  className="primary-side-nav-group-items"
                  id={groupId}
                  role="group"
                  aria-label={group.label}
                  hidden={!expanded}
                >
                  {expanded
                    ? group.items.map((item) => {
                        const Icon = item.icon;
                        const active = item.id === value;
                        const showCount = item.count !== undefined && item.count !== "";
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-psn-item={item.id}
                            className={`primary-side-nav-item${active ? " is-active" : ""}`}
                            aria-current={active ? "page" : undefined}
                            title={item.hint}
                            onClick={() => onChange(item.id)}
                          >
                            {Icon ? (
                              <span className="primary-side-nav-item-icon" aria-hidden>
                                <Icon size={18} strokeWidth={1.8} />
                              </span>
                            ) : null}
                            <span className="primary-side-nav-item-label">{item.label}</span>
                            {showCount ? <span className="primary-side-nav-count">{item.count}</span> : null}
                          </button>
                        );
                      })
                    : null}
                </div>
              </div>
            );
          })}
        </div>
      </nav>
    );
  }

  /* ── D 可拖拽侧栏 ─────────────────────────────────────── */
  return (
    <nav ref={setNavRef} className={rootClass} aria-label={ariaLabel} onKeyDown={handleKeyDown}>
      <div className="primary-side-nav-sortable-head">
        <span className="primary-side-nav-sortable-title">主导航</span>
        <span className="primary-side-nav-sortable-tag">拖动调整顺序</span>
      </div>
      <div className="primary-side-nav-sortable-list">
        {orderedItems.map((item) => {
          const Icon = item.icon;
          const active = item.id === value;
          const dragging = draggingId === item.id;
          const marked = dropMark?.id === item.id && !dragging;
          return (
            <button
              key={item.id}
              type="button"
              data-psn-item={item.id}
              draggable
              className={`primary-side-nav-sort-item${active ? " is-active" : ""}${dragging ? " is-dragging" : ""}${
                marked ? (dropMark?.after ? " is-drop-after" : " is-drop-before") : ""
              }`}
              aria-current={active ? "page" : undefined}
              title={item.hint}
              onClick={() => onChange(item.id)}
              onDragStart={(event) => handleDragStart(event, item.id)}
              onDragOver={(event) => handleDragOver(event, item.id)}
              onDrop={(event) => handleDrop(event, item.id)}
              onDragEnd={handleDragEnd}
            >
              <span className="primary-side-nav-grip" aria-hidden>
                <GripIcon />
              </span>
              {Icon ? (
                <span className="primary-side-nav-item-icon" aria-hidden>
                  <Icon size={18} strokeWidth={1.8} />
                </span>
              ) : null}
              <span className="primary-side-nav-item-label">{item.label}</span>
            </button>
          );
        })}
      </div>
      <span className="primary-side-nav-sortable-foot">拖动调整顺序，或聚焦后按 Alt + ↑ / Alt + ↓ 重排</span>
      {live}
    </nav>
  );
}