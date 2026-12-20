//! 桌面层图标视图的选区、锚点与键盘光标：单击 / Ctrl 切换 / Shift 连选、
//! 空白框选（替换或追加）、全选、清空、方向键移动与文件刷新后的失效清理。

import { useCallback, useRef, useState } from "react";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";

export interface SelectionModifiers {
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
  if (left.size !== right.size) return false;
  for (const id of left) if (!right.has(id)) return false;
  return true;
}

export function useIconSelection() {
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  /** Shift 连选起点：最后一次无修饰 / Ctrl 点击项。 */
  const anchorRef = useRef<string | null>(null);
  /** 键盘方向键起点：最后一次交互或移动到的图标。 */
  const cursorRef = useRef<string | null>(null);
  /** 框选开始时的选区快照；null 表示普通（替换）框选。 */
  const marqueeBaseRef = useRef<Set<string> | null>(null);

  const getCursorId = useCallback(() => cursorRef.current, []);

  const selectItem = useCallback(
    (itemId: string, orderedIds: string[], modifiers: SelectionModifiers) => {
      if (modifiers.ctrlKey || modifiers.metaKey) {
        anchorRef.current = itemId;
        cursorRef.current = itemId;
        setSelected((previous) => {
          const next = new Set(previous);
          if (next.has(itemId)) next.delete(itemId);
          else next.add(itemId);
          return next;
        });
        return;
      }
      const anchor = anchorRef.current;
      if (modifiers.shiftKey && anchor && orderedIds.includes(anchor)) {
        const from = orderedIds.indexOf(anchor);
        const to = orderedIds.indexOf(itemId);
        if (from >= 0 && to >= 0) {
          cursorRef.current = itemId;
          const start = Math.min(from, to);
          const end = Math.max(from, to);
          setSelected((previous) => {
            const next = new Set(previous);
            for (let index = start; index <= end; index += 1) next.add(orderedIds[index]);
            return next;
          });
          return;
        }
      }
      anchorRef.current = itemId;
      cursorRef.current = itemId;
      setSelected(new Set([itemId]));
    },
    [],
  );

  const beginMarquee = useCallback((additive: boolean) => {
    marqueeBaseRef.current = additive ? new Set(selectedRef.current) : null;
  }, []);

  const applyMarquee = useCallback((ids: string[]) => {
    const base = marqueeBaseRef.current;
    if (ids.length > 0) {
      if (!base) anchorRef.current = ids[0];
      cursorRef.current = ids[ids.length - 1];
    } else if (!base) {
      anchorRef.current = null;
      cursorRef.current = null;
    }
    setSelected((previous) => {
      const next = base ? new Set(base) : new Set<string>();
      for (const id of ids) next.add(id);
      return sameSet(previous, next) ? previous : next;
    });
  }, []);

  const endMarquee = useCallback(() => {
    marqueeBaseRef.current = null;
  }, []);

  const selectAll = useCallback((items: DesktopFileItem[]) => {
    const next = new Set(items.map((item) => item.id));
    anchorRef.current = items[0]?.id ?? null;
    cursorRef.current = items[0]?.id ?? null;
    setSelected((previous) => (sameSet(previous, next) ? previous : next));
  }, []);

  const clearSelection = useCallback(() => {
    anchorRef.current = null;
    cursorRef.current = null;
    setSelected((previous) => (previous.size === 0 ? previous : new Set()));
  }, []);

  const pruneSelection = useCallback((items: DesktopFileItem[]) => {
    const alive = new Set(items.map((item) => item.id));
    if (anchorRef.current && !alive.has(anchorRef.current)) anchorRef.current = null;
    if (cursorRef.current && !alive.has(cursorRef.current)) cursorRef.current = null;
    setSelected((previous) => {
      if (previous.size === 0) return previous;
      const next = new Set([...previous].filter((id) => alive.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, []);

  /** 方向键移动：普通移动改单选，Shift 追加并保留原锚点，光标始终前移。 */
  const selectForNavigation = useCallback((targetId: string, extend: boolean) => {
    if (!extend) {
      anchorRef.current = targetId;
      cursorRef.current = targetId;
      setSelected(new Set([targetId]));
      return;
    }
    if (!anchorRef.current) anchorRef.current = cursorRef.current ?? targetId;
    cursorRef.current = targetId;
    setSelected((previous) => {
      if (previous.has(targetId)) return previous;
      const next = new Set(previous);
      next.add(targetId);
      return next;
    });
  }, []);

  return {
    selected,
    selectItem,
    beginMarquee,
    applyMarquee,
    endMarquee,
    selectAll,
    clearSelection,
    pruneSelection,
    selectForNavigation,
    getCursorId,
  };
}