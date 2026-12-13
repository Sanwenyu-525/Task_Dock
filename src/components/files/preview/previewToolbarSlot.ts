//! 检查器把文本预览的文档级工具并入「预览 / 详细信息」同一行：
//! `FilePreviewPane` 在 Tab 行右端留一个空宿主，`FileTextPreview` 通过 portal 把工具栏
//! 渲染进去，内容区只保留「搜索 + 文件元信息」一行。
//!
//! 快速预览弹窗不提供宿主（`null`），工具栏仍留在内容区顶部；两套版式共用同一个
//! `FileTextPreview`，不复制第二份工具栏，也不把字号/换行等状态提到面板层。

import { createContext, useContext } from "react";

export const PreviewToolbarSlotContext = createContext<HTMLDivElement | null>(null);

/** 宿主为空（弹窗、独立渲染、检查器首帧）时，调用方回落到内容区内的工具栏。 */
export function usePreviewToolbarSlot(): HTMLDivElement | null {
  return useContext(PreviewToolbarSlotContext);
}
