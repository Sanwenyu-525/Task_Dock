// 暂存架的拖放反馈层：唯一目标提示徽标 + 保存回执的行高亮与自动过期。
//
// 两者都只吃 props：路由由主组件的原生拖放消费者决定，这里只负责「画出来」
// 与「把命中的行滚进视野、闪一下、到点撤掉」。
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { Upload } from "lucide-react";
import { UNGROUPED_BOARD_ID } from "./shelfWorkspaceConstants";
/** Purely visual: the resolved drop route is owned by the external drag handlers. */
export function ShelfDropCue({ target, copy }: { target: string; copy: boolean }) {
  const cueRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const cue = cueRef.current;
    const zone = cue?.parentElement;
    const viewport = zone?.closest<HTMLElement>(".shelf-list");
    if (!cue || !zone || !viewport) return;
    const header = zone.querySelector<HTMLElement>(
      ":scope > .shelf-group-section-head, :scope > .shelf-section-head, :scope > .shelf-section--folders",
    );
    const label = cue.firstElementChild;
    const align = () => {
      const zoneRect = zone.getBoundingClientRect();
      const viewportRect = viewport.getBoundingClientRect();
      if (!viewportRect.height) return;
      const headerRect = header?.getBoundingClientRect();
      const origin = zoneRect.top + zone.clientTop - (zone === viewport ? zone.scrollTop : 0);
      const top = Math.max(zoneRect.top, viewportRect.top);
      const bottom = Math.min(zoneRect.bottom, viewportRect.bottom);
      const contentTop = Math.max(top, headerRect?.bottom ?? top);
      const half = (label?.getBoundingClientRect().height ?? 0) / 2 + 4;
      // Keep the badge clear of the section toolbar, including collapsed sections.
      const below = viewportRect.bottom - (headerRect?.bottom ?? top);
      const above = (headerRect?.top ?? top) - viewportRect.top;
      const center = bottom - contentTop >= 2 * half ? (contentTop + bottom) / 2
        : below >= 2 * half ? Math.max(top, headerRect?.bottom ?? top) + half
        : above >= 2 * half ? (headerRect?.top ?? top) - half : null;
      cue.style.setProperty("--shelf-cue-top", Math.max(0, (zone === viewport ? contentTop : top) - origin) + "px");
      cue.style.setProperty("--shelf-cue-height", Math.max(0, bottom - (zone === viewport ? contentTop : top)) + "px");
      cue.style.setProperty("--shelf-cue-label-y", (center ?? top) - origin + "px");
      cue.style.setProperty("--shelf-cue-label-visibility", center === null || bottom <= top ||
        (zone === viewport && bottom <= contentTop) ? "hidden" : "visible");
    };
    align();
    viewport.addEventListener("scroll", align, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(align);
    observer?.observe(zone);
    if (zone !== viewport) observer?.observe(viewport);
    if (header) observer?.observe(header);
    if (label) observer?.observe(label);
    return () => {
      observer?.disconnect();
      viewport.removeEventListener("scroll", align);
    };
  }, [target, copy]);
  return (
    <div ref={cueRef} className="shelf-drop-cue">
      <div className="shelf-drop-hint" role="status" aria-live="polite">
        <Upload size={16} strokeWidth={1.75} aria-hidden="true" />
        <span>{`松开后放入「${target}」`}</span>
        <em>{copy ? "复制副本" : "引用原文件"}</em>
      </div>
    </div>
  );
}

export interface ShelfSavedDropReceipt {
  id: number;
  ids: string[];
  groupId: string;
}

/** 每批独立跟踪挂载、滚动和高亮生命周期。 */
const dropReceiptRowOwners = new WeakMap<HTMLElement, number>();

export function ShelfDropReceiptFeedback({
  receipt,
  listRef,
  visible,
  expandGroup,
  expire,
}: {
  receipt: ShelfSavedDropReceipt;
  listRef: RefObject<HTMLDivElement | null>;
  visible: boolean;
  expandGroup: (groupId: string) => void;
  expire: (id: number) => void;
}) {
  useEffect(() => {
    const list = listRef.current;
    if (!visible || !list) {
      expire(receipt.id);
      return;
    }

    expandGroup(receipt.groupId || UNGROUPED_BOARD_ID);
    const pendingIds = new Set(receipt.ids);
    const highlighted = new Map<HTMLElement, number>();
    let didScroll = false;
    let waiting = true;
    const maybeExpire = () => {
      if (!waiting && highlighted.size === 0) expire(receipt.id);
    };
    const clearHighlight = (row: HTMLElement) => {
      const owners = dropReceiptRowOwners.get(row) ?? 0;
      if (owners > 1) {
        dropReceiptRowOwners.set(row, owners - 1);
      } else {
        dropReceiptRowOwners.delete(row);
        delete row.dataset.shelfDropSaved;
      }
    };
    const reveal = () => {
      if (!waiting) return;
      for (const row of list.querySelectorAll<HTMLElement>("[data-shelf-id]")) {
        const id = row.dataset.shelfId ?? "";
        if (highlighted.has(row) || !pendingIds.delete(id)) continue;
        if (!didScroll) {
          row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
          didScroll = true;
        }
        dropReceiptRowOwners.set(row, (dropReceiptRowOwners.get(row) ?? 0) + 1);
        row.dataset.shelfDropSaved = "true";
        // 行挂载后才开始自身的高亮计时；等待加载不占用可见时长。
        highlighted.set(row, window.setTimeout(() => {
          highlighted.delete(row);
          clearHighlight(row);
          maybeExpire();
        }, 2400));
      }
      if (pendingIds.size === 0) stopWaiting();
    };
    const observer = new MutationObserver(reveal);
    const stopWaiting = () => {
      waiting = false;
      observer.disconnect();
      window.clearTimeout(waitTimer);
      maybeExpire();
    };
    // 筛选后始终不出现的条目不能无限维持观察器。
    const waitTimer = window.setTimeout(stopWaiting, 5000);
    observer.observe(list, { childList: true, subtree: true });
    reveal();
    return () => {
      waiting = false;
      observer.disconnect();
      window.clearTimeout(waitTimer);
      for (const [row, timer] of highlighted) {
        window.clearTimeout(timer);
        clearHighlight(row);
      }
    };
  }, [expandGroup, expire, listRef, receipt, visible]);
  return null;
}
