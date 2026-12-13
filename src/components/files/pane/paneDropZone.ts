import type { RefObject } from "react";
import type { FwDropZone } from "../../../lib/filesWorkspace/interactions";
import { getFwDragState, validateFileDrop } from "../../../lib/filesWorkspace/interactions";

export type PaneZonePayloadKind = "tabs" | "files" | "pane";

type PaneZoneResolverArgs = {
  pane: RefObject<HTMLElement | null>;
  tabbar: RefObject<HTMLDivElement | null>;
  paneId: string;
  dirPath: string;
};

/**
 * 拖拽悬停解析：把指针坐标翻译成落点（标签栏 / 边缘分栏 / 中心 / 文件夹行）。
 *
 * 命中规则按「最具体的容器优先」排列：标签栏 → 标签插入位 → 边缘分栏 → 中心；
 * 文件拖拽再按目录行优先。返回 null 表示该点不接受此类落点。
 */
export function createPaneZoneResolver({ pane, tabbar, paneId, dirPath }: PaneZoneResolverArgs) {
  return (x: number, y: number, payloadKind: PaneZonePayloadKind): FwDropZone | null => {
    const el = pane.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;

    // 布局编辑模式：落点只有「区域中心 = 交换位置」，不参与文件/标签命中。
    if (payloadKind === "pane") return { type: "pane-swap", paneId };

    const bar = tabbar.current;
    const barRect = bar?.getBoundingClientRect();
    // 标签栏优先：拖到标签栏表示「并入这个区域的标签栏 / 调整标签顺序」，
    // 不应被上边缘分栏抢走（旧实现顶边 26px 覆盖了整条标签栏，语义冲突）。
    if (payloadKind === "tabs" && bar && barRect && y >= barRect.top && y <= barRect.bottom) {
      const tabs = bar.querySelectorAll<HTMLElement>("[data-fw-tab]");
      let index = tabs.length;
      for (let i = 0; i < tabs.length; i += 1) {
        const r = tabs[i].getBoundingClientRect();
        if (x < r.left + r.width / 2) {
          index = i;
          break;
        }
      }
      return { type: "tabbar", paneId, index };
    }

    if (payloadKind === "tabs") {
      // 命中带按比例放大（22%，上限 160px；窄窗格仍有 40px 兜底），中心区保留稳定区域；
      // 旧实现固定 26px，窄窗格里几乎不可能命中，用户只能靠把手拖拽。
      const bandX = Math.min(Math.max(40, rect.width * 0.22), 160);
      const bandY = Math.min(Math.max(32, rect.height * 0.22), 160);
      const left = x - rect.left;
      const right = rect.right - x;
      const top = y - rect.top;
      const bottom = rect.bottom - y;
      const horizontal = Math.min(left, right);
      const vertical = Math.min(top, bottom);
      // 先判断更近的水平边，再判断垂直边：取距离最近的一侧，避免四角同时命中时抖动。
      if (horizontal <= bandX && horizontal <= vertical) {
        return { type: "edge", paneId, edge: left <= right ? "left" : "right" };
      }
      if (vertical <= bandY) {
        return { type: "edge", paneId, edge: top <= bottom ? "top" : "bottom" };
      }
      return { type: "center", paneId, dir: dirPath };
    }
    // 文件拖拽：目录行优先，其次窗格中心（当前目录）。
    if (!dirPath) return null;
    const dragPaths = (): string[] => {
      const p = getFwDragState().payload;
      return p && p.kind === "files" ? p.paths : [];
    };
    const under = document.elementFromPoint(x, y);
    const row = under?.closest<HTMLElement>("[data-fw-path]");
    if (row?.dataset.fwKind === "dir") {
      const target = row.dataset.fwPath ?? "";
      return validateFileDrop(dragPaths(), target)
        ? { type: "folder", paneId, path: target }
        : null;
    }
    return validateFileDrop(dragPaths(), dirPath)
      ? { type: "center", paneId, dir: dirPath }
      : null;
  };
}
