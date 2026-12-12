// 传给 Playwright locator.evaluateAll，比较当前视口内一小组元素的布局框。
// 保留原始下标，便于用 locator.nth(index) 定位，避免收集页面文字。
export function measureOverlaps(elements) {
  const boxes = [];
  const overlaps = [];
  for (const [index, element] of elements.entries()) {
    if (!element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const rect = element.getBoundingClientRect();
    const left = Math.max(rect.left, 0);
    const top = Math.max(rect.top, 0);
    const right = Math.min(rect.right, window.innerWidth);
    const bottom = Math.min(rect.bottom, window.innerHeight);
    if (right <= left || bottom <= top) continue;

    for (const other of boxes) {
      if (other.element.contains(element) || element.contains(other.element)) continue;
      const width = Math.min(right, other.right) - Math.max(left, other.left);
      const height = Math.min(bottom, other.bottom) - Math.max(top, other.top);
      if (width > 0 && height > 0) {
        overlaps.push({ first: other.index, second: index, width, height });
      }
    }
    boxes.push({ index, element, left, top, right, bottom });
  }
  return { measured: boxes.length, overlaps };
}
