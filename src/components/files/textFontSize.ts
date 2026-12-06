//! 只调整文本显示字号；不修改文件或 DOCX 文档字体。

export const TEXT_FONT_MIN = 11;
export const TEXT_FONT_MAX = 20;
export type TextFontStep = -1 | 1;

export function stepTextFontSize(current: number, direction: TextFontStep): number {
  return Math.min(TEXT_FONT_MAX, Math.max(TEXT_FONT_MIN, current + direction));
}
