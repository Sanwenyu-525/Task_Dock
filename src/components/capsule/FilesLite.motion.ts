//! 文件面板层级切换动效：导航方向判定 + 挂载契约（纯计算，不依赖 DOM 布局）。
//!
//! 背景：首页 / 位置与驱动器 / 目录三层视图之间切换目前直接重渲染，不看内容
//! 感知不到进了哪一层。这里按「上一层 → 下一层」推断方向：进入下一层（压栈）
//! 与返回上一层（back / up）方向相反，遮住内容也能感知导航方向；动效由
//! CSS animation 一次性播放 + 视图 key 重挂载触发，不挂长 transition。
//!
//! 约束：
//! - 纯函数 `resolveFilesViewMotion` 只吃两个视图值，可单测；不含 React / DOM；
//! - 刷新（同视图重载）与首挂不带动效，不抢面板自身入场动画；
//! - 不改滚动容器、不碰分页与拖入逻辑；快速连点只重放一次性动画，不叠鬼影。

import { useRef } from "react";
import { isSubPath, normalizePath } from "../../lib/filesWorkspace/pathUtils";
import type { FilesView } from "./FilesLite.useExplorer";

/** 层级方向：进入下一层 / 返回上一层 / 不带动效。 */
export type FilesViewMotionDirection = "in" | "out" | "none";

export interface FilesViewMotion {
  direction: FilesViewMotionDirection;
  /** 层级深度（home=0 / places=1 / dir 按路径分量计数），供后续按深度调节位移。 */
  depth: number;
  /** 挂到容器上的动效类名；`none` 时为空串。 */
  className: string;
  /** data 属性值：`fs-in` / `fs-out` / `fs-none`。 */
  dataMotion: string;
}

/** 不带动效的固定契约（首挂、同视图刷新共用）。 */
const NONE_MOTION: FilesViewMotion = {
  direction: "none",
  depth: 0,
  className: "",
  dataMotion: "fs-none",
};

/** 视图层级排序：home 最浅，places 次之，dir 最深。 */
function rankOf(view: FilesView): number {
  if (view.kind === "home") return 0;
  if (view.kind === "places") return 1;
  return 2;
}

/** 目录路径深度：盘符根为 0，其下每多一段加一层（仅作层级参考）。 */
function dirDepth(path: string): number {
  const p = normalizePath(path);
  if (!p) return 0;
  const parts = p.split("\\").filter(Boolean);
  const driveParts = /^[a-zA-Z]:/.test(p) ? 1 : 0;
  return Math.max(0, parts.length - driveParts);
}

/** 两视图是否完全相同（同类型同路径）。 */
function sameView(prev: FilesView, next: FilesView): boolean {
  if (prev.kind !== next.kind) return false;
  if (prev.kind === "dir" && next.kind === "dir") return prev.path === next.path;
  return true;
}

/**
 * 推断两次视图切换的导航方向与动效契约。
 *
 * - 首挂（`prev` 为 null）：`none`，不抢面板入场动画；
 * - 同视图（刷新 / 重载）：`none`；
 * - 层级上升（home→places/dir、places→dir）：`in`；
 * - 层级下降（dir→places/home、places→home）：`out`；
 * - dir→dir：严格子目录为 `in`，父目录 / 兄弟目录为 `out`（back / up 都走这一支）。
 */
export function resolveFilesViewMotion(
  prev: FilesView | null,
  next: FilesView,
): FilesViewMotion {
  if (prev === null || sameView(prev, next)) return NONE_MOTION;

  const prevRank = rankOf(prev);
  const nextRank = rankOf(next);
  let direction: FilesViewMotionDirection;
  if (nextRank > prevRank) {
    direction = "in";
  } else if (nextRank < prevRank) {
    direction = "out";
  } else {
    // 同是 dir：新路径是旧路径的严格子目录 → 继续进入；否则视为返回。
    const prevDir = prev.kind === "dir" ? prev.path : "";
    const nextDir = next.kind === "dir" ? next.path : "";
    direction = isSubPath(prevDir, nextDir) ? "in" : "out";
  }

  const depth = next.kind === "dir" ? dirDepth(next.path) : nextRank;
  const className =
    direction === "in"
      ? "cap-fs-motion-in"
      : direction === "out"
        ? "cap-fs-motion-out"
        : "";
  return { direction, depth, className, dataMotion: `fs-${direction}` };
}

/**
 * 文件面板视图动效 hook：跟踪上一次视图，返回容器要挂的动效类名 / data 属性，
 * 以及随视图变化的重挂载 key（key 变化即重放一次性动画）。
 *
 * 返回的 `viewKey` 与面板现有 `viewKey` 口径一致：dir 按 `kind:path`，其余按 kind。
 */
export function useFilesViewMotion(view: FilesView) {
  const prevRef = useRef<FilesView | null>(null);
  const motion = resolveFilesViewMotion(prevRef.current, view);
  // 渲染期同步上一次视图：连续快速切换时 prev 不滞后（与面板内 viewRef 同口径）。
  prevRef.current = view;

  const viewKey = view.kind === "dir" ? `${view.kind}:${view.path}` : view.kind;
  return {
    motion,
    viewKey,
    className: motion.className,
    dataMotion: motion.dataMotion,
  };
}
