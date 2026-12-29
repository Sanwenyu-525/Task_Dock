//! 正文编辑字号偏好：范围 14–26px、1px 一档，默认跟随 CSS 的 16.5px。
//!
//! 只存数值到 localStorage，不写项目或数据库；读取失败时回退默认，
//! 不阻断正文编辑。字号默认态返回 null，表示继续使用响应式 CSS 默认值。

export const MANUSCRIPT_FONT_MIN = 14;
export const MANUSCRIPT_FONT_MAX = 26;
export const MANUSCRIPT_FONT_DEFAULT = 16.5;
export const MANUSCRIPT_FONT_STORAGE_KEY = "taskdock.novel.manuscript.fontSize";

export function clampManuscriptFontSize(value: number): number {
  const safe = Number.isFinite(value) ? value : MANUSCRIPT_FONT_DEFAULT;
  const clamped = Math.min(MANUSCRIPT_FONT_MAX, Math.max(MANUSCRIPT_FONT_MIN, safe));
  return Math.round(clamped * 2) / 2;
}

export function stepManuscriptFontSize(current: number, direction: 1 | -1): number {
  return clampManuscriptFontSize(current + direction);
}

export function formatManuscriptFontSize(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** 返回用户显式设置的字号；未设置、非法或等于默认值时返回 null（跟随默认）。 */
export function readManuscriptFontSize(): number | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(MANUSCRIPT_FONT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return null;
    const clamped = clampManuscriptFontSize(parsed);
    return clamped === MANUSCRIPT_FONT_DEFAULT ? null : clamped;
  } catch {
    return null;
  }
}

export function writeManuscriptFontSize(value: number | null): void {
  if (typeof window === "undefined") return;
  try {
    if (value === null || value === MANUSCRIPT_FONT_DEFAULT) {
      window.localStorage.removeItem(MANUSCRIPT_FONT_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(
      MANUSCRIPT_FONT_STORAGE_KEY,
      formatManuscriptFontSize(clampManuscriptFontSize(value)),
    );
  } catch {
    // 偏好记忆失败不阻断编辑；当前会话仍使用内存字号。
  }
}