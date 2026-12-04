import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { IconComponent } from "./AgentIcon";
// Visual rules live in the shared chrome layer.

export interface ExpandableSideNavigationGroup<GroupId extends string, ItemId extends string> {
  id: GroupId;
  label: string;
  icon: IconComponent;
  items: readonly { id: ItemId; label: string }[];
}

export interface ExpandableSideNavigationProps<GroupId extends string, ItemId extends string> {
  "aria-label": string;
  groups: readonly ExpandableSideNavigationGroup<GroupId, ItemId>[];
  expandedIds: ReadonlySet<GroupId>;
  activeId: ItemId;
  onExpandedChange: (id: GroupId, expanded: boolean) => void;
  onSelect: (id: ItemId) => void;
  /** Opt in only for inexpensive page navigation that has no leave guard. */
  selectOnFocusMove?: boolean;
  className?: string;
  idPrefix?: string;
}

type Entry<G, I> =
  | { kind: "group"; groupId: G; domId: string }
  | { kind: "item"; groupId: G; itemId: I; domId: string };

/** A controlled, two-level navigation tree. Only leaf items represent a current page. */
export default function ExpandableSideNavigation<GroupId extends string, ItemId extends string>({
  "aria-label": ariaLabel,
  groups,
  expandedIds,
  activeId,
  onExpandedChange,
  onSelect,
  selectOnFocusMove = false,
  className,
  idPrefix,
}: ExpandableSideNavigationProps<GroupId, ItemId>) {
  const instanceId = useId();
  const prefix = idPrefix ?? `expandable-side-nav-${instanceId}`;
  const groupButtonId = (id: GroupId) => `${prefix}-category-${id}`;
  const groupItemsId = (id: GroupId) => `${prefix}-group-${id}`;
  const itemId = (id: ItemId) => `${prefix}-item-${id}`;
  const treeRef = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<string>();
  const currentGroup = groups.find((group) => group.items.some((item) => item.id === activeId));
  const entries: Entry<GroupId, ItemId>[] = [];
  for (const group of groups) {
    entries.push({ kind: "group", groupId: group.id, domId: groupButtonId(group.id) });
    if (expandedIds.has(group.id)) {
      for (const item of group.items) {
        entries.push({ kind: "item", groupId: group.id, itemId: item.id, domId: itemId(item.id) });
      }
    }
  }
  const activeDomId = itemId(activeId);
  const tabbableId = entries.find((entry) => entry.domId === anchor)?.domId
    ?? entries.find((entry) => entry.domId === activeDomId)?.domId
    ?? (currentGroup && groupButtonId(currentGroup.id))
    ?? entries[0]?.domId;

  useLayoutEffect(() => {
    const tree = treeRef.current;
    const active = tree?.ownerDocument.getElementById(activeDomId);
    if (!tree || !active || !tree.contains(active)) return;
    const item = active.getBoundingClientRect();
    const box = tree.getBoundingClientRect();
    if (item.top < box.top) tree.scrollTop -= box.top - item.top;
    else if (item.bottom > box.bottom) tree.scrollTop += item.bottom - box.bottom;
  }, [activeDomId, expandedIds]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const index = entries.findIndex((entry) => entry.domId === (event.target as HTMLElement).id);
    const entry = entries[index];
    if (!entry) return;
    const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
    const openKey = rtl ? "ArrowLeft" : "ArrowRight";
    const closeKey = rtl ? "ArrowRight" : "ArrowLeft";
    let next: Entry<GroupId, ItemId> | undefined;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const delta = event.key === "ArrowDown" ? 1 : -1;
      next = entries[(index + delta + entries.length) % entries.length];
    } else if (event.key === "Home" || event.key === "End") {
      next = entries[event.key === "Home" ? 0 : entries.length - 1];
    } else if (event.key === openKey && entry.kind === "group") {
      if (!expandedIds.has(entry.groupId)) {
        event.preventDefault();
        onExpandedChange(entry.groupId, true);
        return;
      }
      const first = entries[index + 1];
      if (first?.kind === "item" && first.groupId === entry.groupId) next = first;
    } else if (event.key === closeKey) {
      if (entry.kind === "item") {
        next = entries.find((candidate) => candidate.kind === "group" && candidate.groupId === entry.groupId);
      } else if (expandedIds.has(entry.groupId)) {
        event.preventDefault();
        onExpandedChange(entry.groupId, false);
      }
    } else if ((event.key === "Enter" || event.key === " ") && entry.kind === "group") {
      event.preventDefault();
      onExpandedChange(entry.groupId, !expandedIds.has(entry.groupId));
    }
    if (!next) return;
    event.preventDefault();
    event.currentTarget.ownerDocument.getElementById(next.domId)?.focus();
    if (selectOnFocusMove && next.kind === "item") onSelect(next.itemId);
  }

  return (
    <nav className={`expandable-side-nav-shell${className ? " " + className : ""}`} aria-label={ariaLabel}>
      <div className="expandable-side-nav" role="tree" aria-label={ariaLabel} aria-orientation="vertical" ref={treeRef} onKeyDown={onKeyDown}>
        {groups.map((group) => {
          const expanded = expandedIds.has(group.id);
          const groupId = groupButtonId(group.id);
          return (
            <div className="expandable-side-nav-branch" key={group.id} role="none">
              <button
                type="button"
                role="treeitem"
                id={groupId}
                aria-label={group.label}
                aria-level={1}
                aria-expanded={expanded}
                aria-controls={groupItemsId(group.id)}
                aria-owns={expanded ? groupItemsId(group.id) : undefined}
                tabIndex={tabbableId === groupId ? 0 : -1}
                className={`expandable-side-nav-category${currentGroup?.id === group.id ? " is-current" : ""}`}
                onFocus={() => setAnchor(groupId)}
                onClick={() => onExpandedChange(group.id, !expanded)}
              >
                <group.icon size={14} strokeWidth={1.7} className="expandable-side-nav-icon" aria-hidden />
                <span className="expandable-side-nav-label">{group.label}</span>
                <span className="expandable-side-nav-chevron" aria-hidden data-expanded={expanded} />
              </button>
              <div className="expandable-side-nav-group ui-side-nav-guide" role="group" id={groupItemsId(group.id)} hidden={!expanded}>
                {expanded && group.items.map((item) => {
                  const active = item.id === activeId;
                  const domId = itemId(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="treeitem"
                      id={domId}
                      aria-level={2}
                      aria-selected={active}
                      aria-current={active ? "page" : undefined}
                      tabIndex={tabbableId === domId ? 0 : -1}
                      className={`expandable-side-nav-item${active ? " is-active" : ""}`}
                      onFocus={() => setAnchor(domId)}
                      onClick={() => onSelect(item.id)}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </nav>
  );
}
