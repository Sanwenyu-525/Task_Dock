//! 阅读宽度（舒适 736px / 宽屏 928px）轻提示文案。
//!
//! 对齐原型 `applyWidth`：切换后仍保持 aria-pressed；若卡片可用宽不足，提示给出
//! 实际行宽与约字数；正文列未挂载（空章态）时提示切回正文后生效。纯函数，便于
//! 在 jsdom 下按三分支断言，不依赖真实布局测量。

export type ReadingWidth = "comfort" | "wide";

export const READING_WIDTH_STORAGE_KEY = "taskdock.novel.manuscript.readingWidth";

/** 读取上次选择的阅读宽度；无记录或非法值时返回 null，由调用方回退默认档。 */
export function readReadingWidth(): ReadingWidth | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(READING_WIDTH_STORAGE_KEY);
    return raw === "comfort" || raw === "wide" ? raw : null;
  } catch {
    return null;
  }
}

export function writeReadingWidth(value: ReadingWidth): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(READING_WIDTH_STORAGE_KEY, value);
  } catch {
    // 宽度记忆失败不阻断切换；当前会话仍使用已选档位。
  }
}

export interface ReadingWidthPreset {
  label: string;
  /** 目标行宽（px）：舒适 736（约 46 汉字/行），宽屏 928（约 58 汉字/行）。 */
  measure: number;
  /** 正文字号（px），用于按 `actual / fontSize` 估算每行字数。 */
  fontSize: number;
}

export const READING_WIDTH_PRESET: Record<ReadingWidth, ReadingWidthPreset> = {
  comfort: { label: "舒适", measure: 736, fontSize: 16 },
  wide: { label: "宽屏", measure: 928, fontSize: 16 },
};

/**
 * 根据当前正文列实际宽度生成轻提示文案。
 * @param actualWidth 正文列实测宽度（px）；<= 0 表示正文列尚未挂载。
 * @param fontSize 正文字号，缺省 16px。
 */
export function describeReadingWidth(
  preset: ReadingWidth,
  actualWidth: number,
  fontSize: number = READING_WIDTH_PRESET[preset].fontSize,
): string {
  const cfg = READING_WIDTH_PRESET[preset];
  if (!(actualWidth > 0)) {
    return `${cfg.label}：${cfg.measure}px 行宽，切回正文后生效`;
  }
  const cpl = Math.floor(actualWidth / fontSize + 0.01);
  const rounded = Math.round(actualWidth);
  if (actualWidth < cfg.measure - 1) {
    return `${cfg.label}：当前窗口下正文列最宽 ${rounded}px（约 ${cpl} 字/行）——${cfg.measure}px 行宽需要更宽的正文卡，已按可用宽度铺满`;
  }
  return `${cfg.label}：行宽 ${rounded}px，约 ${cpl} 字/行`;
}
