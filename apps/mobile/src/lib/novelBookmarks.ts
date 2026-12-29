// 小说书签与章节标记（v1.9 本机层）纯函数：按作品 / 章节保存章内阅读位置与时间。
//
// 边界：只保存在本机 SQLite kv（novel.bookmarks.v1），不写业务表、不入 outbox、不进同步、
// 不改阅读进度；本文件不 import React Native / expo / db，可独立单测。
// 结构：{ [projectId]: { [chapterId]: { bookId, chapterId, savedAt, percent } } }

import { sha256Hex } from "./sync/sha256";
import { decodeUTF8 } from "tweetnacl-util";

import {
  clampNovelProgressPercent,
  formatNovelProgressPercent,
  normalizeNovelProgressPercent,
} from "./novelReadingProgress";

export interface NovelBookmark {
  /** Derived from an exact raw KV leaf, never written as a new raw field. */
  localRecordVersion?:string;
  bookId: string;
  chapterId: string;
  /** 本机标记时间（epoch ms）；非法值回落 0 */
  savedAt: number;
  /** 章内位置 0..1，三位小数 */
  percent: number;
}

export type NovelBookmarkBookMap = Record<string, NovelBookmark>;
export type NovelBookmarkMap = Record<string, NovelBookmarkBookMap>;

export interface NovelBookmarkScope {
  projectIds?: ReadonlySet<string>;
  chapters?: Record<string, ReadonlySet<string>>;
}

function finiteNonNegative(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.floor(numeric);
}

/** Exact raw local record version, including unknown retained fields. */
export function localBookmarkRecordVersion(record:unknown):string {
  const serialized=JSON.stringify(record);
  if(typeof serialized!=="string")throw new Error("本机书签版本无法核验");
  return sha256Hex(decodeUTF8(serialized));
}

/** 读取路径规范化：损坏结构 / 未知作品 / 失效章节 / 非法百分比直接丢弃。 */
export function normalizeNovelBookmarks(
  raw: unknown,
  scope?: NovelBookmarkScope,
  includeLocalRecordVersion=false,
  acceptLocalRecordVersion=false,
): NovelBookmarkMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: NovelBookmarkMap = {};
  for (const projectId of Object.keys(source)) {
    if (scope?.projectIds && !scope.projectIds.has(projectId)) continue;
    const allowedChapters = scope?.chapters?.[projectId];
    const book = source[projectId];
    if (!book || typeof book !== "object" || Array.isArray(book)) continue;
    const cleanBook: NovelBookmarkBookMap = {};
    for (const chapterId of Object.keys(book as Record<string, unknown>)) {
      if (allowedChapters && !allowedChapters.has(chapterId)) continue;
      const item = (book as Record<string, unknown>)[chapterId];
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (record.bookId !== projectId || record.chapterId !== chapterId) continue;
      const percent = clampNovelProgressPercent(record.percent);
      if (percent === null) continue;
      const version=includeLocalRecordVersion?localBookmarkRecordVersion(record):
        acceptLocalRecordVersion&&typeof record.localRecordVersion==="string"&&/^[0-9a-f]{64}$/.test(record.localRecordVersion) ? record.localRecordVersion:undefined;
      cleanBook[chapterId] = {
        ...(version?{localRecordVersion:version}:{}),
        bookId: projectId,
        chapterId,
        savedAt: finiteNonNegative(record.savedAt),
        percent: normalizeNovelProgressPercent(percent),
      };
    }
    if (Object.keys(cleanBook).length > 0) out[projectId] = cleanBook;
  }
  return out;
}

export function getNovelBookmark(
  map: NovelBookmarkMap,
  projectId: string,
  chapterId: string,
): NovelBookmark | null {
  if (!map || !projectId || !chapterId) return null;
  return map[projectId]?.[chapterId] ?? null;
}

/** 写入 / 更新一条书签，返回新的不可变 map；参数非法返回 null。 */
export function upsertNovelBookmark(
  map: NovelBookmarkMap,
  projectId: string,
  chapterId: string,
  input: { percent: unknown; savedAt?: unknown },
): NovelBookmarkMap | null {
  if (!projectId || !chapterId) return null;
  const percent = clampNovelProgressPercent(input.percent);
  if (percent === null) return null;
  const next: NovelBookmarkMap = { ...map };
  const book: NovelBookmarkBookMap = { ...(next[projectId] ?? {}) };
  book[chapterId] = {
    bookId: projectId,
    chapterId,
    savedAt: finiteNonNegative(input.savedAt),
    percent: normalizeNovelProgressPercent(percent),
  };
  next[projectId] = book;
  return next;
}

/** 移除一条书签；不存在时原样返回（同一引用）。返回新的不可变 map。 */
export function removeNovelBookmark(
  map: NovelBookmarkMap,
  projectId: string,
  chapterId: string,
): NovelBookmarkMap {
  const book = map[projectId];
  if (!book || !(chapterId in book)) return map;
  const nextBook: NovelBookmarkBookMap = { ...book };
  delete nextBook[chapterId];
  const next: NovelBookmarkMap = { ...map };
  if (Object.keys(nextBook).length > 0) next[projectId] = nextBook;
  else delete next[projectId];
  return next;
}

export function countNovelBookmarksForBook(map: NovelBookmarkMap, projectId: string): number {
  const book = map[projectId];
  return book ? Object.keys(book).length : 0;
}

export interface NovelBookmarkListEntry {
  localRecordVersion?:string;
  chapterId: string;
  chapterNo: number;
  chapterTitle: string;
  percent: number;
  percentText: string;
  savedAt: number;
}

/** 目录抽屉「书签」页签列表：按目录章节顺序展开，只列出仍存在的章节。 */
export function listNovelBookBookmarks(
  map: NovelBookmarkMap,
  projectId: string,
  chapters: ReadonlyArray<{ id: string; title: string }>,
  effectiveByChapter?: Readonly<Record<string, { title: string } | undefined>>,
): NovelBookmarkListEntry[] {
  const book = map[projectId];
  if (!book) return [];
  const entries: NovelBookmarkListEntry[] = [];
  for (let index = 0; index < chapters.length; index += 1) {
    const chapter = chapters[index];
    const bookmark = book[chapter.id];
    if (!bookmark) continue;
    entries.push({
      ...(bookmark.localRecordVersion?{localRecordVersion:bookmark.localRecordVersion}:{}),
      chapterId: chapter.id,
      chapterNo: index + 1,
      chapterTitle: effectiveByChapter?.[chapter.id]?.title ?? chapter.title,
      percent: bookmark.percent,
      percentText: formatNovelProgressPercent(bookmark.percent),
      savedAt: bookmark.savedAt,
    });
  }
  return entries;
}