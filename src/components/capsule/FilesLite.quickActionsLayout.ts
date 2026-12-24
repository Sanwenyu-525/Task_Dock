//! 首页快捷访问 chip 操作面板的锚点水平定位（纯函数，便于单测与真实 DOM 共用）。

/**
 * 面板中心对齐锚点 chip 中心，并 clamp 在面板内容宽度内。
 *
 * @param anchorCenter 锚点中心相对容器左边的 x（px）
 * @param containerWidth 容器可用宽度（px，面板内容边界）
 * @param actionsWidth 操作面板自身宽度（px；超过容器时由 CSS max-width:100% 收敛）
 * @returns 面板左边相对容器的偏移（px，整数）
 */
export function computeQuickActionsLeft(
  anchorCenter: number,
  containerWidth: number,
  actionsWidth: number,
): number {
  if (
    !Number.isFinite(anchorCenter) ||
    !Number.isFinite(containerWidth) ||
    !Number.isFinite(actionsWidth) ||
    containerWidth <= 0 ||
    actionsWidth <= 0
  ) {
    return 0;
  }
  const maxLeft = Math.max(0, containerWidth - actionsWidth);
  const rawLeft = anchorCenter - actionsWidth / 2;
  return Math.round(Math.min(maxLeft, Math.max(0, rawLeft)));
}