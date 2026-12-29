//! 从真实胶囊样式读取布局宽度；不能用这个自调整小窗口的 innerWidth 推断屏幕容量。
import { DOCK_VISIBLE_PINNED_CAPACITY, planDockCapacity } from "./dockModel";

export interface DockLayoutMetrics { chrome: number; overflow: number; pitch: number }
export const DEFAULT_DOCK_LAYOUT_METRICS: DockLayoutMetrics = {
  // 未测量前采用现有 CSS：基础按钮、两条分隔线、3px gap 和 8px 左右内边距。
  chrome: 222, overflow: 49, pitch: 49,
};

function number(value: string, fallback = 0): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function outerWidth(element: HTMLElement): number {
  const style = getComputedStyle(element);
  // offsetWidth 不受 hover/拖拽变换影响；测试 DOM 无布局时读取指定测量框。
  const width = element.offsetWidth || element.getBoundingClientRect().width;
  return width + number(style.marginLeft) + number(style.marginRight);
}

export function readDockLayoutMetrics(pill: HTMLElement, previous: DockLayoutMetrics): DockLayoutMetrics {
  const style = getComputedStyle(pill);
  const gap = number(style.columnGap || style.gap, 3);
  const children = Array.from(pill.children) as HTMLElement[];
  const core = children.filter((el) => el.matches(".ds-start,.ds-taskview-btn,.ds-searchbtn,.ds-cabin-btn,.ds-dock-order-notice"));
  const dividers = children.filter((el) => el.matches(".ds-divider"));
  if (core.length < 4 || dividers.length < 2 || core.some((el) => outerWidth(el) <= 0)) return previous;
  const divider = outerWidth(dividers[0]);
  const chrome = core.reduce((sum, el) => sum + outerWidth(el), 0)
    + divider + outerWidth(dividers[dividers.length - 1])
    + (core.length + 1) * gap + number(style.paddingLeft, 8) + number(style.paddingRight, 8);
  const more = pill.querySelector<HTMLElement>(".ds-dock-more-btn");
  const overflow = (more ? outerWidth(more) : 34) + divider + 2 * gap;
  const apps = pill.querySelector<HTMLElement>(".ds-dock-apps");
  const app = apps?.querySelector<HTMLElement>(".ds-dock-btn");
  const pitch = app && apps ? outerWidth(app) + Math.max(gap, number(getComputedStyle(apps).columnGap || getComputedStyle(apps).gap, gap)) : previous.pitch;
  // 保守取整避免分数 DPR / 像素舍入挤占邻岛，同时由实际快照和原生空间限制容量。
  return { chrome: Math.ceil(chrome), overflow: Math.ceil(overflow), pitch: Math.ceil(pitch) };
}

export function dockSlots(width: number | null | undefined, layout: DockLayoutMetrics, pinned: number, running: number, captureWidthCss?: number) {
  const result = planDockCapacity(width, layout.chrome, layout.overflow, layout.pitch, pinned, running, captureWidthCss);
  if (result.kind === "fit") return { fixed: result.fixed, running: result.running, mode: result.kind };
  if (result.kind === "legacy") return { fixed: DOCK_VISIBLE_PINNED_CAPACITY, running: Number.POSITIVE_INFINITY, mode: result.kind };
  // 未知 / 极窄布局先收进原有溢出菜单；保留所有基础操作与所有应用访问，不假装已安全适配邻岛。
  return { fixed: 0, running: 0, mode: result.kind };
}
