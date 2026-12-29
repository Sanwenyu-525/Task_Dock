// 小说草稿回传待接收快照（v2.0 本机 outbox 层）纯函数。
//
// 原型 v2.0 的发送语义落在真实端：编辑器把已保存且干净的本机草稿写入独立 kv
// （novel.draftOutbox.v1），结构 { projectId: { chapterId: { ... } } }；
// 不改 novel.editDrafts.v1、不写业务表、不改电脑原稿。后续由电脑端「待接收草稿」
// 收件箱读取这些快照（真实传输走独立通道，不开放 novel_chapter 直接 push）。
// 本文件不 import React Native / expo / db，可独立单测。

import { DRAFT_CONTENT_MAX, DRAFT_TITLE_MAX, normalizeNovelDraftContent, type NovelEditDraft } from "./novelEditDrafts";

import { validNovelDraftDestination } from "./sync/novelDraftDestination";

export const DRAFT_OUTBOX_STATUS_PENDING = "pending" as const;

export interface NovelDraftOutboxRecord {
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  /** 本机草稿保存时间（epoch ms） */
  draftSavedAt: number;
  /** 进入编辑时的原稿 updatedAt 基线；未知为 null */
  baseUpdatedAt: number | null;
  /** 发送时间（epoch ms）；同章重复发送递增保证区分 */
  sentAt: number;
  status: typeof DRAFT_OUTBOX_STATUS_PENDING;
  /** 本机发送授权身份；旧记录无此字段，不允许自动补投。 */
  destination?: string;
  /** 曾换授权或解除配对，旧记录保留但不得再次自动认领。 */
  held?: true;
  /** 手机编辑时的原稿正文基线（仅用于桌面端冲突三栏合并；旧记录缺省为空串） */
  baseContent: string;
  /** 本章草稿关联的电脑端审校意见 id（手机审改回传；无关联为空数组） */
  reviewIssueIds: string[];
}

const REVIEW_ISSUE_IDS_MAX = 20;

function normalizeReviewIssueIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const id = item.trim();
    if (!id || id.length > 120 || out.includes(id)) continue;
    out.push(id);
    if (out.length >= REVIEW_ISSUE_IDS_MAX) break;
  }
  return out;
}

export type NovelDraftOutboxBookMap = Record<string, NovelDraftOutboxRecord>;
export type NovelDraftOutboxMap = Record<string, NovelDraftOutboxBookMap>;

export interface DraftOutboxScope {
  projectIds?: ReadonlySet<string>;
  chapters?: Record<string, ReadonlySet<string>>;
}

function finiteNonNegative(value: unknown): number {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return 0;
  return Math.floor(numeric);
}

function normalizeTitle(value: unknown): string {
  return String(value == null ? "" : value)
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeRecord(
  raw: unknown,
  projectId: string,
  chapterId: string,
): NovelDraftOutboxRecord | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (record.projectId !== undefined && record.projectId !== projectId) return null;
  if (record.bookId !== undefined && record.bookId !== projectId) return null;
  if (record.chapterId !== undefined && record.chapterId !== chapterId) return null;
  const title = normalizeTitle(record.title).slice(0, DRAFT_TITLE_MAX);
  if (!title) return null;
  if (typeof record.content !== "string") return null;
  const content = normalizeNovelDraftContent(record.content);
  if (content.length > DRAFT_CONTENT_MAX) return null;
  if (record.status !== DRAFT_OUTBOX_STATUS_PENDING) return null;

  let baseUpdatedAt: number | null = null;
  if (record.baseUpdatedAt !== null && record.baseUpdatedAt !== undefined) {
    const numeric = Number(record.baseUpdatedAt);
    if (Number.isFinite(numeric) && numeric >= 0) baseUpdatedAt = Math.floor(numeric);
  }
  let baseContent = "";
  if (typeof record.baseContent === "string" && record.baseContent.length <= DRAFT_CONTENT_MAX) {
    baseContent = normalizeNovelDraftContent(record.baseContent);
  }
  return {
    projectId,
    chapterId,
    title,
    content,
    draftSavedAt: finiteNonNegative(record.draftSavedAt),
    baseUpdatedAt,
    sentAt: finiteNonNegative(record.sentAt),
    status: DRAFT_OUTBOX_STATUS_PENDING,
    baseContent,
    reviewIssueIds: normalizeReviewIssueIds(record.reviewIssueIds),
    ...(record.held === true ? { held: true as const } : {}),
    ...(validNovelDraftDestination(record.destination)
      ? { destination: validNovelDraftDestination(record.destination)! }
      : {}),
  };
}

/** 读取路径规范化：损坏结构 / 未知作品章节 / 空标题 / 超限正文 / 非 pending 直接丢弃。 */
export function normalizeNovelDraftOutbox(
  raw: unknown,
  scope?: DraftOutboxScope,
): NovelDraftOutboxMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: NovelDraftOutboxMap = {};
  for (const projectId of Object.keys(source)) {
    if (scope?.projectIds && !scope.projectIds.has(projectId)) continue;
    const allowedChapters = scope?.chapters?.[projectId];
    const book = source[projectId];
    if (!book || typeof book !== "object" || Array.isArray(book)) continue;
    const cleanBook: NovelDraftOutboxBookMap = {};
    for (const chapterId of Object.keys(book as Record<string, unknown>)) {
      if (allowedChapters && !allowedChapters.has(chapterId)) continue;
      const record = normalizeRecord(
        (book as Record<string, unknown>)[chapterId],
        projectId,
        chapterId,
      );
      if (record) cleanBook[chapterId] = record;
    }
    if (Object.keys(cleanBook).length > 0) out[projectId] = cleanBook;
  }
  return out;
}

export function getNovelDraftOutboxRecord(
  map: NovelDraftOutboxMap,
  projectId: string,
  chapterId: string,
): NovelDraftOutboxRecord | null {
  if (!map || !projectId || !chapterId) return null;
  return map[projectId]?.[chapterId] ?? null;
}

export function countNovelDraftOutboxForBook(map: NovelDraftOutboxMap, projectId: string): number {
  const book = map[projectId];
  return book ? Object.keys(book).length : 0;
}

/** 写入 / 同章重复发送覆盖同一条快照；sentAt 至少比旧值大 1ms。非法输入返回 null。 */
export function upsertNovelDraftOutboxRecord(
  map: NovelDraftOutboxMap,
  input: {
    projectId: string;
    chapterId: string;
    title: unknown;
    content: unknown;
    draftSavedAt?: unknown;
    baseUpdatedAt?: unknown;
    sentAt?: unknown;
    baseContent?: unknown;
    reviewIssueIds?: unknown;
    destination?: unknown;
  },
): NovelDraftOutboxMap | null {
  const projectId = String(input.projectId ?? "");
  const chapterId = String(input.chapterId ?? "");
  if (!projectId || !chapterId) return null;
  const title = normalizeTitle(input.title);
  if (!title || title.length > DRAFT_TITLE_MAX) return null;
  const content = normalizeNovelDraftContent(input.content);
  if (content.length > DRAFT_CONTENT_MAX) return null;

  let baseUpdatedAt: number | null = null;
  if (input.baseUpdatedAt !== null && input.baseUpdatedAt !== undefined) {
    const numeric = Number(input.baseUpdatedAt);
    if (Number.isFinite(numeric) && numeric >= 0) baseUpdatedAt = Math.floor(numeric);
  }

  const next: NovelDraftOutboxMap = { ...map };
  const book: NovelDraftOutboxBookMap = { ...(next[projectId] ?? {}) };
  const previous = book[chapterId];
  let sentAt = Number(input.sentAt);
  if (!Number.isFinite(sentAt) || sentAt < 0) sentAt = Date.now();
  sentAt = Math.floor(sentAt);
  if (previous && Number.isFinite(previous.sentAt) && sentAt <= previous.sentAt) {
    sentAt = previous.sentAt + 1;
  }
  let baseContent = previous?.baseContent ?? "";
  if (typeof input.baseContent === "string" && input.baseContent.length <= DRAFT_CONTENT_MAX) {
    baseContent = normalizeNovelDraftContent(input.baseContent);
  }
  const reviewIssueIds =
    input.reviewIssueIds !== undefined
      ? normalizeReviewIssueIds(input.reviewIssueIds)
      : previous?.reviewIssueIds ?? [];
  book[chapterId] = {
    projectId,
    chapterId,
    title,
    content,
    draftSavedAt: finiteNonNegative(input.draftSavedAt),
    baseUpdatedAt,
    sentAt,
    status: DRAFT_OUTBOX_STATUS_PENDING,
    baseContent,
    reviewIssueIds,
    ...(validNovelDraftDestination(input.destination)
      ? { destination: validNovelDraftDestination(input.destination)! }
      : {}),
  };
  next[projectId] = book;
  return next;
}

/** 撤回本机待接收快照；不存在时原样返回（同一引用）。 */
export function removeNovelDraftOutboxRecord(
  map: NovelDraftOutboxMap,
  projectId: string,
  chapterId: string,
): NovelDraftOutboxMap {
  const book = map[projectId];
  if (!book || !(chapterId in book)) return map;
  const nextBook: NovelDraftOutboxBookMap = { ...book };
  delete nextBook[chapterId];
  const next: NovelDraftOutboxMap = { ...map };
  if (Object.keys(nextBook).length > 0) next[projectId] = nextBook;
  else delete next[projectId];
  return next;
}

/** 已发送快照是否仍对应编辑器当前已保存草稿（标题 / 正文 / 保存时间都一致）。 */
export function draftOutboxRecordMatchesDraft(
  record: NovelDraftOutboxRecord | null | undefined,
  draft: Pick<NovelEditDraft, "title" | "content" | "savedAt"> | null | undefined,
): boolean {
  if (!record || !draft) return false;
  return (
    record.title === draft.title &&
    record.content === draft.content &&
    record.draftSavedAt === draft.savedAt
  );
}