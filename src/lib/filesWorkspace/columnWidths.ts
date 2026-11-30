//! 文件列表列宽（列表视图表头拖拽调宽）。
//!
//! 交互语义（2026-11-22 用户确认）：手柄在**列边界**上，拖动只移动被抓住的
//! 那条分隔线——它左右两列互补增减（总宽恒定），其余列与其他分隔线不动。
//! 名称列保持 minmax(0,1fr) 弹性占满（自动吸收总宽变化），不参与存储。

export type ListColumn = "time" | "size" | "type";
/** 可拖拽的列边界（分隔线两侧的列）。 */
export type ListBoundary = "name-time" | "time-size" | "size-type";

export const DEFAULT_COL_WIDTHS: Record<ListColumn, number> = { time: 118, size: 76, type: 56 };
export const MIN_COL_WIDTHS: Record<ListColumn, number> = { time: 72, size: 48, type: 40 };
export const MAX_COL_WIDTHS: Record<ListColumn, number> = { time: 280, size: 200, type: 200 };
/** 名称列保底宽：拖 name-time 边界把日期列拖宽时，文件名不得被挤穿。 */
export const MIN_NAME_WIDTH = 96;
/**
 * 行尾纯空白宽度（删除按钮右缘 → 行右缘）：默认 16px，可由表头最后那条竖线拖动调整。
 * 竖线画在 `right: var(--fw-trail-ghost)`，与删除按钮右缘共线（用户要求对齐）。
 */
export const DEFAULT_TRAIL_GHOST = 16;
export const MIN_TRAIL_GHOST = 4;
export const MAX_TRAIL_GHOST = 120;
/** 按钮左隙(10) + 按钮(18)：留白增大时预留带跟着变宽，保证按钮不压住类型列。 */
const TRAIL_BUTTON_CHROME = 28;
/**
 * 行尾预留带宽度：默认版式 44px（左隙 10 + 按钮 18 + 空白 16）；
 * 空白调大时按「左隙恒定」外扩，调小时保持 44（左隙变宽，按钮不越界）。
 */
export function trailPadFor(ghost: number): number {
  return Math.max(44, ghost + TRAIL_BUTTON_CHROME);
}

/**
 * 拖行尾竖线：线随光标走，向右（delta>0）→ 纯空白变窄。
 * 与其他列边界同一套「线跟着鼠标、只动这一条线」的语义；返回钳制后的实际位移。
 */
export function applyTrailDrag(
  ghost: number,
  delta: number,
): { ghost: number; applied: number } {
  const next = Math.min(Math.max(round(ghost - delta), MIN_TRAIL_GHOST), MAX_TRAIL_GHOST);
  return { ghost: next, applied: round(ghost - next) };
}

/**
 * 行内水平 chrome：左内边距(8) + 行尾预留带(44) + 图标列(15) + 4×8 列间距，
 * 与 files.css 的 `.fw-row` padding 与 `--fw-trail-pad` 保持一致
 * （2026-11-29：右带从 28 加到 44，本常量同步补上右带——旧值 63 只含左右各 8）。
 * 注：用户把行尾留白调大时，真实可用宽度按 `trailPadFor()` 的增量收窄（见 FileList）。
 */
export const GRID_CHROME = 99;

export type ColWidths = Partial<Record<ListColumn, number>>;

const LIST_COLUMNS: ListColumn[] = ["time", "size", "type"];

const BOUNDARY_COLS: Record<ListBoundary, { left: ListColumn | "name"; right: ListColumn }> = {
  "name-time": { left: "name", right: "time" },
  "time-size": { left: "time", right: "size" },
  "size-type": { left: "size", right: "type" },
};

export function effectiveColWidth(widths: ColWidths, col: ListColumn): number {
  const width = widths[col];
  return typeof width === "number" ? width : DEFAULT_COL_WIDTHS[col];
}

/** 一次边界拖拽的结果：受影响列的新宽（总宽恒定，未触及列不出现）。 */
export interface BoundaryDragResult {
  widths: ColWidths;
  /** 实际生效的位移：被两侧列上下限与名称保底钳制后，可能与光标位移不同。 */
  applied: number;
}

const round = (value: number) => Math.round(value);

/**
 * 边界拖拽的唯一计算入口：`delta` 为光标位移（向右为正）。
 * 分隔线随光标移动：左列 +delta、右列 -delta，两侧各自钳制上下限；
 * name-time 边界的左列是弹性名称列——只施加名称保底约束，不落存储。
 * 任何一侧钳到限后位移停在钳制点（与 Windows 一致）。
 * 行尾留白那条竖线不属于列边界，走 `applyTrailDrag`（同样「线跟鼠标、只动这一条」）。
 */
export function applyBoundaryDrag(
  containerWidth: number,
  widths: ColWidths,
  boundary: ListBoundary,
  delta: number,
): BoundaryDragResult {
  if (!Number.isFinite(delta)) return { widths: {}, applied: 0 };
  const { left, right } = BOUNDARY_COLS[boundary];
  const width = (col: ListColumn) => effectiveColWidth(widths, col);

  let lo = -Number.MAX_VALUE;
  let hi = Number.MAX_VALUE;
  if (left === "name") {
    const rightWidth = width(right);
    const nameNow = containerWidth - GRID_CHROME - width("time") - width("size") - width("type");
    // 右列自身上下限（右列 = time - delta）与名称保底（名称 = nameNow + delta）。
    lo = Math.max(rightWidth - MAX_COL_WIDTHS[right], MIN_NAME_WIDTH - nameNow);
    hi = rightWidth - MIN_COL_WIDTHS[right];
  } else {
    const leftWidth = width(left);
    const rightWidth = width(right);
    lo = Math.max(MIN_COL_WIDTHS[left] - leftWidth, rightWidth - MAX_COL_WIDTHS[right]);
    hi = Math.min(MAX_COL_WIDTHS[left] - leftWidth, rightWidth - MIN_COL_WIDTHS[right]);
  }
  const applied = round(Math.min(Math.max(delta, lo), hi));

  const next: ColWidths = {};
  if (left === "name") {
    next[right] = round(width(right) - applied);
  } else {
    next[left] = round(width(left) + applied);
    next[right] = round(width(right) - applied);
  }
  return { widths: next, applied };
}

/** 持久化归一：非法/越界列丢弃（该列回默认），全部无效返回 undefined。 */
export function normalizeColWidths(raw: unknown): ColWidths | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const out: ColWidths = {};
  let count = 0;
  for (const col of LIST_COLUMNS) {
    const width = (raw as Record<string, unknown>)[col];
    if (
      typeof width === "number" &&
      Number.isFinite(width) &&
      width >= MIN_COL_WIDTHS[col] &&
      width <= MAX_COL_WIDTHS[col]
    ) {
      out[col] = Math.round(width);
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}
