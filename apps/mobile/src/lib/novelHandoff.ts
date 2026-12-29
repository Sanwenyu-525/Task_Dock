// 电脑/手机接力位置（I）的快照解析与展示纯函数。
// 数据来自 novel_companion payload 的顶层 handoff 字段；旧快照放在 settings.handoff
// 时也兼容。本文件不依赖 React Native、SQLite 或网络，坏数据一律安全降级。

export type HandoffMode = "read" | "edit";

export interface HandoffProgress {
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  mode: HandoffMode;
  percent: number;
  updatedAt: number;
}

export interface HandoffChapter {
  id: string;
  title: string;
}

export interface CompanionHandoff {
  computer: HandoffProgress | null;
  phone: HandoffProgress | null;
  chapters: HandoffChapter[];
}

export interface HandoffView {
  computer: HandoffProgress | null;
  chapterExists: boolean;
  chapterMissing: boolean;
  /** 本机进度比电脑快照新；点击主按钮时需要先让用户选择接力端。 */
  hasNewerLocal: boolean;
  /** 兼容命名：电脑位置相对本机已有更新时视为待接力。 */
  isStale: boolean;
  locationLabel: string | null;
  paragraphLabel: string | null;
  timeLabel: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asNonNegativeInteger(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.floor(n);
}

function asPercent(value: unknown): number {
  const n = asNonNegativeInteger(value, 0);
  return Math.min(100, n);
}

/** 桌面端 updatedAt 可能是毫秒时间戳或 ISO 字符串；非法值回落 0。 */
function asTime(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.floor(value);
  }
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  return 0;
}

function normalizeMode(value: unknown): HandoffMode {
  return value === "edit" ? "edit" : "read";
}

function normalizeProgress(raw: unknown): HandoffProgress | null {
  if (!isRecord(raw)) return null;
  const updatedAt = asTime(raw.updatedAt ?? raw.updated_at);
  if (updatedAt <= 0) return null;

  return {
    chapterId: asString(raw.chapterId ?? raw.chapter_id),
    chapterTitle: asString(raw.chapterTitle ?? raw.chapter_title),
    paragraphIndex: asNonNegativeInteger(raw.paragraphIndex ?? raw.paragraph_index),
    mode: normalizeMode(raw.mode),
    percent: asPercent(raw.percent),
    updatedAt,
  };
}

function normalizeChapter(raw: unknown): HandoffChapter | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  if (!id) return null;
  return { id, title: asString(raw.title ?? raw.chapterTitle) };
}

export function parseCompanionHandoff(payload: unknown): CompanionHandoff {
  const empty: CompanionHandoff = { computer: null, phone: null, chapters: [] };
  let parsed = payload;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return empty;
    }
  }
  if (!isRecord(parsed)) return empty;

  const root = parsed;
  const settings = isRecord(root.settings) ? root.settings : null;
  const source =
    isRecord(root.handoff)
      ? root.handoff
      : settings && isRecord(settings.handoff)
        ? settings.handoff
        : root;

  const chaptersRaw =
    (isRecord(source) && source.chapters) ||
    root.chapters ||
    (settings && settings.chapters);
  const chapters = Array.isArray(chaptersRaw)
    ? chaptersRaw.map(normalizeChapter).filter((item): item is HandoffChapter => item !== null)
    : [];

  return {
    computer: normalizeProgress(isRecord(source) ? source.computer : null),
    phone: normalizeProgress(isRecord(source) ? source.phone : null),
    chapters,
  };
}

export function chapterExists(
  handoff: CompanionHandoff,
  chapterId: string | null | undefined,
): boolean {
  if (!chapterId) return false;
  return handoff.chapters.some((chapter) => chapter.id === chapterId);
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function startOfLocalDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** 今天 HH:mm / 昨天 HH:mm / M月D日 HH:mm；跨年时补年份。 */
export function formatHandoffTime(ms: number, now: number = Date.now()): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  const current = new Date(now);
  const dayDiff = Math.round((startOfLocalDay(current) - startOfLocalDay(date)) / 86_400_000);
  const clock = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;

  if (dayDiff === 0) return `今天 ${clock}`;
  if (dayDiff === 1) return `昨天 ${clock}`;

  const monthDay = `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`;
  if (date.getFullYear() !== current.getFullYear()) {
    return `${date.getFullYear()}年${monthDay}`;
  }
  return monthDay;
}

/** 仅显示 HH:mm，用于“上次同步 HH:mm”等已经有日期上下文的位置。 */
export function formatHandoffClock(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const date = new Date(ms);
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

const CHAPTER_PREFIX_RE = /^第\s*[0-9零一二三四五六七八九十百千万两]+\s*章/;

/** 标题已含“第 N 章”时不重复拼接；否则按章节序号补全。 */
export function formatChapterLabel(chapterTitle: unknown, chapterNo?: number): string {
  const title = asString(chapterTitle);
  const no = typeof chapterNo === "number" && Number.isFinite(chapterNo) && chapterNo > 0
    ? Math.trunc(chapterNo)
    : null;

  if (title && CHAPTER_PREFIX_RE.test(title)) return title;
  if (no !== null) {
    const prefix = `第 ${no} 章`;
    return title ? `${prefix} ${title}` : prefix;
  }
  return title || "未知章节";
}

/** paragraphIndex 为 0-based，界面按“第 N 段”从 1 开始。 */
export function formatParagraphLabel(paragraphIndex: number): string {
  const safe = Number.isFinite(paragraphIndex) && paragraphIndex >= 0
    ? Math.floor(paragraphIndex)
    : 0;
  return `第 ${safe + 1} 段`;
}

export function formatHandoffLocation(
  progress: HandoffProgress | null,
  chapters: readonly HandoffChapter[],
  chapterNo?: number,
): string | null {
  if (!progress) return null;
  const index = chapters.findIndex((chapter) => chapter.id === progress.chapterId);
  const chapter = index >= 0 ? chapters[index] : null;
  const no = chapterNo ?? (index >= 0 ? index + 1 : undefined);
  const title = progress.chapterTitle || chapter?.title || "";
  const chapterLabel = formatChapterLabel(title, no);
  return `${chapterLabel} · ${formatParagraphLabel(progress.paragraphIndex)}`;
}

export interface ResolveHandoffViewInput {
  handoff: CompanionHandoff;
  now?: number;
  /** 手机本地新进度的 updatedAt；不传或不新于电脑时不产生二选一。 */
  localUpdatedAt?: number | null;
}

export function resolveHandoffView(input: ResolveHandoffViewInput): HandoffView {
  const { handoff, now = Date.now(), localUpdatedAt = null } = input;
  const computer = handoff.computer;
  const exists = chapterExists(handoff, computer?.chapterId);
  const hasNewerLocal =
    Boolean(computer && localUpdatedAt != null) &&
    Number.isFinite(localUpdatedAt as number) &&
    (localUpdatedAt as number) > (computer?.updatedAt ?? 0);

  return {
    computer,
    chapterExists: exists,
    chapterMissing: Boolean(computer) && !exists,
    hasNewerLocal,
    isStale: hasNewerLocal,
    locationLabel: formatHandoffLocation(computer, handoff.chapters),
    paragraphLabel: computer ? formatParagraphLabel(computer.paragraphIndex) : null,
    timeLabel: computer ? formatHandoffTime(computer.updatedAt, now) : null,
  };
}
