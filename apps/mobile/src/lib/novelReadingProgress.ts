// 小说阅读进度（本机）：按书保存「章节 + 章内比例」，比例以 0..1 存三位小数。
// 纯函数负责坏的 kv、越界比例、滚动尺寸变化时收敛，阅读页与数据层共用同一套口径。
export interface NovelReadingPosition {
  chapterId: string;
  /** 0..1，三位小数 */
  percent: number;
}

export function clampNovelProgressPercent(value: unknown): number | null {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim().length > 0
        ? Number(value)
        : NaN;
  if (!Number.isFinite(numeric)) return null;
  return Math.max(0, Math.min(1, numeric));
}

export function normalizeNovelProgressPercent(value: unknown): number {
  const clamped = clampNovelProgressPercent(value);
  if (clamped === null) return 0;
  return Math.round(clamped * 1000) / 1000;
}

export function parseNovelReadingPosition(raw: string | null): NovelReadingPosition | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (typeof record.chapterId !== "string" || record.chapterId.length === 0) return null;
    const percent = clampNovelProgressPercent(record.percent);
    if (percent === null) return null;
    return {
      chapterId: record.chapterId,
      percent: Math.round(percent * 1000) / 1000,
    };
  } catch {
    return null;
  }
}

export function formatNovelProgressPercent(percent: number): string {
  const clamped = clampNovelProgressPercent(percent);
  return `${Math.round((clamped ?? 0) * 100)}%`;
}

/** 章内滚动比例：内容不够滚动（最大滚动距离 ≤ 0）视为已到本章末尾（1）。 */
export function novelScrollRatio(
  offsetY: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  if (
    !Number.isFinite(offsetY) ||
    !Number.isFinite(contentHeight) ||
    !Number.isFinite(viewportHeight)
  ) {
    return 0;
  }
  const max = Math.max(0, contentHeight - viewportHeight);
  if (max <= 0) return 1;
  return Math.max(0, Math.min(1, offsetY / max));
}

/** 把保存的比例还原成滚动偏移；尺寸不足滚动时回到 0。 */
export function novelScrollOffsetForPercent(
  percent: number,
  contentHeight: number,
  viewportHeight: number,
): number {
  if (!Number.isFinite(contentHeight) || !Number.isFinite(viewportHeight)) return 0;
  const max = Math.max(0, contentHeight - viewportHeight);
  if (max <= 0) return 0;
  const clamped = clampNovelProgressPercent(percent) ?? 0;
  return Math.round(clamped * max);
}