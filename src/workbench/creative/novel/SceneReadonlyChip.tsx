//! 场景详情「只读展示值」统一胶囊。
//!
//! 数据模型里尚不存在的字段（场景类型 / 重要程度等）以及缺值的只读派生值
//! （所属章节、情绪曲线）都走同一套克制只读外观：有值 = 中性胶囊；缺值 =
//! 虚线弱底占位。它不是输入框、不带假交互，也不放假色块或假进度。
//!
//! 样式归属：`sceneBoardChips.css`（类名 `sc-ro-chip`）。

import type { ComponentType } from "react";

export interface SceneReadonlyChipProps {
  /** 只读字段左侧的语义图标（lucide 组件）。 */
  icon: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  /** 展示文本；为空字符串时按缺值态渲染。 */
  text: string;
  /** 显式标记缺值（即使传入占位文案也走虚线缺值外观）。 */
  empty?: boolean;
  /** 完整文本较长时通过统一 .ui-tooltip 委托（data-tip）展示。 */
  tip?: string;
  /** 图标尺寸，沿用既有 13px 口径。 */
  size?: number;
}

/** 缺值占位文案：与原型/既有只读口径保持一致，不编造数值。 */
export const SCENE_RO_PLACEHOLDER = "暂未提供";

export function SceneReadonlyChip({
  icon: Icon,
  text,
  empty = false,
  tip,
  size = 13,
}: SceneReadonlyChipProps) {
  const isEmpty = empty || text.trim().length === 0;
  return (
    <span
      className={`sc-ro-chip${isEmpty ? " is-empty" : ""}`}
      data-tip={tip || undefined}
      aria-label={isEmpty ? SCENE_RO_PLACEHOLDER : text}
    >
      <Icon size={size} strokeWidth={1.8} className="sc-ro-chip-icon" aria-hidden="true" />
      <span className="sc-ro-chip-t">{isEmpty ? SCENE_RO_PLACEHOLDER : text}</span>
    </span>
  );
}
