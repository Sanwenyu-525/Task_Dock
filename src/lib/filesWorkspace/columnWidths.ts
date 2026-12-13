//! 文件列表列宽（列表视图表头拖拽调宽）。
//!
//! 交互语义（2026-11-22 用户确认）：手柄在**列边界**上，拖动只移动被抓住的
//! 那条分隔线——它左右两列互补增减（总宽恒定），其余列与其他分隔线不动。
//! 名称列保持 minmax(0,1fr) 弹性占满（自动吸收总宽变化），不参与存储。
//!
//! 行尾竖线（2026-11-30 用户确认的级联语义）：它同时是「列区右边界」和「行尾留白左边界」。
//! 向左拖时列区总宽收窄，按可见列从右往左逐列压到各自最小宽度；
//! 一列到最小宽度后不再变窄，整列随线左移、改压左边一列（弹性名称列不再替所有列吸收位移，
//! 表头不会整排被线带过去）。向右拖按同一顺序回涨到压缩前的自然宽度（`base`；缺省时固定列不回涨）。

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

const HEAD_COLUMN_GAP = 8;
/** 左内边距 8 + 图标轨 15 + 图标与名称之间的列距；每多一列再加一个列距。 */
const HEAD_NAME_CHROME = 8 + 15 + HEAD_COLUMN_GAP;

/** 行尾竖线级联拖拽的结果。 */
export interface TrailResizeResult {
  /** 级联压缩/回涨后的列宽；只含实际变化的列，调用方按原值合并。 */
  widths: ColWidths;
  /** 分隔线最终位置对应的行尾纯空白宽度。 */
  ghost: number;
  /** 分隔线实际位移（px，向右为正）；被列宽上下限钳制时小于光标位移。 */
  applied: number;
}

/**
 * 行尾竖线拖拽：
 * - 线向左（`delta < 0`）：从最右可见列向左依次压到各列下限，最后才轮到名称（保底
 *   `MIN_NAME_WIDTH`）。正在缩小的列保持左缘原位，已经到下限的右侧列随之左移。
 * - 线向右（`delta > 0`）：按同一顺序回涨，目标是压缩前的自然宽度 `base`；未传 `base`
 *   时固定列不回涨（只有名称列吸收预留带收缩），避免把某一列涨过它压缩前的宽度。
 * `headWidth` 是表头宽度，等于 `.fw-body` 的容器查询宽度，包含表头内边距。
 */
export function applyTrailResize(
  headWidth: number,
  widths: ColWidths,
  ghost: number,
  delta: number,
  base: ColWidths | null = null,
): TrailResizeResult {
  if (!Number.isFinite(delta) || !Number.isFinite(headWidth) || headWidth <= 0) {
    return { widths: {}, ghost, applied: 0 };
  }
  const padNow = trailPadFor(ghost);
  const wantedGhost = Math.min(Math.max(ghost - round(delta), MIN_TRAIL_GHOST), MAX_TRAIL_GHOST);
  const dPadWant = trailPadFor(wantedGhost) - padNow;

  // 与 files.css 容器查询对应。隐藏列不占轨道，最窄档的日期轨道上限为 96px。
  const columns: readonly ListColumn[] =
    headWidth > 560 ? ["type", "size", "time"] : headWidth > 440 ? ["size", "time"] : ["time"];
  const maxVisibleTime = headWidth <= 360 ? 96 : MAX_COL_WIDTHS.time;
  const now = {
    time: Math.min(effectiveColWidth(widths, "time"), maxVisibleTime),
    size: effectiveColWidth(widths, "size"),
    type: effectiveColWidth(widths, "type"),
  };
  const fixedWidth = columns.reduce((total, col) => total + now[col] + HEAD_COLUMN_GAP, 0);
  const nameRoom = Math.max(
    0,
    Math.floor(headWidth - HEAD_NAME_CHROME - padNow - fixedWidth - MIN_NAME_WIDTH),
  );

  // 名称列只吸收可见固定列用完后的位移。
  let dPad = dPadWant;
  if (dPad > 0) {
    const capacity = columns.reduce(
      (room, col) => room + Math.max(0, now[col] - MIN_COL_WIDTHS[col]),
      nameRoom,
    );
    dPad = Math.min(dPad, capacity);
  }

  const changed: ColWidths = {};
  let remaining = Math.abs(dPad);
  const shrinking = dPad > 0;
  for (const col of columns) {
    if (remaining <= 0) break;
    const natural = base ? Math.min(MAX_COL_WIDTHS[col], effectiveColWidth(base, col)) : now[col];
    const visibleNatural = col === "time" ? Math.min(natural, maxVisibleTime) : natural;
    const limit = shrinking ? MIN_COL_WIDTHS[col] : visibleNatural;
    const room = Math.max(0, shrinking ? now[col] - limit : limit - now[col]);
    const take = Math.min(room, remaining);
    if (take === 0) continue;
    // 回涨到可见上限时恢复原设置，以便放宽分栏后仍能显示原来的日期列宽。
    const next = now[col] + (shrinking ? -take : take);
    changed[col] = !shrinking && next === limit ? natural : next;
    remaining -= take;
  }

  const padFinal = padNow + dPad;
  const ghostFinal =
    padFinal > trailPadFor(DEFAULT_TRAIL_GHOST)
      ? round(padFinal - TRAIL_BUTTON_CHROME)
      : Math.min(wantedGhost, DEFAULT_TRAIL_GHOST);

  // 在不同宽度的分栏里回到默认留白时，也恢复先前压缩、现在被隐藏的列。
  if (base && dPad < 0 && ghostFinal <= DEFAULT_TRAIL_GHOST) {
    for (const col of LIST_COLUMNS) {
      const natural = base[col];
      if (natural !== undefined && natural > effectiveColWidth(widths, col)) changed[col] = natural;
    }
  }
  return { widths: changed, ghost: ghostFinal, applied: round(ghost - ghostFinal) };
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
 * 行尾竖线由 `applyTrailResize` 按可见列计算。
 */
export function applyBoundaryDrag(
  containerWidth: number,
  widths: ColWidths,
  boundary: ListBoundary,
  delta: number,
): BoundaryDragResult {
  if (!Number.isFinite(delta)) return { widths: {}, applied: 0 };
  // The narrow layout only displays the name and date columns. The stored
  // date width can exceed the CSS cap, but it must not produce a drag dead zone.
  if (boundary === "name-time" && containerWidth > 0 && containerWidth <= 360) {
    const max = 96;
    const visibleTime = Math.min(effectiveColWidth(widths, "time"), max);
    const applied = round(Math.min(Math.max(delta, visibleTime - max), visibleTime - MIN_COL_WIDTHS.time));
    return { widths: applied === 0 ? {} : { time: visibleTime - applied }, applied };
  }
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
