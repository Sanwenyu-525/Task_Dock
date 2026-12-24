//! 桌面便签纯函数：字数统计、上限校验、摘要预览与保存时间格式化。
//! 不依赖 DOM 与 Tauri，便于单测。

/** 便签正文上限（字符数，与 Rust `desktop_layer::note::MAX_NOTE_CHARS` 对齐）。 */
export const MAX_NOTE_CHARS = 20_000;

export type NoteSaveStatus = "idle" | "saving" | "saved" | "error";

/** 字符数（按 Unicode 码点，兼容中文与 emoji）。 */
export function countChars(text: string): number {
  return Array.from(text).length;
}

/** 是否在上限以内。 */
export function isWithinLimit(text: string): boolean {
  return countChars(text) <= MAX_NOTE_CHARS;
}

/** 摘要首行：折叠连续空白，按预览长度截断；空文本返回空串。 */
export function previewLine(text: string, maxLength = 24): string {
  const firstLine = text.replace(/\s+/g, " ").trim();
  if (firstLine.length <= maxLength) return firstLine;
  return `${firstLine.slice(0, Math.max(1, maxLength - 1))}…`;
}

/** 保存时间本地格式化为 HH:mm；非法时间或空值返回空串。 */
export function formatSavedTime(updatedAt: string, locale: string): string {
  if (!updatedAt) return "";
  const date = new Date(updatedAt);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  } catch {
    return "";
  }
}
