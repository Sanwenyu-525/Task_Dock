//! 小说项目「推进」组（写作事项 / 任务关联）像素对齐统一原型（round37 / round38）的共享小件。
//!
//! 只服务这两页：
//! - 页内归档只读警告条（原型 `.st-banner`）：项目归档后替代外壳页头里的蓝色提示，
//!   文案与原型逐字一致；其他 kind 仍由项目页头承担提示，不渲染本组件。
//! - `NOVEL_CONFIRM_VARIANT`：传给 `ConfirmDialog` 的 `variant`，只改变这两页确认弹窗
//!   （删除事项 / 解除关联 / 删除本页条目的确认）的外观，共享 Dialog 默认外观不受影响。

import { TriangleAlert } from "lucide-react";
import "./novelProgressParity.css";

export type NovelProgressModule = "items" | "links";

/** 传给 `ConfirmDialog` 的 variant 值：仅小说「推进」组两页的确认弹窗使用。 */
export const NOVEL_CONFIRM_VARIANT = "novel" as const;

const ARCHIVE_TEXT: Record<NovelProgressModule, string> = {
  items: "项目已归档，当前为只读状态，不能新增、修改或删除事项。",
  links: "项目已归档，当前为只读状态，不能关联或解除任务关联。",
};

export default function NovelProgressArchiveBanner({ module }: { module: NovelProgressModule }) {
  return (
    <div
      className={`wb-novel-progress-banner wb-novel-progress-banner-${module}`}
      role="status"
      data-testid={`${module}-archive-banner`}
    >
      <TriangleAlert size={14} strokeWidth={1.8} aria-hidden="true" />
      <span>{ARCHIVE_TEXT[module]}</span>
    </div>
  );
}