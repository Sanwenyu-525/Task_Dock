// 小说只读副本查询层（v14）：书架、目录与正文。
//
// 数据由桌面端 pull 推进来（novel_project / novel_volume / novel_chapter），手机端只读：
// 本文件不写业务表、不入 outbox；唯一会写的是本机 kv 里的「上次读到」——只用于本机续读，
// 不同步、不上传。列表查询一律不 SELECT content，正文只在打开单章时按 id 单独取。
import {
  normalizeNovelReaderSettings,
  type NovelReaderSettings,
} from "../lib/novelReaderSettings";
import {
  normalizeNovelProgressPercent,
  parseNovelReadingPosition,
  type NovelReadingPosition,
} from "../lib/novelReadingProgress";
import {
  buildNovelSearchResult,
  normalizeNovelQuery,
  NOVEL_SEARCH_HISTORY_LIMIT,
  type NovelSearchChapterInput,
  type NovelSearchProjectInput,
  type NovelSearchResult,
  type NovelSearchVolumeInput,
} from "../lib/novelSearch";
import {
  normalizeNovelEditDrafts,
  removeNovelDraft,
  upsertNovelDraft,
  type NovelEditDraftMap,
} from "../lib/novelEditDrafts";
import {
  normalizeNovelAnnotations,
  removeNovelAnnotation,
  upsertNovelAnnotation,
  type AnnotationScope,
  type NovelAnnotationMap,
} from "../lib/novelAnnotations";
import {
  normalizeNovelBookmarks,
  removeNovelBookmark,
  upsertNovelBookmark,
  type NovelBookmarkMap,
  type NovelBookmarkScope,
} from "../lib/novelBookmarks";
import {
  normalizeNovelDraftOutbox,
  removeNovelDraftOutboxRecord,
  upsertNovelDraftOutboxRecord,
  type DraftOutboxScope,
  type NovelDraftOutboxMap,
} from "../lib/novelDraftOutbox";

import { getDatabase } from "./database";
import { deleteSetting, getSetting, setSetting } from "./kv";

export interface NovelProject {
  id: string;
  name: string;
  status: string;
  note: string;
  volumeCount: number;
  chapterCount: number;
  wordCount: number;
  updatedAt: number;
  /** 最近更新的章节（按目录顺序连续编号；没有章节时为 null / 0 / ""） */
  lastChapterId: string | null;
  lastChapterNo: number;
  lastChapterTitle: string;
}

export interface NovelVolumeMeta {
  id: string;
  title: string;
  sortOrder: number;
}

export interface NovelChapterMeta {
  id: string;
  volumeId: string | null;
  title: string;
  wordCount: number;
  sortOrder: number;
  updatedAt: number;
}

export interface NovelChapter extends NovelChapterMeta {
  projectId: string;
  content: string;
}

interface ProjectRow {
  id: string;
  name: string;
  status: string;
  note: string;
  updated_at: number;
}

interface StatsRow {
  volume_count: number;
  chapter_count: number;
  word_count: number;
}

interface VolumeRow {
  id: string;
  title: string;
  sort_order: number;
}

interface ChapterMetaRow {
  id: string;
  volume_id: string | null;
  title: string;
  word_count: number;
  sort_order: number;
  updated_at: number;
}

interface ChapterRow extends ChapterMetaRow {
  project_id: string;
  content: string;
}

/**
 * 「章节在手机侧可见」的统一条件：章节本身未删，且它所属的卷（如果有）也未删。
 * 桌面端删除卷时不会逐章发墓碑，这里按卷存活过滤，避免目录里出现挂在已删卷下的孤儿章。
 */
const VISIBLE_CHAPTER = `c.deleted_at IS NULL
  AND (c.volume_id IS NULL OR EXISTS (
    SELECT 1 FROM novel_volumes v
     WHERE v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
  ))`;

/** 目录顺序：卷（sort_order, created_at）→ 章（sort_order, created_at）；未分卷章节排在最后。 */
const CHAPTER_ORDER = `
  ORDER BY
    CASE WHEN c.volume_id IS NULL THEN 1 ELSE 0 END ASC,
    COALESCE(v.sort_order, 0) ASC,
    COALESCE(v.created_at, 0) ASC,
    COALESCE(v.id, '') ASC,
    c.sort_order ASC,
    c.created_at ASC,
    c.id ASC`;

async function loadProjectStats(projectId: string): Promise<StatsRow> {
  const db = getDatabase();
  const volumes = await db.getFirstAsync<{ n: number }>(
    "SELECT COUNT(*) AS n FROM novel_volumes WHERE project_id = ? AND deleted_at IS NULL",
    [projectId],
  );
  const chapters = await db.getFirstAsync<{ n: number; words: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(c.word_count), 0) AS words
       FROM novel_chapters c
      WHERE c.project_id = ? AND ${VISIBLE_CHAPTER}`,
    [projectId],
  );
  return {
    volume_count: volumes?.n ?? 0,
    chapter_count: chapters?.n ?? 0,
    word_count: chapters?.words ?? 0,
  };
}

async function buildProject(row: ProjectRow): Promise<NovelProject> {
  const stats = await loadProjectStats(row.id);
  // 最近更新章节：在目录顺序里找 updated_at 最大的一章；「第 n 章」序号取目录顺序（跨卷连续）。
  const chapters = await listNovelChapters(row.id);
  let lastIndex = -1;
  for (let index = 0; index < chapters.length; index += 1) {
    if (lastIndex < 0 || chapters[index].updatedAt > chapters[lastIndex].updatedAt) lastIndex = index;
  }
  const last = lastIndex >= 0 ? chapters[lastIndex] : null;
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    note: row.note,
    volumeCount: stats.volume_count,
    chapterCount: stats.chapter_count,
    wordCount: stats.word_count,
    updatedAt: row.updated_at,
    lastChapterId: last?.id ?? null,
    lastChapterNo: lastIndex >= 0 ? lastIndex + 1 : 0,
    lastChapterTitle: last?.title ?? "",
  };
}

/** 书架：全部未删小说项目，按最近更新时间倒序；不读取任何章节正文。 */
export async function listNovelProjects(): Promise<NovelProject[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<ProjectRow>(
    `SELECT id, name, status, note, updated_at
       FROM novel_projects
      WHERE deleted_at IS NULL
      ORDER BY updated_at DESC, id ASC`,
  );
  const result: NovelProject[] = [];
  for (const row of rows) result.push(await buildProject(row));
  return result;
}

/** 单本元信息 + 统计；项目不存在或已删返回 null。 */
export async function getNovel(projectId: string): Promise<NovelProject | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<ProjectRow>(
    `SELECT id, name, status, note, updated_at
       FROM novel_projects
      WHERE id = ? AND deleted_at IS NULL`,
    [projectId],
  );
  return row ? buildProject(row) : null;
}

/** 卷列表（目录分组标题用），按 sort_order, created_at 排序。 */
export async function listNovelVolumes(projectId: string): Promise<NovelVolumeMeta[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<VolumeRow>(
    `SELECT id, title, sort_order
       FROM novel_volumes
      WHERE project_id = ? AND deleted_at IS NULL
      ORDER BY sort_order ASC, created_at ASC, id ASC`,
    [projectId],
  );
  return rows.map((row) => ({ id: row.id, title: row.title, sortOrder: row.sort_order }));
}

/** 目录章列表：不取正文；按卷内顺序 + 章顺序排列，未分卷章节在最后。 */
export async function listNovelChapters(projectId: string): Promise<NovelChapterMeta[]> {
  const db = getDatabase();
  const rows = await db.getAllAsync<ChapterMetaRow>(
    `SELECT c.id, c.volume_id, c.title, c.word_count, c.sort_order, c.updated_at
       FROM novel_chapters c
       LEFT JOIN novel_volumes v
         ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
      WHERE c.project_id = ? AND ${VISIBLE_CHAPTER}
      ${CHAPTER_ORDER}`,
    [projectId],
  );
  return rows.map((row) => ({
    id: row.id,
    volumeId: row.volume_id,
    title: row.title,
    wordCount: row.word_count,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at,
  }));
}

/** 单章正文（含所属项目 / 卷）；已删或不存在返回 null。 */
export async function getNovelChapter(chapterId: string): Promise<NovelChapter | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<ChapterRow>(
    `SELECT id, project_id, volume_id, title, content, word_count, sort_order, updated_at
       FROM novel_chapters
      WHERE id = ? AND deleted_at IS NULL`,
    [chapterId],
  );
  if (!row) return null;
  return {
    id: row.id,
    projectId: row.project_id,
    volumeId: row.volume_id,
    title: row.title,
    content: row.content,
    wordCount: row.word_count,
    sortOrder: row.sort_order,
    updatedAt: row.updated_at,
  };
}

const LAST_READ_PREFIX = "novel.lastRead.";
export const NOVEL_READER_SETTINGS_KEY = "novel.readerSettings.v1";
// 新进度也挂在 lastRead 前缀下（后缀 .position），解除配对时现有清理
// `DELETE FROM kv WHERE key LIKE 'novel.lastRead.%'` 会一并清掉，无需改同步层清理逻辑。
const POSITION_SUFFIX = ".position";

function positionKey(projectId: string): string {
  return `${LAST_READ_PREFIX}${projectId}${POSITION_SUFFIX}`;
}

/** 本机阅读设置：四字体 / 字号 / 行距；损坏或缺失时收敛到默认值，不上传。 */
export async function getNovelReaderSettings(): Promise<NovelReaderSettings> {
  const raw = await getSetting(NOVEL_READER_SETTINGS_KEY);
  if (!raw) return normalizeNovelReaderSettings(null);
  try {
    return normalizeNovelReaderSettings(JSON.parse(raw));
  } catch {
    return normalizeNovelReaderSettings(null);
  }
}

export async function setNovelReaderSettings(settings: unknown): Promise<NovelReaderSettings> {
  const normalized = normalizeNovelReaderSettings(settings);
  await setSetting(NOVEL_READER_SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

/**
 * 本机阅读位置：章节 id + 章内比例（0..1）。
 * 优先读新 key；旧版本只有 `novel.lastRead.<projectId>` 字符串，按章首（0%）兼容。
 */
export async function getNovelReadingPosition(
  projectId: string,
): Promise<NovelReadingPosition | null> {
  if (!projectId) return null;
  const stored = parseNovelReadingPosition(await getSetting(positionKey(projectId)));
  if (stored) return stored;
  const legacy = await getSetting(`${LAST_READ_PREFIX}${projectId}`);
  return legacy && legacy.length > 0 ? { chapterId: legacy, percent: 0 } : null;
}

/** 本机阅读进度：某本小说上次读到的章节 id（只存本机，不上传）。 */
export async function getNovelReadingProgress(projectId: string): Promise<string | null> {
  const position = await getNovelReadingPosition(projectId);
  return position?.chapterId ?? null;
}

/** 记录阅读位置；翻章从章首开始时 percent 传 0。 */
export async function setNovelReadingPosition(
  projectId: string,
  chapterId: string,
  percent: number,
): Promise<void> {
  if (!projectId || !chapterId) return;
  const position: NovelReadingPosition = {
    chapterId,
    percent: normalizeNovelProgressPercent(percent),
  };
  await setSetting(positionKey(projectId), JSON.stringify(position));
}

/** 旧接口：只记章节，相当于把该章位置重置到章首。 */
export async function setNovelReadingProgress(projectId: string, chapterId: string): Promise<void> {
  if (!projectId || !chapterId) return;
  await setSetting(`${LAST_READ_PREFIX}${projectId}`, chapterId);
  await setNovelReadingPosition(projectId, chapterId, 0);
}

/** 解除配对时一并清掉本机阅读进度（章节与章内比例一起归零）。 */
export async function clearNovelReadingProgress(projectId: string): Promise<void> {
  const db = getDatabase();
  await db.runAsync("DELETE FROM kv WHERE key = ? OR key = ?", [
    `${LAST_READ_PREFIX}${projectId}`,
    positionKey(projectId),
  ]);
}

// ── 编辑草稿（仅本机 kv；不改原稿、不写业务表、不入 outbox、不进同步） ──────────────

/** 本机编辑草稿 kv 键；解除配对 / 重置同步不清理该键，重新同步后同 projectId + chapterId 恢复显示。 */
export const NOVEL_EDIT_DRAFTS_KEY = "novel.editDrafts.v1";

/** 读取全部本机草稿（规范化后）；损坏 JSON 按无草稿处理，不抛错。 */
export async function getNovelEditDrafts(): Promise<NovelEditDraftMap> {
  const raw = await getSetting(NOVEL_EDIT_DRAFTS_KEY);
  if (!raw) return {};
  try {
    return normalizeNovelEditDrafts(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * 写入一条本机草稿。内容不合法（空标题 / 超 80 字 / 正文超限）抛错；
 * SQLite 写失败由底层抛出，界面保持未保存态，不写假成功。
 */
export async function saveNovelEditDraft(
  projectId: string,
  chapterId: string,
  draft: {
    title: string;
    content: string;
    savedAt?: number;
    baseUpdatedAt?: number;
    /** 进入编辑时的原稿正文基线（冲突三栏合并用；旧草稿缺省为空） */
    baseContent?: string;
  },
): Promise<void> {
  const drafts = await getNovelEditDrafts();
  const next = upsertNovelDraft(drafts, projectId, chapterId, draft);
  if (!next) {
    throw new Error("草稿内容不合法：标题不能为空且不能超过 80 字，正文不能超过 20 万字");
  }
  await setSetting(NOVEL_EDIT_DRAFTS_KEY, JSON.stringify(next));
}

/** 移除一条本机草稿（还原原稿）；草稿不存在视为成功。 */
export async function deleteNovelEditDraft(projectId: string, chapterId: string): Promise<void> {
  const drafts = await getNovelEditDrafts();
  const next = removeNovelDraft(drafts, projectId, chapterId);
  await setSetting(NOVEL_EDIT_DRAFTS_KEY, JSON.stringify(next));
}

// ── 摘录与想法（仅本机 kv；不改原稿、不写业务表、不入 outbox、不进同步与搜索 / 字数统计） ──

/** 本机摘录与想法 kv 键；解除配对 / 重置同步不清理该键，只存本机、不写回电脑原稿。 */
export const NOVEL_ANNOTATIONS_KEY = "novel.annotations.v1";

/**
 * 读取全部本机摘录与想法（规范化后）；损坏 JSON 按空处理，不抛错。
 * 传入 scope 时，未知作品 / 失效章节在读取时丢弃。
 */
export async function getNovelAnnotations(scope?: AnnotationScope): Promise<NovelAnnotationMap> {
  const raw = await getSetting(NOVEL_ANNOTATIONS_KEY);
  if (!raw) return {};
  try {
    return normalizeNovelAnnotations(JSON.parse(raw), scope);
  } catch {
    return {};
  }
}

/**
 * 写入一条摘录 / 想法并返回写入后的全量 map。
 * 摘录为空、段落序号非法或想法超 500 字抛错；SQLite 写失败由底层抛出，界面保持面板与输入，不写假成功。
 */
export async function saveNovelAnnotation(
  projectId: string,
  chapterId: string,
  paraIndex: number,
  annotation: { excerpt: string; note: string; savedAt?: number },
): Promise<NovelAnnotationMap> {
  const current = await getNovelAnnotations();
  const next = upsertNovelAnnotation(current, projectId, chapterId, paraIndex, annotation);
  if (!next) {
    throw new Error("摘录内容不合法：摘录不能为空且不能超过 120 字，想法不能超过 500 字");
  }
  await setSetting(NOVEL_ANNOTATIONS_KEY, JSON.stringify(next));
  return next;
}

/** 移除一条摘录 / 想法并返回写入后的全量 map；不存在视为成功，写盘失败由底层抛出。 */
export async function deleteNovelAnnotation(
  projectId: string,
  chapterId: string,
  paraIndex: number,
): Promise<NovelAnnotationMap> {
  const current = await getNovelAnnotations();
  const next = removeNovelAnnotation(current, projectId, chapterId, paraIndex);
  await setSetting(NOVEL_ANNOTATIONS_KEY, JSON.stringify(next));
  return next;
}

// ── 书签与章节标记（仅本机 kv；不改原稿与阅读进度、不入 outbox、不进同步） ──────────

/** 本机书签 kv 键；解除配对 / 重置同步不清理该键，只存本机。 */
export const NOVEL_BOOKMARKS_KEY = "novel.bookmarks.v1";

export async function getNovelBookmarks(scope?: NovelBookmarkScope): Promise<NovelBookmarkMap> {
  const raw = await getSetting(NOVEL_BOOKMARKS_KEY);
  if (!raw) return {};
  try {
    return normalizeNovelBookmarks(JSON.parse(raw), scope);
  } catch {
    return {};
  }
}

/** 写入 / 更新本章书签并返回写入后的全量 map；百分比非法抛错，写盘失败由底层抛出。 */
export async function saveNovelBookmark(
  projectId: string,
  chapterId: string,
  percent: number,
  savedAt: number = Date.now(),
): Promise<NovelBookmarkMap> {
  const current = await getNovelBookmarks();
  const next = upsertNovelBookmark(current, projectId, chapterId, { percent, savedAt });
  if (!next) throw new Error("书签位置不合法");
  await setSetting(NOVEL_BOOKMARKS_KEY, JSON.stringify(next));
  return next;
}

/** 移除本章书签并返回写入后的全量 map；不存在视为成功。 */
export async function deleteNovelBookmark(
  projectId: string,
  chapterId: string,
): Promise<NovelBookmarkMap> {
  const current = await getNovelBookmarks();
  const next = removeNovelBookmark(current, projectId, chapterId);
  await setSetting(NOVEL_BOOKMARKS_KEY, JSON.stringify(next));
  return next;
}

// ── 草稿回传待接收快照（仅本机 kv；不改原稿、不写业务表、不入同步 outbox） ────────────

/** 本机待接收快照 kv 键；与 novel.editDrafts.v1 独立，解除配对 / 重置同步不清理。 */
export const NOVEL_DRAFT_OUTBOX_KEY = "novel.draftOutbox.v1";

export async function getNovelDraftOutbox(scope?: DraftOutboxScope): Promise<NovelDraftOutboxMap> {
  const raw = await getSetting(NOVEL_DRAFT_OUTBOX_KEY);
  if (!raw) return {};
  try {
    return normalizeNovelDraftOutbox(JSON.parse(raw), scope);
  } catch {
    return {};
  }
}

/** 写入 / 覆盖本章待接收快照并返回全量 map；内容非法抛错，写盘失败由底层抛出。 */
export async function saveNovelDraftOutboxRecord(
  projectId: string,
  chapterId: string,
  record: {
    title: string;
    content: string;
    draftSavedAt: number;
    baseUpdatedAt: number | null;
    sentAt?: number;
    baseContent?: string;
    reviewIssueIds?: string[];
  },
): Promise<NovelDraftOutboxMap> {
  const current = await getNovelDraftOutbox();
  const next = upsertNovelDraftOutboxRecord(current, {
    projectId,
    chapterId,
    title: record.title,
    content: record.content,
    draftSavedAt: record.draftSavedAt,
    baseUpdatedAt: record.baseUpdatedAt,
    sentAt: record.sentAt,
    baseContent: record.baseContent,
    reviewIssueIds: record.reviewIssueIds,
  });
  if (!next) throw new Error("草稿快照不合法：标题不能为空且不能超过 80 字，正文不能超过 20 万字");
  await setSetting(NOVEL_DRAFT_OUTBOX_KEY, JSON.stringify(next));
  return next;
}

/** 撤回本章待接收快照并返回全量 map；不存在视为成功。 */
export async function deleteNovelDraftOutboxRecord(
  projectId: string,
  chapterId: string,
): Promise<NovelDraftOutboxMap> {
  const current = await getNovelDraftOutbox();
  const next = removeNovelDraftOutboxRecord(current, projectId, chapterId);
  await setSetting(NOVEL_DRAFT_OUTBOX_KEY, JSON.stringify(next));
  return next;
}

// ── 电脑端只读快照（设定速查 + 审校意见）：由 novel_companion 实体 pull 落库 ──────────

export interface NovelCompanionSnapshotRow {
  projectId: string;
  /** 电脑端打包的 JSON 原文（结构见 output/novel-next/INTEGRATION-CONTRACT.md） */
  payload: string;
  generatedAt: number;
}

/** 读取某书最近一次同步下来的电脑端只读快照；没有返回 null。 */
export async function getNovelCompanionSnapshot(
  projectId: string,
): Promise<NovelCompanionSnapshotRow | null> {
  const db = getDatabase();
  const row = await db.getFirstAsync<{
    project_id: string;
    payload: string;
    generated_at: number;
  }>(
    `SELECT project_id, payload, generated_at FROM novel_companion_snapshots
      WHERE project_id = ? AND deleted_at IS NULL`,
    [projectId],
  );
  if (!row) return null;
  return { projectId: row.project_id, payload: row.payload, generatedAt: row.generated_at };
}

/** 本机已确认过的快照代次（设定更新提示 / 审校更新提示），仅本机 kv，不上传。 */
export const NOVEL_SETTING_ACK_KEY = "novel.settingSnapshotAck.v1";
export const NOVEL_REVIEW_SEEN_KEY = "novel.reviewSeen.v1";

/**
 * 设定快照确认代次：kv 为 { [projectId]: generatedAt } 简单 map。
 * 损坏 / 缺失返回 null；写入失败由调用方按普通保存失败处理。
 */
export async function getNovelSettingAck(projectId: string): Promise<number | null> {
  if (!projectId) return null;
  const raw = await getSetting(NOVEL_SETTING_ACK_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    const value =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)[projectId]
        : undefined;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
  } catch {
    return null;
  }
}

export async function setNovelSettingAck(
  projectId: string,
  generatedAt: number,
): Promise<void> {
  if (!projectId) return;
  const raw = await getSetting(NOVEL_SETTING_ACK_KEY);
  let map: Record<string, number> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        map = parsed as Record<string, number>;
      }
    } catch {
      map = {};
    }
  }
  map[projectId] = Math.floor(generatedAt);
  await setSetting(NOVEL_SETTING_ACK_KEY, JSON.stringify(map));
}

/** 审校意见已见指纹：kv 为 { [projectId]: { [issueId]: { status, updatedAt, title } } }。 */
export interface NovelReviewSeenEntry {
  status?: string;
  updatedAt?: number;
  title?: string;
}

export async function getNovelReviewSeen(
  projectId: string,
): Promise<Record<string, NovelReviewSeenEntry> | null> {
  if (!projectId) return null;
  const raw = await getSetting(NOVEL_REVIEW_SEEN_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const book = (parsed as Record<string, unknown>)[projectId];
    if (!book || typeof book !== "object" || Array.isArray(book)) return {};
    const out: Record<string, NovelReviewSeenEntry> = {};
    for (const [issueId, value] of Object.entries(book as Record<string, unknown>)) {
      if (!issueId || !value || typeof value !== "object" || Array.isArray(value)) continue;
      const item = value as Record<string, unknown>;
      out[issueId] = {
        status: typeof item.status === "string" ? item.status : undefined,
        updatedAt: Number.isFinite(Number(item.updatedAt)) ? Number(item.updatedAt) : undefined,
        title: typeof item.title === "string" ? item.title : undefined,
      };
    }
    return out;
  } catch {
    return null;
  }
}

export async function saveNovelReviewSeen(
  projectId: string,
  seen: Record<string, NovelReviewSeenEntry>,
): Promise<void> {
  if (!projectId) return;
  const raw = await getSetting(NOVEL_REVIEW_SEEN_KEY);
  let root: Record<string, unknown> = {};
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        root = parsed as Record<string, unknown>;
      }
    } catch {
      root = {};
    }
  }
  root[projectId] = seen;
  await setSetting(NOVEL_REVIEW_SEEN_KEY, JSON.stringify(root));
}

// ── 搜索（只读本地副本；最近搜索只存本机 kv，不上传） ─────────────────────

export const NOVEL_SEARCH_HISTORY_KEY = "novel.searchHistory";

interface SearchProjectRow {
  id: string;
  name: string;
  status: string;
}

interface SearchVolumeRow {
  id: string;
  project_id: string;
  title: string;
}

interface SearchChapterMetaRow {
  id: string;
  project_id: string;
  volume_id: string | null;
  title: string;
  word_count: number;
}

interface SearchChapterContentRow {
  id: string;
  content: string;
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * 正文 SQL 预筛：把归一化后的查询按空格拆词、用 % 连接（跨段落换行也能命中），
 * 再由纯函数逐条精确计数。Unicode 大小写折叠（如 Café / café）SQLite LIKE 不支持，
 * 这类查询退回读取范围内全部正文，避免漏结果。
 */
function canUseContentLike(query: string): boolean {
  return !(query.toUpperCase() !== query.toLowerCase() && /[^\x00-\x7f]/.test(query));
}

/**
 * 本地搜索：作品名 / 卷名 / 章节名 / 正文。
 * 不写业务表、不产生 outbox；范围可限定单本，缺省搜全部未删作品（含已归档）。
 * 章节可见性与目录一致（章节未删且所属卷未删）；已删项目 / 卷 / 章不参与。
 */
export async function searchNovels(
  rawQuery: string,
  options: { scopeProjectId?: string | null; maxRows?: number } = {},
): Promise<NovelSearchResult> {
  const db = getDatabase();
  const query = normalizeNovelQuery(rawQuery);
  const scopeProjectId =
    typeof options.scopeProjectId === "string" && options.scopeProjectId.length > 0
      ? options.scopeProjectId
      : null;

  const empty = buildNovelSearchResult({
    query,
    projects: [],
    volumes: [],
    chapters: [],
    contentById: new Map<string, string>(),
    maxRows: options.maxRows,
  });
  if (!query) return empty;

  const projectWhere = scopeProjectId ? " AND id = ?" : "";
  const projectParams = scopeProjectId ? [scopeProjectId] : [];
  const projects = await db.getAllAsync<SearchProjectRow>(
    `SELECT id, name, status
       FROM novel_projects
      WHERE deleted_at IS NULL${projectWhere}
      ORDER BY updated_at DESC, id ASC`,
    projectParams,
  );
  if (projects.length === 0) return empty;

  const volumeScopeWhere = scopeProjectId ? " AND project_id = ?" : "";
  const volumes = await db.getAllAsync<SearchVolumeRow>(
    `SELECT id, project_id, title
       FROM novel_volumes
      WHERE deleted_at IS NULL${volumeScopeWhere}
      ORDER BY project_id ASC, sort_order ASC, created_at ASC, id ASC`,
    projectParams,
  );

  const chapterScopeWhere = scopeProjectId ? " AND c.project_id = ?" : "";
  const chapters = await db.getAllAsync<SearchChapterMetaRow>(
    `SELECT c.id, c.project_id, c.volume_id, c.title, c.word_count
       FROM novel_chapters c
       LEFT JOIN novel_volumes v
         ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
      WHERE c.deleted_at IS NULL
        AND (c.volume_id IS NULL OR v.id IS NOT NULL)${chapterScopeWhere}
      ORDER BY c.project_id ASC,
        CASE WHEN c.volume_id IS NULL THEN 1 ELSE 0 END ASC,
        COALESCE(v.sort_order, 0) ASC,
        COALESCE(v.created_at, 0) ASC,
        COALESCE(v.id, '') ASC,
        c.sort_order ASC,
        c.created_at ASC,
        c.id ASC`,
    projectParams,
  );

  const contentById = new Map<string, string>();
  if (chapters.length > 0) {
    const params: (string)[] = [...projectParams];
    let contentFilter = "";
    if (canUseContentLike(query)) {
      const pattern = `%${query
        .split(" ")
        .map(escapeLikePattern)
        .join("%")}%`;
      contentFilter = " AND c.content LIKE ? ESCAPE '\\'";
      params.push(pattern);
    }
    const contents = await db.getAllAsync<SearchChapterContentRow>(
      `SELECT c.id, c.content
         FROM novel_chapters c
         JOIN novel_projects p
           ON p.id = c.project_id AND p.deleted_at IS NULL
         LEFT JOIN novel_volumes v
           ON v.id = c.volume_id AND v.project_id = c.project_id AND v.deleted_at IS NULL
        WHERE c.deleted_at IS NULL
          AND (c.volume_id IS NULL OR v.id IS NOT NULL)${chapterScopeWhere}${contentFilter}`,
      params,
    );
    for (const row of contents) contentById.set(row.id, row.content ?? "");
  }

  const projectInputs: NovelSearchProjectInput[] = projects.map((row) => ({
    id: row.id,
    name: row.name,
    status: row.status,
  }));
  const volumeInputs: NovelSearchVolumeInput[] = volumes.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    title: row.title,
  }));
  const chapterInputs: NovelSearchChapterInput[] = chapters.map((row) => ({
    id: row.id,
    projectId: row.project_id,
    volumeId: row.volume_id,
    title: row.title,
    wordCount: row.word_count,
  }));

  return buildNovelSearchResult({
    query,
    projects: projectInputs,
    volumes: volumeInputs,
    chapters: chapterInputs,
    contentById,
    maxRows: options.maxRows,
  });
}

function parseSearchHistory(raw: string | null): string[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const items: string[] = [];
  for (const entry of parsed) {
    if (typeof entry !== "string") continue;
    const normalized = normalizeNovelQuery(entry);
    if (!normalized || items.includes(normalized)) continue;
    items.push(normalized);
    if (items.length >= NOVEL_SEARCH_HISTORY_LIMIT) break;
  }
  return items;
}

/** 最近搜索（最多 5 条、去重、仅本机）；损坏 / 非数组值按空历史处理。 */
export async function getNovelSearchHistory(): Promise<string[]> {
  return parseSearchHistory(await getSetting(NOVEL_SEARCH_HISTORY_KEY));
}

/** 记入一条最近搜索：放在最前、去重、截到 5 条；空白查询忽略。 */
export async function addNovelSearchHistory(rawQuery: string): Promise<string[]> {
  const existing = await getNovelSearchHistory();
  const query = normalizeNovelQuery(rawQuery);
  if (!query) return existing;
  const next = [query, ...existing.filter((item) => item !== query)].slice(
    0,
    NOVEL_SEARCH_HISTORY_LIMIT,
  );
  await setSetting(NOVEL_SEARCH_HISTORY_KEY, JSON.stringify(next));
  return next;
}

/** 清空最近搜索（仅删本机 kv）。 */
export async function clearNovelSearchHistory(): Promise<void> {
  await deleteSetting(NOVEL_SEARCH_HISTORY_KEY);
}