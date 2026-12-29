import { normalizeNovelPageMode, type NovelPageMode } from "./novelPageInteraction";
// 小说阅读设置：只影响本机阅读页的字号 / 行距 / 字体偏好，不改正文、不参与同步。
// 规范化允许未知输入（旧版本 kv、损坏 JSON、越界值），始终收敛成可用设置。
export type NovelReaderFontId = "serif" | "sans" | "kai" | "fangsong";
export type NovelLineId = "compact" | "normal" | "relaxed";

export interface NovelReaderSettings {
  fontSize: number;
  /** 行距倍数：与阅读页 `fontSize * lineHeight` 一起换算成行高 */
  lineHeight: number;
  fontFamily: NovelReaderFontId;
  pageMode?:NovelPageMode;
}

export interface NovelLineOption {
  id: NovelLineId;
  label: string;
  value: number;
}

export interface NovelFontOption {
  id: NovelReaderFontId;
  label: string;
  /** Android assets/fonts/<family>.otf|ttf；不含字重后缀（内嵌字体仅 Regular） */
  family: string;
}

export const NOVEL_READER_FONT_MIN = 14;
export const NOVEL_READER_FONT_MAX = 24;
export const DEFAULT_NOVEL_READER_SETTINGS: NovelReaderSettings = {
  fontSize: 17,
  lineHeight: 1.95,
  fontFamily: "serif",
  pageMode: "scroll",
};

export const NOVEL_READER_LINE_OPTIONS: readonly NovelLineOption[] = [
  { id: "compact", label: "紧凑", value: 1.7 },
  { id: "normal", label: "标准", value: 1.95 },
  { id: "relaxed", label: "宽松", value: 2.2 },
];

export const NOVEL_READER_FONT_OPTIONS: readonly NovelFontOption[] = [
  { id: "serif", label: "宋体", family: "NotoSerifSC" },
  { id: "sans", label: "黑体", family: "NotoSansSC" },
  { id: "kai", label: "楷体", family: "LXGWWenKaiGB" },
  { id: "fangsong", label: "仿宋", family: "ZhuqueFangsong" },
];

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function isNovelReaderFontId(value: unknown): value is NovelReaderFontId {
  return NOVEL_READER_FONT_OPTIONS.some((option) => option.id === value);
}

export function normalizeNovelReaderSettings(raw: unknown): NovelReaderSettings {
  const source =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const rawFontSize = toFiniteNumber(source.fontSize);
  const fontSize = Math.max(
    NOVEL_READER_FONT_MIN,
    Math.min(
      NOVEL_READER_FONT_MAX,
      Math.round(rawFontSize ?? DEFAULT_NOVEL_READER_SETTINGS.fontSize),
    ),
  );
  const rawLineHeight = toFiniteNumber(source.lineHeight);
  const line = NOVEL_READER_LINE_OPTIONS.find((option) => option.value === rawLineHeight);
  const fontFamily = isNovelReaderFontId(source.fontFamily)
    ? source.fontFamily
    : DEFAULT_NOVEL_READER_SETTINGS.fontFamily;
  return {
    fontSize,
    lineHeight: line?.value ?? DEFAULT_NOVEL_READER_SETTINGS.lineHeight,
    fontFamily,
    pageMode: normalizeNovelPageMode(source.pageMode),
  };
}

export function isDefaultNovelReaderSettings(settings: NovelReaderSettings): boolean {
  return (
    settings.fontSize === DEFAULT_NOVEL_READER_SETTINGS.fontSize &&
    settings.lineHeight === DEFAULT_NOVEL_READER_SETTINGS.lineHeight &&
    settings.fontFamily === DEFAULT_NOVEL_READER_SETTINGS.fontFamily &&
    normalizeNovelPageMode(settings.pageMode) === "scroll"
  );
}

export function novelReaderLineForValue(value: number): NovelLineOption {
  return (
    NOVEL_READER_LINE_OPTIONS.find((option) => option.value === value) ??
    NOVEL_READER_LINE_OPTIONS[1]
  );
}

export function novelReaderLineIdForValue(value: number): NovelLineId {
  return novelReaderLineForValue(value).id;
}

export function novelReaderFontOption(id: NovelReaderFontId): NovelFontOption {
  return (
    NOVEL_READER_FONT_OPTIONS.find((option) => option.id === id) ??
    NOVEL_READER_FONT_OPTIONS[0]
  );
}

export function novelReaderFontFamily(id: NovelReaderFontId): string {
  return novelReaderFontOption(id).family;
}

export function novelReaderFontLabel(id: NovelReaderFontId): string {
  return novelReaderFontOption(id).label;
}

/** 标题随正文字号缓幅变化：17px 正文对应 23px 标题，14→22、24→26。 */
export function novelReaderTitleFontSize(fontSize: number): number {
  const clamped = Math.max(
    NOVEL_READER_FONT_MIN,
    Math.min(NOVEL_READER_FONT_MAX, Math.round(fontSize)),
  );
  return Math.round(23 + (clamped - 17) * 0.4);
}

/** React Native 的 lineHeight 是像素值，不在样式里支持无单位倍数。 */
export function novelReaderLineHeight(fontSize: number, multiplier: number): number {
  return Math.round(fontSize * multiplier);
}