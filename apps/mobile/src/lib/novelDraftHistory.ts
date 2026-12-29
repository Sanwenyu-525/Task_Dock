// 手机本机草稿历史（v1）纯函数层：版本模型、规范化、留痕增删与裁剪、行级对比、
// 恢复校验、策略摘要、体积估算、去重、笔记标题/正文生成、自动留痕时机判断。
//
// 边界：历史只保存在本机 SQLite kv（键 novel.draftHistory.v1），不写业务表、不入 outbox、
// 不进同步；本文件不 import React Native / expo / db，可独立单测。
// 存储结构：{ [projectId]: { [chapterId]: NovelDraftHistoryVersion[] } }，数组按时间倒序（最新在前）。

import {
  countNovelDraftWords,
  normalizeNovelDraftContent,
  DRAFT_CONTENT_MAX,
} from "./novelEditDrafts";

/** 当前编辑器草稿在列表中的合成 id（它不是一条已落库历史）。 */
export const CURRENT_DRAFT_HISTORY_ID = "current";

export type NovelDraftHistoryTrigger =
  | "auto"
  | "manual"
  | "before_send"
  | "before_restore";

export const DRAFT_HISTORY_TRIGGERS: readonly NovelDraftHistoryTrigger[] = [
  "auto",
  "manual",
  "before_send",
  "before_restore",
];

export const DRAFT_HISTORY_TRIGGER_LABELS: Record<NovelDraftHistoryTrigger, string> = {
  auto: "自动保存",
  manual: "手动留痕",
  before_send: "发送到电脑前",
  before_restore: "恢复前备份",
};

export interface NovelDraftHistoryVersion {
  id: string;
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  /** 留痕时间戳（epoch ms）；非法值规范化为 0 */
  savedAt: number;
  trigger: NovelDraftHistoryTrigger;
  /** 不含空白字符的字数 */
  wordCount: number;
  /** 相对时间上相邻更早一版的字数差；最早一版为 null */
  deltaWords: number | null;
  /** 该版本是否已标记为「发送到电脑」（发送前快照） */
  sentTag?: boolean;
}

export type NovelDraftHistoryMap = Record<
  string,
  Record<string, NovelDraftHistoryVersion[]>
>;

/** 自动留痕间隔（分钟）；0 = 关闭自动留痕（手动 / 发送前 / 恢复前快照不受影响）。 */
export type NovelDraftHistoryInterval = 0 | 3 | 5 | 10;
export type NovelDraftHistoryMaxVersions = 10 | 20 | 50;

export interface NovelDraftHistorySettings {
  autoIntervalMin: NovelDraftHistoryInterval;
  maxVersions: NovelDraftHistoryMaxVersions;
}

export const DRAFT_HISTORY_INTERVAL_OPTIONS: readonly NovelDraftHistoryInterval[] = [
  0, 3, 5, 10,
];
export const DRAFT_HISTORY_MAX_OPTIONS: readonly NovelDraftHistoryMaxVersions[] = [
  10, 20, 50,
];
export const DEFAULT_DRAFT_HISTORY_SETTINGS: NovelDraftHistorySettings = {
  autoIntervalMin: 3,
  maxVersions: 20,
};

/** 单条版本除正文外的 JSON 结构开销估算（id/标题/时间/触发等字段），用于体积估算。 */
const VERSION_OVERHEAD_BYTES = 180;

export interface DraftHistoryScope {
  projectIds?: ReadonlySet<string>;
  chapters?: Record<string, ReadonlySet<string>>;
}

function finiteNonNegative(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function normalizeTitle(value: unknown): string {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

function isTrigger(value: unknown): value is NovelDraftHistoryTrigger {
  return typeof value === "string" && (DRAFT_HISTORY_TRIGGERS as readonly string[]).includes(value);
}

/** 读取路径规范化：坏 JSON / 缺 id / 正文超限 / 字段类型错误逐条丢弃；时间非法回落 0。 */
function cleanChapter(
  raw: unknown,
  projectId: string,
  chapterId: string,
): NovelDraftHistoryVersion[] | null {
  if (!Array.isArray(raw)) return null;
  const out: NovelDraftHistoryVersion[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.id !== "string" || !record.id) continue;
    if (typeof record.content !== "string") continue;

    const title = normalizeTitle(record.title);
    const content = normalizeNovelDraftContent(record.content);
    if (content.length > DRAFT_CONTENT_MAX) continue;

    const savedAt = finiteNonNegative(record.savedAt);
    const wordCount = countNovelDraftWords(content);

    out.push({
      id: record.id,
      projectId:
        typeof record.projectId === "string" && record.projectId
          ? record.projectId
          : projectId,
      chapterId:
        typeof record.chapterId === "string" && record.chapterId
          ? record.chapterId
          : chapterId,
      title,
      content,
      savedAt,
      trigger: isTrigger(record.trigger) ? record.trigger : "auto",
      // 字数始终以正文重算，避免历史脏值；delta 在排序后统一重算。
      wordCount,
      deltaWords: null,
      sentTag: record.sentTag === true,
    });
  }
  if (out.length === 0) return null;
  return recomputeDraftDeltas(sortDraftHistoryDesc(out));
}

/** 规范化整份历史 map；scope 存在时丢弃未知作品 / 失效章节。损坏 JSON 由调用方 catch。 */
export function normalizeDraftHistoryMap(
  raw: unknown,
  scope?: DraftHistoryScope,
): NovelDraftHistoryMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: NovelDraftHistoryMap = {};
  for (const projectId of Object.keys(source)) {
    if (scope?.projectIds && !scope.projectIds.has(projectId)) continue;
    const book = source[projectId];
    if (!book || typeof book !== "object" || Array.isArray(book)) continue;
    const allowedChapters = scope?.chapters?.[projectId];
    const cleanBook: Record<string, NovelDraftHistoryVersion[]> = {};
    for (const chapterId of Object.keys(book as Record<string, unknown>)) {
      if (allowedChapters && !allowedChapters.has(chapterId)) continue;
      const versions = cleanChapter(
        (book as Record<string, unknown>)[chapterId],
        projectId,
        chapterId,
      );
      if (versions) cleanBook[chapterId] = versions;
    }
    if (Object.keys(cleanBook).length > 0) out[projectId] = cleanBook;
  }
  return out;
}

/** 设置规范化：只接受白名单值，缺省 / 非法回落默认（3 分钟、20 个）。 */
export function normalizeDraftHistorySettings(raw: unknown): NovelDraftHistorySettings {
  const source = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
  const interval = source.autoIntervalMin;
  const max = source.maxVersions;
  return {
    autoIntervalMin:
      typeof interval === "number" &&
      (DRAFT_HISTORY_INTERVAL_OPTIONS as readonly number[]).includes(interval)
        ? (interval as NovelDraftHistoryInterval)
        : DEFAULT_DRAFT_HISTORY_SETTINGS.autoIntervalMin,
    maxVersions:
      typeof max === "number" &&
      (DRAFT_HISTORY_MAX_OPTIONS as readonly number[]).includes(max)
        ? (max as NovelDraftHistoryMaxVersions)
        : DEFAULT_DRAFT_HISTORY_SETTINGS.maxVersions,
  };
}

/** 时间倒序（savedAt 大的在前）；同时间保持原相对顺序。 */
export function sortDraftHistoryDesc(
  versions: readonly NovelDraftHistoryVersion[],
): NovelDraftHistoryVersion[] {
  return [...versions].sort((a, b) => b.savedAt - a.savedAt);
}

/**
 * 按相邻更早版本重算 deltaWords。
 * 入参要求时间倒序；最后一条（最早）为 null。返回新数组，不改原数组。
 */
export function recomputeDraftDeltas(
  versionsDesc: readonly NovelDraftHistoryVersion[],
): NovelDraftHistoryVersion[] {
  return versionsDesc.map((version, index) => {
    const older = versionsDesc[index + 1];
    return {
      ...version,
      deltaWords: older ? version.wordCount - older.wordCount : null,
    };
  });
}

/** 内容是否与最近一版相同（换行规范化后比较；标题不参与去重）。 */
export function isSameDraftHistoryContent(a: string, b: string): boolean {
  return normalizeNovelDraftContent(a) === normalizeNovelDraftContent(b);
}

export interface AddDraftHistoryVersionInput {
  id: string;
  projectId: string;
  chapterId: string;
  title: unknown;
  content: unknown;
  savedAt?: number;
  trigger: NovelDraftHistoryTrigger;
  sentTag?: boolean;
}

export type AddDraftHistoryVersionResult =
  | {
      added: true;
      version: NovelDraftHistoryVersion;
      versions: NovelDraftHistoryVersion[];
    }
  | {
      added: false;
      reason: "duplicate" | "invalid";
      version: null;
      versions: NovelDraftHistoryVersion[];
    };

/**
 * 向某章历史追加一个版本（新→旧）：
 * - 标题 / 正文规范化，正文超上限或缺少 id / 归属返回 invalid；
 * - 与最近一版正文相同则去重（duplicate），不产生新版本；
 * - delta 相对追加前的最近一版计算，按 maxVersions 裁剪此同源候选数组，并重算全部 delta。
 * 注意：正式持久层不能将混合/未认领历史直接传入此通用裁剪工具，必须先核验保留资格。
 */
export function addDraftHistoryVersion(
  versions: readonly NovelDraftHistoryVersion[],
  input: AddDraftHistoryVersionInput,
  settings: NovelDraftHistorySettings = DEFAULT_DRAFT_HISTORY_SETTINGS,
  now: number = Date.now(),
): AddDraftHistoryVersionResult {
  if (!input.id || !input.projectId || !input.chapterId) {
    return { added: false, reason: "invalid", version: null, versions: [...versions] };
  }
  const content = normalizeNovelDraftContent(input.content);
  if (content.length > DRAFT_CONTENT_MAX) {
    return { added: false, reason: "invalid", version: null, versions: [...versions] };
  }
  const title = normalizeTitle(input.title);
  const savedAt = finiteNonNegative(input.savedAt) || now;
  const previous = versions[0] ?? null;
  if (previous && isSameDraftHistoryContent(previous.content, content)) {
    return { added: false, reason: "duplicate", version: null, versions: [...versions] };
  }

  const wordCount = countNovelDraftWords(content);
  const deltaWords = previous ? wordCount - previous.wordCount : null;
  const version: NovelDraftHistoryVersion = {
    id: input.id,
    projectId: input.projectId,
    chapterId: input.chapterId,
    title,
    content,
    savedAt,
    trigger: input.trigger,
    wordCount,
    deltaWords,
    sentTag: input.sentTag === true,
  };

  const capped = [version, ...versions].slice(0, settings.maxVersions);
  return {
    added: true,
    version,
    versions: recomputeDraftDeltas(capped),
  };
}

/** 按 id 查找版本；找不到返回 undefined。 */
export function getDraftHistoryVersion(
  versions: readonly NovelDraftHistoryVersion[],
  id: string,
): NovelDraftHistoryVersion | undefined {
  return versions.find((v) => v.id === id);
}

/**
 * 取某版本的「上一版」（时间上相邻更早的一版）。
 * 当前合成稿（CURRENT_DRAFT_HISTORY_ID）的上一版是列表第一条（最近保存的历史）。
 */
export function getOlderDraftVersion(
  versionsDesc: readonly NovelDraftHistoryVersion[],
  id: string,
): NovelDraftHistoryVersion | null {
  if (id === CURRENT_DRAFT_HISTORY_ID) return versionsDesc[0] ?? null;
  const index = versionsDesc.findIndex((v) => v.id === id);
  if (index < 0) return null;
  return versionsDesc[index + 1] ?? null;
}

/**
 * 计算某版本相对更早一版的字数差。
 * 当前稿需要传入实时 currentContent；历史版本使用自身 wordCount。
 */
export function getDraftHistoryDelta(
  versionsDesc: readonly NovelDraftHistoryVersion[],
  id: string,
  currentContent?: string,
): number | null {
  if (id === CURRENT_DRAFT_HISTORY_ID) {
    const latest = versionsDesc[0];
    if (!latest) return null;
    return countNovelDraftWords(currentContent ?? "") - latest.wordCount;
  }
  const version = getDraftHistoryVersion(versionsDesc, id);
  if (!version) return null;
  const older = getOlderDraftVersion(versionsDesc, id);
  if (!older) return null;
  return version.wordCount - older.wordCount;
}

/** 字数差文案：+36 字 / -12 字 / 字数未变 / 初始版本。 */
export function formatDraftDelta(delta: number | null): string {
  if (delta == null) return "初始版本";
  if (delta > 0) return `+${delta} 字`;
  if (delta < 0) return `${delta} 字`;
  return "字数未变";
}

/** 正文首行摘要：取第一个非空行，超出 max 字截断并加省略号。 */
export function draftHistoryFirstLine(content: string, max = 56): string {
  const line = normalizeNovelDraftContent(content)
    .split("\n")
    .map((s) => s.trim())
    .find((s) => s.length > 0);
  if (!line) return "（空正文）";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

// ── 行级 diff（LCS） ─────────────────────────────────────────────────────────

export interface DraftHistoryDiffOp {
  type: "equal" | "added" | "removed";
  text: string;
}

export interface DraftHistoryLineDiff {
  ops: DraftHistoryDiffOp[];
  /** 新增行数 */
  addedLines: number;
  /** 删除行数 */
  removedLines: number;
  /** 相邻删除段 + 新增段配对出的改写行数（近似：连续增删块取较小值） */
  changedLines: number;
  addedWords: number;
  removedWords: number;
  /** 新正文相对旧正文的字数变化 */
  wordDelta: number;
}

/**
 * 按行做 LCS 对比。oldContent 为旧稿、newContent 为新稿；
 * 新增行（新稿有、旧稿无）标 added，删除行标 removed。
 */
export function diffDraftHistoryLines(
  oldContent: string,
  newContent: string,
): DraftHistoryLineDiff {
  const a = normalizeNovelDraftContent(oldContent).split("\n");
  const b = normalizeNovelDraftContent(newContent).split("\n");
  const n = a.length;
  const m = b.length;

  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const ops: DraftHistoryDiffOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ type: "equal", text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ type: "removed", text: a[i] });
      i += 1;
    } else {
      ops.push({ type: "added", text: b[j] });
      j += 1;
    }
  }
  while (i < n) {
    ops.push({ type: "removed", text: a[i] });
    i += 1;
  }
  while (j < m) {
    ops.push({ type: "added", text: b[j] });
    j += 1;
  }

  let addedLines = 0;
  let removedLines = 0;
  let addedWords = 0;
  let removedWords = 0;
  let changedLines = 0;
  let runAdded = 0;
  let runRemoved = 0;
  const flushRun = () => {
    if (runAdded > 0 && runRemoved > 0) {
      changedLines += Math.min(runAdded, runRemoved);
    }
    runAdded = 0;
    runRemoved = 0;
  };

  for (const op of ops) {
    if (op.type === "added") {
      addedLines += 1;
      addedWords += countNovelDraftWords(op.text);
      runAdded += 1;
    } else if (op.type === "removed") {
      removedLines += 1;
      removedWords += countNovelDraftWords(op.text);
      runRemoved += 1;
    } else {
      flushRun();
    }
  }
  flushRun();

  return {
    ops,
    addedLines,
    removedLines,
    changedLines,
    addedWords,
    removedWords,
    wordDelta: countNovelDraftWords(newContent) - countNovelDraftWords(oldContent),
  };
}

// ── 恢复校验 ───────────────────────────────────────────────────────────────

export interface DraftHistoryRestoreValidation {
  ok: boolean;
  reason?: string;
}

/**
 * 恢复前校验：目标版本必须存在且正文非空；传入当前稿时，内容与当前一致则无需恢复。
 */
export function validateDraftHistoryRestore(
  target: Pick<NovelDraftHistoryVersion, "content"> | null | undefined,
  currentContent?: string,
): DraftHistoryRestoreValidation {
  if (!target) return { ok: false, reason: "未找到要恢复的版本" };
  if (!target.content || !target.content.trim()) {
    return { ok: false, reason: "该版本正文为空，无法恢复" };
  }
  if (
    currentContent !== undefined &&
    isSameDraftHistoryContent(target.content, currentContent)
  ) {
    return { ok: false, reason: "所选版本与当前草稿内容一致" };
  }
  return { ok: true };
}

// ── 时间格式化 ───────────────────────────────────────────────────────────────

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

function sameCalendarDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 列表时间：今天 HH:mm / 昨天 HH:mm / 本年 MM-DD HH:mm / 跨年 YYYY-MM-DD HH:mm。 */
export function formatDraftHistoryTime(timestamp: number, now: number = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  const current = new Date(now);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameCalendarDay(date, current)) return `今天 ${hm}`;
  const yesterday = new Date(current);
  yesterday.setDate(current.getDate() - 1);
  if (sameCalendarDay(date, yesterday)) return `昨天 ${hm}`;
  const md = `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  if (date.getFullYear() === current.getFullYear()) return `${md} ${hm}`;
  return `${date.getFullYear()}-${md} ${hm}`;
}

/** 笔记标题用短时间：当天只显示 HH:mm，否则 MM-DD HH:mm。 */
export function formatDraftHistoryTimeShort(
  timestamp: number,
  now: number = Date.now(),
): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  const current = new Date(now);
  const hm = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (sameCalendarDay(date, current)) return hm;
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${hm}`;
}

/** 笔记正文用完整时间。 */
export function formatDraftHistoryTimeFull(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

// ── 策略摘要与体积估算 ─────────────────────────────────────────────────────

export function formatDraftHistoryInterval(min: number): string {
  if (min === 0) return "关闭";
  return `每 ${min} 分钟`;
}

/** UTF-8 字节数（中文按 3 字节，代理对按 4 字节）；用于本机占用估算。 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** 估算一章历史当前占用字节：正文/标题 UTF-8 字节 + 每条结构开销。 */
export function estimateDraftHistoryBytes(
  versions: readonly NovelDraftHistoryVersion[],
): number {
  let total = 0;
  for (const version of versions) {
    total +=
      utf8ByteLength(version.title) +
      utf8ByteLength(version.content) +
      VERSION_OVERHEAD_BYTES;
  }
  return total;
}

/** 人类可读体积：0 → 0 KB；不足 1KB 显示 B；以上保留一位小数 MB / 整数 KB。 */
export function formatDraftHistoryBytes(bytes: number): string {
  if (bytes <= 0) return "0 KB";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 策略摘要：「自动留痕：每 3 分钟 / 最多 20 个版本 · 占用约 128 KB」。
 * 不传 versions 时占用按 0 KB 展示（首次写稿空历史）。
 */
export function summarizeDraftHistoryPolicy(
  settings: NovelDraftHistorySettings,
  versions?: readonly NovelDraftHistoryVersion[],
): string {
  const autoText =
    settings.autoIntervalMin === 0
      ? "自动留痕：已关闭"
      : `自动留痕：${formatDraftHistoryInterval(settings.autoIntervalMin)}`;
  const size = versions
    ? formatDraftHistoryBytes(estimateDraftHistoryBytes(versions))
    : "0 KB";
  return `${autoText} / 最多 ${settings.maxVersions} 个版本 · 占用约 ${size}`;
}

/** 上限清理说明（关闭自动留痕时强调关键快照仍保留）。 */
export function draftHistoryCapacityNote(
  settings: NovelDraftHistorySettings,
): string {
  const max = settings.maxVersions;
  if (settings.autoIntervalMin === 0) {
    return `自动留痕已关闭；手动留痕、发送到电脑前快照和恢复前备份仍可使用。每章最多保留 ${max} 个版本，仅裁剪已核实同源的最旧版本，未核实的旧历史保留。没有安全位置时暂不新增；尚未达到50版可提高上限后重试。`;
  }
  return `自动留痕每 ${settings.autoIntervalMin} 分钟一次，每章最多保留 ${max} 个版本，仅裁剪已核实同源的最旧版本；旧历史不自动认领或清除。手动 / 发送前 / 恢复前快照同样计入上限，没有安全位置时暂不新增；尚未达到50版可提高上限后重试。`;
}

// ── 另存为笔记 ─────────────────────────────────────────────────────────────

function normalizeNoteTitleBase(value: unknown): string {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

/**
 * 生成「另存为笔记」标题：优先当前章节标题，回退版本自带标题，
 * 形如「雾里的灯塔（09:32）」；标题为空时用「未命名章节」。
 */
export function buildDraftHistoryNoteTitle(
  version: Pick<NovelDraftHistoryVersion, "title" | "savedAt">,
  chapterTitle?: string,
): string {
  const base =
    normalizeNoteTitleBase(chapterTitle) ||
    normalizeNoteTitleBase(version.title) ||
    "未命名章节";
  const shortTime = formatDraftHistoryTimeShort(version.savedAt);
  return shortTime ? `${base}（${shortTime}）` : base;
}

/** 生成笔记正文：来源元信息 + 版本全文。 */
export function buildDraftHistoryNoteBody(
  version: Pick<
    NovelDraftHistoryVersion,
    "title" | "content" | "savedAt" | "trigger" | "wordCount"
  >,
): string {
  const title = normalizeNoteTitleBase(version.title) || "未命名章节";
  const lines = [
    "【本机草稿历史 · 另存为笔记】",
    `章节：${title}`,
    `保存时间：${formatDraftHistoryTimeFull(version.savedAt) || "未知"}`,
    `触发方式：${DRAFT_HISTORY_TRIGGER_LABELS[version.trigger]}`,
    `字数：${version.wordCount}`,
    "",
    version.content,
  ];
  return lines.join("\n");
}

// ── 自动留痕时机 ───────────────────────────────────────────────────────────

/**
 * 是否到达自动留痕间隔。intervalMin=0（关闭）永远返回 false；
 * 上次保存时间非法（首次写稿）时返回 true，保证第一次自动快照能产生。
 */
export function shouldAutoSnapshot(
  lastSavedAt: number,
  now: number,
  intervalMin: number,
): boolean {
  if (!intervalMin || intervalMin <= 0) return false;
  if (!Number.isFinite(lastSavedAt) || lastSavedAt <= 0) return true;
  return now - lastSavedAt >= intervalMin * 60_000;
}

// ── 已发送标记 ─────────────────────────────────────────────────────────────

/**
 * 给指定保存时间（或最近一次 before_send 快照，再退化为最近一版）打「已发送到电脑」标记。
 * 已带标记时原样返回；不可变更新。
 */
export function markDraftHistoryVersionSent(
  versions: readonly NovelDraftHistoryVersion[],
  savedAt?: number,
): NovelDraftHistoryVersion[] {
  if (versions.length === 0) return [...versions];
  let index = -1;
  if (typeof savedAt === "number" && Number.isFinite(savedAt) && savedAt > 0) {
    index = versions.findIndex((v) => v.savedAt === savedAt);
  }
  if (index < 0) {
    index = versions.findIndex((v) => v.trigger === "before_send");
  }
  if (index < 0) index = 0;

  // 已标记时原样返回同一引用，保证幂等调用不会产生无意义写盘。
  if (versions[index].sentTag) return versions as NovelDraftHistoryVersion[];
  const next = [...versions];
  next[index] = { ...next[index], sentTag: true };
  return next;
}
