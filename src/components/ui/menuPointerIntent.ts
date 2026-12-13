export interface MenuPoint { x: number; y: number }

/** 指针仍在离开父项的位置与子层近边组成的走廊内，且继续朝子层移动。 */
export function isMovingToSubmenu(
  origin: MenuPoint | null,
  previous: MenuPoint | null,
  point: MenuPoint,
  submenu: Pick<DOMRect, "left" | "right" | "top" | "bottom">,
) {
  if (!origin || !previous) return false;
  const right = origin.x < submenu.left;
  const edge = right ? submenu.left : submenu.right;
  if (right ? point.x < previous.x : point.x > previous.x) return false;
  const distance = edge - origin.x;
  if (!distance) return false;
  const progress = (point.x - origin.x) / distance;
  if (progress < 0 || progress > 1) return false;
  const top = origin.y + (submenu.top - origin.y) * progress;
  const bottom = origin.y + (submenu.bottom - origin.y) * progress;
  return point.y >= top - 5 && point.y <= bottom + 5;
}
