// 小说正文自定义选区几何纯函数（v2.0 移动端接入）：
// React Native Text 的 onTextLayout 给出每行文字与盒子，长按 / 拖选时把触点在段内的坐标换算为字符偏移，
// 并计算选区菜单的悬浮位置。不 import React Native / expo / db，可独立单测。
// 注意：显示文本带段首缩进「　　」，偏移换算时通过 prefixLength 扣回原文下标。

export const PARAGRAPH_INDENT = "　　";

export interface TextLineBox {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SelectionMenuBox {
  /** 菜单左边缘（段内坐标，已保证不超出 maxWidth） */
  left: number;
  /** 菜单上边缘（段内坐标；优先在选区上方，上方不够时放到下方） */
  top: number;
  placement: "above" | "below";
}

function lineLength(line: TextLineBox): number {
  return Math.max(0, line.text.length);
}

/**
 * 把段落容器内的点 (x, y) 换算成显示文本字符偏移（0..totalChars）：
 * - y 在段上方 → 0；在段下方 → totalChars；
 * - 行内按 x 在线宽中的比例估算（中文等宽场景准确，英文为近似）；
 * - 触点在行右侧 / 超出时夹到行首 / 行尾。
 */
export function offsetAtPointInLayout(
  lines: readonly TextLineBox[],
  x: number,
  y: number,
  totalChars: number,
): number {
  if (!Number.isFinite(totalChars) || totalChars <= 0) return 0;
  if (!lines || lines.length === 0) return 0;
  const first = lines[0];
  if (y < first.y) return 0;
  let cumulative = 0;
  let lastBottom = first.y + first.height;
  let lastEnd = 0;
  for (const line of lines) {
    const bottom = line.y + line.height;
    if (bottom > lastBottom) lastBottom = bottom;
    const len = lineLength(line);
    if (len === 0) continue;
    lastEnd = cumulative + len;
    if (y <= bottom) {
      if (line.width <= 0) return Math.min(totalChars, cumulative);
      const clampedX = Math.max(line.x, Math.min(line.x + line.width, x));
      const ratio = (clampedX - line.x) / line.width;
      const offset = cumulative + Math.round(ratio * len);
      return Math.max(0, Math.min(totalChars, offset));
    }
    cumulative += len;
  }
  if (y > lastBottom) return Math.max(0, Math.min(totalChars, Math.max(lastEnd, totalChars)));
  return Math.max(0, Math.min(totalChars, totalChars));
}

/** 显示文本偏移扣掉段首缩进，夹回原文 [0, rawLen]。 */
export function displayOffsetToRaw(displayOffset: number, rawLen: number, prefixLength = 2): number {
  const raw = Math.round(Number(displayOffset) || 0) - prefixLength;
  return Math.max(0, Math.min(Math.max(0, rawLen), raw));
}

/** 原文偏移换算成显示文本偏移（加段首缩进）。 */
export function rawOffsetToDisplay(rawOffset: number, rawLen: number, prefixLength = 2): number {
  return Math.max(0, Math.min(Math.max(0, rawLen), Math.round(Number(rawOffset) || 0))) + prefixLength;
}

/** 拖选范围：start = min，end = max；两端相等且段落非空时自动扩 1 字，避免空摘录。 */
export function clampDragRange(
  anchor: number,
  focus: number,
  rawLen: number,
): { start: number; end: number } {
  const max = Math.max(0, rawLen);
  let a = Math.max(0, Math.min(max, Math.round(Number(anchor) || 0)));
  let b = Math.max(0, Math.min(max, Math.round(Number(focus) || 0)));
  if (a > b) [a, b] = [b, a];
  if (a === b && max > 0) {
    if (b < max) b += 1;
    else a = Math.max(0, a - 1);
  }
  return { start: a, end: b };
}

function offsetGeometry(
  lines: readonly TextLineBox[],
  displayOffset: number,
): { lineIndex: number; left: number; top: number; bottom: number } | null {
  if (lines.length === 0) return null;
  let cumulative = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const len = lineLength(line);
    if (displayOffset <= cumulative + len || i === lines.length - 1) {
      const local = Math.max(0, Math.min(len, displayOffset - cumulative));
      const charWidth = len > 0 ? line.width / len : 0;
      return {
        lineIndex: i,
        left: line.x + charWidth * local,
        top: line.y,
        bottom: line.y + line.height,
      };
    }
    cumulative += len;
  }
  return null;
}

/**
 * 选区悬浮菜单位置（段内坐标）：默认贴选区第一行上方 34px，上方空间不足时贴选区最后一行下方 6px；
 * 水平方向以选区中心对齐并夹在 [4, maxWidth - menuWidth - 4] 内（maxWidth 含左右边界）。
 */
export function selectionMenuBox(
  lines: readonly TextLineBox[],
  selectionStartDisplay: number,
  selectionEndDisplay: number,
  maxWidth: number,
  menuWidth = 140,
  menuHeight = 34,
): SelectionMenuBox {
  const start = offsetGeometry(lines, selectionStartDisplay);
  const end = offsetGeometry(lines, selectionEndDisplay);
  if (!start || !end) return { left: 4, top: 0, placement: "below" };
  const centerX = (start.left + end.left) / 2;
  const left = Math.max(4, Math.min(Math.max(4, maxWidth - menuWidth - 4), centerX - menuWidth / 2));
  if (start.top - menuHeight - 6 >= 0) {
    return { left, top: start.top - menuHeight - 6, placement: "above" };
  }
  return { left, top: end.bottom + 6, placement: "below" };
}

export interface CaretBox {
  left: number;
  top: number;
  height: number;
}

/** 拖拽时的文本光标位置（段内坐标）：贴在字符边界，细竖线高度取整行高。 */
export function caretBoxAtOffset(
  lines: readonly TextLineBox[],
  displayOffset: number,
): CaretBox | null {
  const geometry = offsetGeometry(lines, displayOffset);
  if (!geometry) return null;
  return {
    left: geometry.left,
    top: geometry.top,
    height: geometry.bottom - geometry.top,
  };
}

/** 把原文范围转成显示文本范围（加缩进偏移）；无效范围返回 null。 */
export function rawRangeToDisplay(
  range: { start: number; end: number } | null | undefined,
  rawLen: number,
  prefixLength = 2,
): { start: number; end: number } | null {
  if (!range) return null;
  const start = Math.max(0, Math.min(rawLen, range.start));
  const end = Math.max(0, Math.min(rawLen, range.end));
  if (end <= start) return null;
  return {
    start: rawOffsetToDisplay(start, rawLen, prefixLength),
    end: rawOffsetToDisplay(end, rawLen, prefixLength),
  };
}