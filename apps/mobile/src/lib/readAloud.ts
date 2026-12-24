// 阅读页听稿的纯文本分段、偏移与语速工具。
// 不依赖 React Native：段落偏移用于阅读页定位、进度上报和单测。

export type ReadAloudSpeed = 0.8 | 1 | 1.25 | 1.5;

export const READ_ALOUD_SPEEDS: readonly ReadAloudSpeed[] = [0.8, 1, 1.25, 1.5] as const;

export interface ReadAloudParagraph {
  /** 从 0 开始的段落序号，与过滤后的正文顺序一致。 */
  index: number;
  text: string;
  /** 段落首个非空白字符在原始 content 中的偏移。 */
  start: number;
  /** 段落最后一个非空白字符之后的偏移（左闭右开）。 */
  end: number;
}

const LINE_PATTERN = /[^\r\n]+/g;

/**
 * 按换行拆分段落并过滤纯空白行，同时保留段落文字在原始正文中的字符偏移。
 * 单个换行也视为分段，与现有 splitNovelParagraphs 的正文口径一致。
 */
export function splitReadAloudParagraphs(content: string): ReadAloudParagraph[] {
  if (typeof content !== "string" || content.length === 0) return [];

  const paragraphs: ReadAloudParagraph[] = [];
  LINE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = LINE_PATTERN.exec(content)) !== null) {
    const raw = match[0];
    const leading = raw.length - raw.trimStart().length;
    const trailing = raw.length - raw.trimEnd().length;
    const text = raw.trim();
    if (!text) continue;

    const start = match.index + leading;
    const end = match.index + raw.length - trailing;
    paragraphs.push({ index: paragraphs.length, text, start, end });
  }

  return paragraphs;
}

/**
 * 返回偏移所在段落。
 * - 偏移落在段尾字符上仍属于当前段；
 * - 偏移落在段落间空白时，归到前一段（空行中的光标通常仍属于上一段）；
 * - 越界偏移夹紧到首/末段；无段落返回 -1。
 */
export function paragraphIndexAtOffset(content: string, offset: number): number {
  const paragraphs = splitReadAloudParagraphs(content);
  if (paragraphs.length === 0) return -1;

  const clampedOffset = Math.max(0, Math.min(content.length, Number.isFinite(offset) ? offset : 0));

  for (let index = 0; index < paragraphs.length; index += 1) {
    const paragraph = paragraphs[index];
    if (clampedOffset >= paragraph.start && clampedOffset <= paragraph.end) {
      return index;
    }
    if (clampedOffset < paragraph.start) {
      // 光标位于上一段后的空白分隔区。
      return index === 0 ? 0 : index - 1;
    }
  }

  return paragraphs.length - 1;
}

/** 返回指定段落首个非空白字符的原始偏移；非法序号返回 -1。 */
export function paragraphStartOffset(content: string, index: number): number {
  const paragraphs = splitReadAloudParagraphs(content);
  if (!Number.isInteger(index) || index < 0 || index >= paragraphs.length) return -1;
  return paragraphs[index].start;
}

/** 固定一位小数显示 1.0×，非整数保留必要的末位（1.25×）。 */
export function formatReadAloudRate(rate: ReadAloudSpeed): string {
  if (Number.isInteger(rate)) return `${rate.toFixed(1)}×`;
  return `${rate.toFixed(2).replace(/0$/, "")}×`;
}

/** 0.8 → 1 → 1.25 → 1.5 → 0.8。 */
export function nextReadAloudSpeed(rate: ReadAloudSpeed): ReadAloudSpeed {
  const currentIndex = READ_ALOUD_SPEEDS.indexOf(rate);
  if (currentIndex < 0) return READ_ALOUD_SPEEDS[0];
  return READ_ALOUD_SPEEDS[(currentIndex + 1) % READ_ALOUD_SPEEDS.length];
}

/**
 * 估算段落朗读毫秒数。真实时长以系统 TTS 的 onDone 为准；
 * 该函数只用于无回调兜底、测试和进度提示。
 */
export function estimateReadAloudMs(text: string, rate: ReadAloudSpeed): number {
  const safeText = typeof text === "string" ? text : "";
  const safeRate = Number.isFinite(rate) && rate > 0 ? rate : 1;
  const base = Math.max(1400, Math.min(4200, safeText.length * 26));
  return Math.round(base / safeRate);
}
