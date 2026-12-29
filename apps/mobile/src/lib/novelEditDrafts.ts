// 小说编辑草稿（v1 本机草稿层）纯函数：规范化、计数、增删查。
//
// 边界：草稿只保存在本机 SQLite kv（键 novel.editDrafts.v1），不写业务表、不入 outbox、
// 不进同步。本文件不 import React Native / expo / db，可独立单测。
// 结构：{ [projectId]: { [chapterId]: NovelEditDraft } }

export const DRAFT_TITLE_MAX = 80;
export const DRAFT_CONTENT_MAX = 200000;

export interface NovelEditDraft {
  /** 折叠多余空白后的章节标题（≤80 字） */
  title: string;
  /** 正文，换行统一为 \n */
  content: string;
  /** 本机保存时间戳（epoch ms）；非法值回落 0 */
  savedAt: number;
  /** 进入编辑时原稿 updatedAt 基线，预留未来写回冲突判断；v1 不阻止保存 */
  baseUpdatedAt: number;
  /** 进入编辑时电脑原稿正文基线（仅用于冲突三栏合并；旧草稿缺省） */
  baseContent?: string;
}

/** The exact user-visible draft version, including its original baseline.
 * savedAt alone is insufficient when data has been restored or overwritten. */
export function sameNovelEditDraftVersion(
  actual: NovelEditDraft | null | undefined,
  expected: NovelEditDraft,
): boolean {
  return !!actual && actual.title === expected.title && actual.content === expected.content &&
    actual.savedAt === expected.savedAt && actual.baseUpdatedAt === expected.baseUpdatedAt &&
    actual.baseContent === expected.baseContent;
}

export type NovelEditDraftMap = Record<string, Record<string, NovelEditDraft>>;

/** 读取时允许出现的作品 / 章节白名单；不传则只做结构与类型校验，不校验归属。 */
export interface DraftScope {
  projectIds?: ReadonlySet<string>;
  chapters?: Record<string, ReadonlySet<string>>;
}

function finiteNonNegative(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/** 正文规范化：null/undefined 当空串，\r\n / \r 统一成 \n。 */
export function normalizeNovelDraftContent(value: unknown): string {
  return String(value == null ? "" : value).replace(/\r\n?/g, "\n");
}

/** 标题规范化：连续空白折叠成单个空格并 trim；空串返回空串。 */
function normalizeDraftTitle(value: unknown): string {
  return String(value == null ? "" : value).replace(/\s+/g, " ").trim();
}

/** 字数：不含空白字符（与阅读页口径一致）。 */
export function countNovelDraftWords(text: string): number {
  return normalizeNovelDraftContent(text).replace(/\s+/g, "").length;
}

/** 正文按空行 / 换行切段，去掉首尾空白与空段。 */
export function splitNovelDraftParagraphs(content: string): string[] {
  return normalizeNovelDraftContent(content)
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function cleanBook(
  store: unknown,
  projectId: string,
  scope?: DraftScope,
): Record<string, NovelEditDraft> | null {
  if (!store || typeof store !== "object" || Array.isArray(store)) return null;
  if (scope?.projectIds && !scope.projectIds.has(projectId)) return null;
  const allowedChapters = scope?.chapters?.[projectId];

  const clean: Record<string, NovelEditDraft> = {};
  for (const chapterId of Object.keys(store as Record<string, unknown>)) {
    if (allowedChapters && !allowedChapters.has(chapterId)) continue;
    const item = (store as Record<string, unknown>)[chapterId];
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const record = item as Record<string, unknown>;
    if (typeof record.title !== "string" || typeof record.content !== "string") continue;

    const title = normalizeDraftTitle(record.title).slice(0, DRAFT_TITLE_MAX);
    if (!title) continue;
    const content = normalizeNovelDraftContent(record.content);
    if (content.length > DRAFT_CONTENT_MAX) continue;

    const entry: NovelEditDraft = {
      title,
      content,
      savedAt: finiteNonNegative(record.savedAt),
      baseUpdatedAt: finiteNonNegative(record.baseUpdatedAt),
    };
    if (typeof record.baseContent === "string" && record.baseContent.length <= DRAFT_CONTENT_MAX) {
      entry.baseContent = normalizeNovelDraftContent(record.baseContent);
    }
    clean[chapterId] = entry;
  }
  return Object.keys(clean).length > 0 ? clean : null;
}

/**
 * 读取路径规范化：损坏 JSON / 未知作品 / 失效章节 / 字段类型错误 / 空标题 / 超限正文
 * 直接忽略；标题空白折叠、超 80 字截断；换行统一 \n；savedAt 非法回落 0。
 */
export function normalizeNovelEditDrafts(raw: unknown, scope?: DraftScope): NovelEditDraftMap {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const source = raw as Record<string, unknown>;
  const out: NovelEditDraftMap = {};
  for (const projectId of Object.keys(source)) {
    const clean = cleanBook(source[projectId], projectId, scope);
    if (clean) out[projectId] = clean;
  }
  return out;
}

/** 校验一次草稿写入；返回规范化后的草稿，不合法返回 null。 */
function validateDraft(input: {
  title: unknown;
  content: unknown;
  savedAt?: unknown;
  baseUpdatedAt?: unknown;
  baseContent?: unknown;
}): NovelEditDraft | null {
  const title = normalizeDraftTitle(input.title);
  if (!title || title.length > DRAFT_TITLE_MAX) return null;
  const content = normalizeNovelDraftContent(input.content);
  if (content.length > DRAFT_CONTENT_MAX) return null;
  const draft: NovelEditDraft = {
    title,
    content,
    savedAt: finiteNonNegative(input.savedAt),
    baseUpdatedAt: finiteNonNegative(input.baseUpdatedAt),
  };
  if (typeof input.baseContent === "string" && input.baseContent.length <= DRAFT_CONTENT_MAX) {
    draft.baseContent = normalizeNovelDraftContent(input.baseContent);
  }
  return draft;
}

/**
 * 写入一条草稿，返回新的不可变 map；内容不合法（空标题 / 超 80 字 / 正文超限）返回 null。
 * 调用方（db 层）据此决定拦截保存并在界面报错。
 */
export function upsertNovelDraft(
  map: NovelEditDraftMap,
  projectId: string,
  chapterId: string,
  draft: {
    title: unknown;
    content: unknown;
    savedAt?: unknown;
    baseUpdatedAt?: unknown;
    baseContent?: unknown;
  },
): NovelEditDraftMap | null {
  if (!projectId || !chapterId) return null;
  const cleaned = validateDraft(draft);
  if (!cleaned) return null;
  const next: NovelEditDraftMap = { ...map };
  const book = { ...(next[projectId] ?? {}) };
  book[chapterId] = cleaned;
  next[projectId] = book;
  return next;
}

/** 移除一条草稿；章节不存在时原样返回。返回新的不可变 map。 */
export function removeNovelDraft(
  map: NovelEditDraftMap,
  projectId: string,
  chapterId: string,
): NovelEditDraftMap {
  const book = map[projectId];
  if (!book || !(chapterId in book)) return map;
  const next: NovelEditDraftMap = { ...map };
  const nextBook = { ...book };
  delete nextBook[chapterId];
  if (Object.keys(nextBook).length > 0) next[projectId] = nextBook;
  else delete next[projectId];
  return next;
}

/** 取单条草稿；不存在返回 undefined。 */
export function getNovelDraft(
  map: NovelEditDraftMap,
  projectId: string,
  chapterId: string,
): NovelEditDraft | undefined {
  return map[projectId]?.[chapterId];
}

/** 某本书本机草稿条数。 */
export function countNovelDraftsForBook(map: NovelEditDraftMap, projectId: string): number {
  const book = map[projectId];
  return book ? Object.keys(book).length : 0;
}
