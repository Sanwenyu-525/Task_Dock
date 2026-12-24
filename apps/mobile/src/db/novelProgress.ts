// 手机端小说接力位置与当日字数（I/K）的本机 KV 持久化。
// 位置 key：novel.localProgress.v1.<projectId>
// 字数 key：novel.dailyWords.v1.<projectId>，值为 { day, words }。
// 网络发送由 db/sync.ts 的 novel_progress outbox 负责；本文件不直接访问网络。

import { getSetting, setSetting } from "./kv";
import { getLocalDayKey } from "../lib/novelDailyGoal";

export interface LocalNovelProgress {
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  mode: "read" | "edit";
  percent: number;
  updatedAt: number;
}

export interface DailyWordsRecord {
  day: string;
  words: number;
}

const LOCAL_PROGRESS_PREFIX = "novel.localProgress.v1.";
const DAILY_WORDS_PREFIX = "novel.dailyWords.v1.";

function localProgressKey(projectId: string): string {
  return `${LOCAL_PROGRESS_PREFIX}${projectId}`;
}

function dailyWordsKey(projectId: string): string {
  return `${DAILY_WORDS_PREFIX}${projectId}`;
}

function asNonNegativeInteger(value: unknown, max = Number.MAX_SAFE_INTEGER): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(max, Math.floor(n));
}

type ProgressInput = Partial<Omit<LocalNovelProgress, "updatedAt">> & {
  updatedAt?: number;
};

function normalizeProgress(
  input: ProgressInput,
  fallbackUpdatedAt: number,
): LocalNovelProgress {
  const updatedAt =
    typeof input.updatedAt === "number" &&
    Number.isFinite(input.updatedAt) &&
    input.updatedAt > 0
      ? Math.floor(input.updatedAt)
      : fallbackUpdatedAt;

  return {
    chapterId: typeof input.chapterId === "string" ? input.chapterId : "",
    chapterTitle: typeof input.chapterTitle === "string" ? input.chapterTitle : "",
    paragraphIndex: asNonNegativeInteger(input.paragraphIndex, 1_000_000),
    mode: input.mode === "edit" ? "edit" : "read",
    percent: Math.min(100, asNonNegativeInteger(input.percent, 100)),
    updatedAt,
  };
}

function parseProgress(raw: string | null): LocalNovelProgress | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LocalNovelProgress>;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      typeof parsed.chapterId !== "string" ||
      typeof parsed.chapterTitle !== "string" ||
      typeof parsed.paragraphIndex !== "number" ||
      typeof parsed.percent !== "number" ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      parsed.updatedAt <= 0
    ) {
      return null;
    }
    return normalizeProgress(parsed, parsed.updatedAt);
  } catch {
    return null;
  }
}

export async function getLocalNovelProgress(
  projectId: string,
): Promise<LocalNovelProgress | null> {
  if (!projectId) return null;
  return parseProgress(await getSetting(localProgressKey(projectId)));
}

export async function saveLocalNovelProgress(
  projectId: string,
  progress: Omit<LocalNovelProgress, "updatedAt"> & { updatedAt?: number },
): Promise<LocalNovelProgress> {
  if (!projectId) throw new Error("projectId 不能为空");
  const now = Date.now();
  const normalized = normalizeProgress(progress, now);
  await setSetting(localProgressKey(projectId), JSON.stringify(normalized));
  return normalized;
}

function parseDailyWords(raw: string | null): DailyWordsRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DailyWordsRecord>;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof parsed.day !== "string" ||
      !/^\d{4}-\d{2}-\d{2}$/.test(parsed.day) ||
      typeof parsed.words !== "number" ||
      !Number.isFinite(parsed.words) ||
      parsed.words < 0
    ) {
      return null;
    }
    return { day: parsed.day, words: Math.floor(parsed.words) };
  } catch {
    return null;
  }
}

export async function getNovelDailyWords(
  projectId: string,
  now: number = Date.now(),
): Promise<number> {
  if (!projectId) return 0;
  const record = parseDailyWords(await getSetting(dailyWordsKey(projectId)));
  if (!record || record.day !== getLocalDayKey(now)) return 0;
  return record.words;
}

/**
 * 累计本机今日净增正文字数。delta <= 0 时不写入；跨天自动从 0 开始。
 * 返回写入后的今日字数（若 delta 非法，则返回当前今日字数）。
 */
export async function recordNovelDailyWordsDelta(
  projectId: string,
  deltaWords: number,
  now: number = Date.now(),
): Promise<number> {
  if (!projectId) return 0;
  const today = getLocalDayKey(now);
  const existing = parseDailyWords(await getSetting(dailyWordsKey(projectId)));
  const current = existing && existing.day === today ? existing.words : 0;

  if (!Number.isFinite(deltaWords) || deltaWords <= 0) return current;

  const next: DailyWordsRecord = {
    day: today,
    words: current + Math.floor(deltaWords),
  };
  await setSetting(dailyWordsKey(projectId), JSON.stringify(next));
  return next.words;
}

/**
 * 保存本机接力位置，并把最新今日字数随 novel_progress 入 outbox。
 * 离线时只写 KV/outbox，不执行网络请求；同步引擎恢复后自动 push。
 */
export async function reportNovelProgress(
  projectId: string,
  input: {
    chapterId: string;
    chapterTitle: string;
    paragraphIndex: number;
    mode: "read" | "edit";
    percent: number;
    now?: number;
  },
): Promise<void> {
  if (!projectId) throw new Error("projectId 不能为空");
  const now = input.now ?? Date.now();
  const saved = await saveLocalNovelProgress(projectId, { ...input, updatedAt: now });
  const todayWords = await getNovelDailyWords(projectId, now);

  const { queueNovelProgressSync } = await import("./sync");
  await queueNovelProgressSync({
    projectId,
    chapterId: saved.chapterId,
    chapterTitle: saved.chapterTitle,
    paragraphIndex: saved.paragraphIndex,
    mode: saved.mode,
    percent: saved.percent,
    day: getLocalDayKey(now),
    todayWords,
    updatedAt: saved.updatedAt,
  });
}
