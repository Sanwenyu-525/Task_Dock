//! 文件列表/网格的几何常量：行高、表头高、内容留白、三档网格尺寸与对称列几何。
//!
//! 这些数值同时参与行高、列数、滚动高度、框选命中与拖拽命中，不能只靠 CSS 修改；
//! 改动时必须同步 files/css/list-grid.css 与 columnWidths 的默认值。

import {
  DEFAULT_COL_WIDTHS,
  effectiveColWidth,
  type ColWidths,
  type ListBoundary,
} from "../../lib/filesWorkspace/columnWidths";
import type { GridSize } from "../../store/useFilesWorkspaceStore";

export const LIST_ROW_H = 26;
export const GROUP_ROW_H = 32;
/** 吸顶表头高度（与 .fw-list-head CSS 高度一致；虚拟化 headOffset 按此计入）。 */
export const LIST_HEAD_H = 26;
/** 表头可拖拽的列边界（分隔线随光标移动，两侧列互补增减，其余列不动）。 */
export const RESIZABLE_BOUNDARIES: readonly ListBoundary[] = ["name-time", "time-size", "size-type"];
/** 可拖拽目标：列边界，或行尾留白那条竖线（它同时是列区右边界，拖它按列最小宽度级联压缩）。 */
export type ResizeTarget = ListBoundary | "trail";

/**
 * 行尾线压缩前的自然列宽（完整三列）：已有持久化基线优先，否则取当前有效宽度
 * （包含默认值）。回拖时以此为上限，避免把最右列涨到 MAX 而不是它原来的宽度。
 */
export function naturalColWidths(widths: ColWidths): ColWidths {
  return {
    time: effectiveColWidth(widths, "time"),
    size: effectiveColWidth(widths, "size"),
    type: effectiveColWidth(widths, "type"),
  };
}

/** 只保留「改过」的列：等于 CSS 默认宽度的键删除（持久化仍遵守旧口径）。 */
export function pruneDefaultColWidths(widths: ColWidths): ColWidths {
  const out: ColWidths = { ...widths };
  for (const col of ["time", "size", "type"] as const) {
    if (out[col] === DEFAULT_COL_WIDTHS[col]) delete out[col];
  }
  return out;
}

/** 表头列名（去「按」字）。语言包本次被其他任务占用，暂以代码内双语映射承载，待空闲后挪入 i18n。 */
export const COLUMN_LABELS: Record<"name" | "time" | "size" | "type", { zh: string; en: string }> = {
  name: { zh: "名称", en: "Name" },
  time: { zh: "修改日期", en: "Date modified" },
  size: { zh: "大小", en: "Size" },
  type: { zh: "类型", en: "Type" },
};
export interface GridMetrics {
  /** 卡片宽高（px）；虚拟滚动、框选几何与 CSS 内联尺寸共用同一值。 */
  width: number;
  height: number;
  gap: number;
  /** 图片/视频缩略图显示尺寸（卡片主体）。 */
  thumb: number;
  /** 向缩略图缓存请求的像素尺寸（略大于显示尺寸，避免高分屏发虚）。 */
  thumbRequest: number;
  /** 普通文档/音频的图标容器尺寸：比媒体缩略图小，但仍给两行文件名留空间。 */
  docThumb: number;
  /** 文件夹图形主体的固定较大视觉区域（§15.4：明显大于文档图标容器）。 */
  folderThumb: number;
  /** 缩略图缺失时的类型图标尺寸。 */
  icon: number;
  /** 文件名行字号。 */
  fontSize: number;
}

/**
 * 三档网格卡片。文档卡片不再复用媒体的大方形缩略图区：把普通文档的图标容器
 * 收紧到 56/76/104，卡片高度同步下降；图片/视频仍使用 64/88/144 的缩略图主体；
 * 文件夹图形主体固定使用较大视觉区域（64/88/144）+ 卡片强调色底以示区分。
 * 所有数值同时参与行高、列数、滚动高度、框选与拖拽命中，不能只改 CSS。
 */
export const GRID_METRICS: Record<GridSize, GridMetrics> = {
  small: { width: 104, height: 110, gap: 8, thumb: 64, thumbRequest: 88, docThumb: 56, folderThumb: 64, icon: 28, fontSize: 11 },
  medium: { width: 144, height: 140, gap: 10, thumb: 88, thumbRequest: 120, docThumb: 76, folderThumb: 88, icon: 42, fontSize: 12 },
  large: { width: 208, height: 196, gap: 12, thumb: 144, thumbRequest: 192, docThumb: 104, folderThumb: 144, icon: 62, fontSize: 13 },
};

export const DEFAULT_GRID_SIZE: GridSize = "medium";
/**
 * 滚动容器内容盒左右内边距。镜像 files.css 的 `.fw-body { padding: 0 var(--space-1-5) }`
 * （Token 值 6px）；改这里必须同步改 CSS，两处是同一语义的唯一两份声明。
 */
export const BODY_PAD_X = 6;
/**
 * 内容顶部起始留白（2026-11-29 验收补充，与 BOTTOM_PAD 成对）：计入虚拟化换算——
 * 首行视觉起点下移、可见行范围、锚点恢复（+TOP_PAD）、框选内容坐标同源换算，
 * 不用滚动容器 CSS padding 假装，避免虚拟化计算失真。
 */
export const TOP_PAD = 12;
/**
 * 内容末尾结束留白（features §15.5）：计入虚拟化内容高度（rows*rowH+TOP_PAD+BOTTOM_PAD），
 * 不用滚动容器 CSS padding 假装，避免虚拟化换算失真。
 */
export const BOTTOM_PAD = 14;
/**
 * 列表行尾部空白带**默认**宽度（2026-11-29 验收补充，同日多轮调整）：行右预留带
 * （类型列右缘到滚动条）的 pointer 语义等同目录空白处——右键开目录菜单、按下不选中行、
 * 点击清空选择。44px = 删除按钮左隙 10 + 按钮 18 + 行右缘纯空白 16（`--fw-trail-ghost`）。
 * 用户拖动表头最后一条竖线后，实际宽度由 `trailPadFor(trailGhost)` 给出（本常量仅为默认值）。
 */
export const TRAIL_PAD = 44;

/** 网格行的几何解：列数 + 行内左右对称内边距 + 首列起点（框选/命中几何共用）。 */
export interface GridLayout {
  cols: number;
  /** 行内联 `padding: 0 rowPadX px` 的两侧对称值；左右内间距只有这一个来源。 */
  rowPadX: number;
  /** 首列起点到滚动容器边框盒左缘的距离（marquee gridPaddingX 用同一值）。 */
  gridPaddingX: number;
}

/**
 * 网格对称几何（响应式验收：左右内间距必须一致）。
 * 列数按容器宽取整后，余数不再全部落在右侧：把「容器宽 − 左右基础内边距 −
 * 已用宽度」对半分到行的左右 padding（floor 差 ≤1px 落在一侧）。
 * 列数/尺寸只来自 GRID_METRICS + 本函数；没有额外的隐藏增量，
 * 框选命中（gridPaddingX）与行内联样式共用同一结果。
 */
export function gridLayout(contentWidth: number, grid: GridMetrics): GridLayout {
  if (contentWidth <= 0) {
    // jsdom/隐藏容器占位：2 列，行内边距 0，首列起点=基础内边距（无第二来源）。
    return { cols: 2, rowPadX: 0, gridPaddingX: BODY_PAD_X };
  }
  const per = Math.max(1, Math.floor((contentWidth - BODY_PAD_X * 2 + grid.gap) / (grid.width + grid.gap)));
  const used = per * grid.width + (per - 1) * grid.gap;
  const free = Math.max(0, contentWidth - BODY_PAD_X * 2 - used);
  const rowPadX = Math.floor(free / 2);
  return { cols: per, rowPadX, gridPaddingX: BODY_PAD_X + rowPadX };
}
