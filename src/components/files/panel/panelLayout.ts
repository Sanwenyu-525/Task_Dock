import { bindSettingsStore } from "../../../lib/filesWorkspace/persist";
import {
  PREVIEW_LIST_MIN_WIDTH,
  PREVIEW_PANE_MAX_RATIO,
} from "../../../lib/filesWorkspace/previewLayout";
import {
  PREVIEW_PANE_MAX_WIDTH,
  PREVIEW_PANE_MIN_WIDTH,
} from "../../../lib/filesWorkspace/persist";
import { useSettingsStore } from "../../../store/useSettingsStore";
import { centerPopupInViewport } from "../../ui/positioning";

/** 单个窗格的最小宽/高：拖拽分栏与布局工具共用同一套下限。 */
export const MIN_PANE_W = 220;
export const MIN_PANE_H = 140;

/**
 * 检查器宽度的**硬上限**：同时受硬天花板（720）、「列表至少保留 340px」和
 * 「检查器最多占主体宽度 45%」三重约束。宽窗格不再允许检查器无限拉宽，
 * 避免文件列表在 1200/1440 下被压成窄条。
 * 没有实测宽度（`availableWidth = 0`，首帧 / jsdom）时只返回硬天花板。
 */
export function previewPaneMaxWidth(availableWidth: number): number {
  if (availableWidth <= 0) return PREVIEW_PANE_MAX_WIDTH;
  const ratioLimit = Math.floor(availableWidth * PREVIEW_PANE_MAX_RATIO);
  return Math.max(
    PREVIEW_PANE_MIN_WIDTH,
    Math.min(
      PREVIEW_PANE_MAX_WIDTH,
      availableWidth - PREVIEW_LIST_MIN_WIDTH,
      ratioLimit,
    ),
  );
}

/**
 * 检查器内联宽度：受持久化宽度、目录窗格实测宽度和「列表至少保留 340px」三重约束。
 * `availableWidth = 0` 表示尚未实测（首帧 / jsdom），此时退回持久化值，
 * 不把「暂时测不到宽度」当成窄窗格处理。
 */
export function fitPreviewPaneWidth(width: number, availableWidth: number): number {
  if (availableWidth <= 0) return width;
  const max = previewPaneMaxWidth(availableWidth);
  return Math.min(max, Math.max(PREVIEW_PANE_MIN_WIDTH, width));
}

// store 的串行写入链绑定设置存储（模块加载即绑定，幂等）。
bindSettingsStore(() => useSettingsStore.getState());

/** 触发点是否真实可见：offsetParent 为 null（display:none / 祖先隐藏）或矩形零尺寸都视为不可见。 */
export function isElementVisible(el: HTMLElement | null): boolean {
  if (!el) return false;
  if (el.offsetParent === null) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

/**
 * 抽屉锚点解析（纯函数，便于回归）：优先打开时的触发点；它被隐藏后跟随另一可见
 * 按钮；两个都不可见返回 null，由 positionOverride 退化为视口居中，而不是落到原点。
 */
export function resolveDrawerAnchor(
  origin: "toolbar" | "more",
  layoutVisible: boolean,
  moreVisible: boolean,
): "layout" | "more" | null {
  if (origin === "more") return moreVisible ? "more" : layoutVisible ? "layout" : null;
  return layoutVisible ? "layout" : moreVisible ? "more" : null;
}

/** 锚点全部不可见时的视口居中退化位置；有锚点或抽屉未打开时返回 null。 */
export function drawerCenterOverride(
  open: boolean,
  anchor: "layout" | "more" | null,
  viewport: { width: number; height: number },
  size: { width: number; height: number } = { width: 280, height: 320 },
): { left: number; top: number } | null {
  if (!open || anchor !== null) return null;
  return centerPopupInViewport(size, viewport);
}

/**
 * 抽屉锚点可见性监听：窗口尺寸变化与**父容器**尺寸变化都要触发重算。
 * 返回取消订阅函数（组件卸载/抽屉关闭时调用）。
 */
export function watchAnchorResize(el: HTMLElement | null, onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  let observer: ResizeObserver | null = null;
  if (el && typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver(onChange);
    observer.observe(el);
  }
  return () => {
    window.removeEventListener("resize", onChange);
    observer?.disconnect();
  };
}
