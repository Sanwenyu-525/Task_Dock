// 手机本机草稿历史持久层：全部走 kv（novel.draftHistory.v1 / novel.draftHistorySettings.v1）。
// 不写业务表、不写 outbox、不进同步；解除配对 / 重置同步不清理这些键，与编辑草稿一致。
//
// 恢复流程的写盘约定：本模块只负责把「恢复前当前稿」备份为 before_restore 版本并返回目标版本；
// 编辑器正文（novel.editDrafts）由调用方在 onRestore 回调中写入，避免本模块反向依赖草稿表。
import { getSetting, setSetting } from "./kv";
import { newId } from "../lib/id";
import {
  addDraftHistoryVersion,
  DEFAULT_DRAFT_HISTORY_SETTINGS,
  markDraftHistoryVersionSent,
  normalizeDraftHistoryMap,
  normalizeDraftHistorySettings,
  validateDraftHistoryRestore,
  type AddDraftHistoryVersionResult,
  type DraftHistoryScope,
  type NovelDraftHistoryMap,
  type NovelDraftHistorySettings,
  type NovelDraftHistoryTrigger,
  type NovelDraftHistoryVersion,
} from "../lib/novelDraftHistory";

/** 历史版本 map 的 kv 键（按 projectId -> chapterId 分组）。 */
export const NOVEL_DRAFT_HISTORY_KEY = "novel.draftHistory.v1";
/** 自动留痕策略 kv 键。 */
export const NOVEL_DRAFT_HISTORY_SETTINGS_KEY = "novel.draftHistorySettings.v1";

/** 读取全部章节历史（损坏 JSON / 坏结构按空 map 处理，不抛错）。 */
export async function getNovelDraftHistoryMap(
  scope?: DraftHistoryScope,
): Promise<NovelDraftHistoryMap> {
  const raw = await getSetting(NOVEL_DRAFT_HISTORY_KEY);
  if (!raw) return {};
  try {
    return normalizeDraftHistoryMap(JSON.parse(raw), scope);
  } catch {
    return {};
  }
}

/** 全量写回历史 map（调用方通常使用下面的章节级追加 / 标记函数）。 */
export async function saveNovelDraftHistoryMap(
  map: NovelDraftHistoryMap,
): Promise<void> {
  await setSetting(NOVEL_DRAFT_HISTORY_KEY, JSON.stringify(map));
}

/** 读取某一章的历史版本（时间倒序）；不存在返回空数组。 */
export async function getChapterDraftHistory(
  projectId: string,
  chapterId: string,
): Promise<NovelDraftHistoryVersion[]> {
  if (!projectId || !chapterId) return [];
  const map = await getNovelDraftHistoryMap();
  return map[projectId]?.[chapterId] ?? [];
}

/** 覆盖写回某一章的历史版本（保留其他章节）。 */
export async function saveChapterDraftHistory(
  projectId: string,
  chapterId: string,
  versions: NovelDraftHistoryVersion[],
): Promise<void> {
  if (!projectId || !chapterId) return;
  const map = await getNovelDraftHistoryMap();
  const book = { ...(map[projectId] ?? {}) };
  book[chapterId] = versions;
  await saveNovelDraftHistoryMap({ ...map, [projectId]: book });
}

/** 读取留痕设置；损坏 / 缺省回落默认（每 3 分钟、最多 20 个）。 */
export async function getNovelDraftHistorySettings(): Promise<NovelDraftHistorySettings> {
  const raw = await getSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_DRAFT_HISTORY_SETTINGS };
  try {
    return normalizeDraftHistorySettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DRAFT_HISTORY_SETTINGS };
  }
}

/** 保存留痕设置（白名单规范化后写盘），返回规范化结果。 */
export async function saveNovelDraftHistorySettings(
  settings: NovelDraftHistorySettings,
): Promise<NovelDraftHistorySettings> {
  const normalized = normalizeDraftHistorySettings(settings);
  await setSetting(NOVEL_DRAFT_HISTORY_SETTINGS_KEY, JSON.stringify(normalized));
  return normalized;
}

export interface RecordNovelDraftHistoryInput {
  projectId: string;
  chapterId: string;
  title: string;
  content: string;
  trigger: NovelDraftHistoryTrigger;
  savedAt?: number;
  /** 发送前快照可直接带已发送标记；普通留痕默认 false。 */
  sentTag?: boolean;
  /** 调用方已持有设置时传入，避免重复读 kv。 */
  settings?: NovelDraftHistorySettings;
  now?: number;
}

export type RecordNovelDraftHistoryResult = AddDraftHistoryVersionResult & {
  settings: NovelDraftHistorySettings;
};

/**
 * 追加一条历史版本（自动 / 手动 / 发送前）。
 * 内容与最近一版相同或正文非法时不写盘，返回 added=false 与原因。
 */
export async function recordNovelDraftHistoryVersion(
  input: RecordNovelDraftHistoryInput,
): Promise<RecordNovelDraftHistoryResult> {
  const settings =
    input.settings ?? (await getNovelDraftHistorySettings());
  const map = await getNovelDraftHistoryMap();
  const chapterVersions = map[input.projectId]?.[input.chapterId] ?? [];

  const result = addDraftHistoryVersion(
    chapterVersions,
    {
      id: newId("dh"),
      projectId: input.projectId,
      chapterId: input.chapterId,
      title: input.title,
      content: input.content,
      savedAt: input.savedAt,
      trigger: input.trigger,
      sentTag: input.sentTag,
    },
    settings,
    input.now,
  );

  if (result.added) {
    await saveChapterDraftHistory(input.projectId, input.chapterId, result.versions);
  }
  return { ...result, settings };
}

/**
 * 给最近一次发送的版本打「已发送到电脑」标记。
 * savedAt 优先精确匹配；缺省时取最近的 before_send 快照，再退化为最近一版。
 * 章节无历史时返回 null，不写盘。
 */
export async function markNovelDraftHistorySent(
  projectId: string,
  chapterId: string,
  savedAt?: number,
): Promise<NovelDraftHistoryVersion | null> {
  const versions = await getChapterDraftHistory(projectId, chapterId);
  if (versions.length === 0) return null;
  const next = markDraftHistoryVersionSent(versions, savedAt);
  if (next === versions) {
    return versions.find((v) => v.sentTag === true) ?? versions[0];
  }
  await saveChapterDraftHistory(projectId, chapterId, next);
  return next.find((v) => v.sentTag === true) ?? null;
}

export interface RestoreNovelDraftHistoryInput {
  projectId: string;
  chapterId: string;
  /** 目标版本 id；与 targetSavedAt 二选一，优先 id。 */
  targetId?: string;
  targetSavedAt?: number;
  /** 恢复前的当前草稿（用于「恢复前备份」）。 */
  currentTitle: string;
  currentContent: string;
  currentSavedAt?: number;
  settings?: NovelDraftHistorySettings;
  now?: number;
}

export interface RestoreNovelDraftHistoryResult {
  ok: boolean;
  reason?: string;
  target: NovelDraftHistoryVersion | null;
  /** 恢复前备份版本；若当前稿与最近一版重复（去重）则为 null。 */
  backup: NovelDraftHistoryVersion | null;
  versions: NovelDraftHistoryVersion[];
}

/**
 * 恢复前备份 + 返回目标版本：
 * 1. 校验目标存在、正文非空且与当前稿不同；
 * 2. 把恢复前当前稿以 before_restore 追加进历史并落盘（与最近一版重复时去重，backup=null）；
 * 3. 返回 target，由调用方写编辑器草稿（onRestore）。原目标版本始终保留。
 */
export async function restoreNovelDraftHistoryVersion(
  input: RestoreNovelDraftHistoryInput,
): Promise<RestoreNovelDraftHistoryResult> {
  const settings =
    input.settings ?? (await getNovelDraftHistorySettings());
  const versions = await getChapterDraftHistory(input.projectId, input.chapterId);

  const target =
    (input.targetId
      ? versions.find((v) => v.id === input.targetId)
      : undefined) ??
    (typeof input.targetSavedAt === "number"
      ? versions.find((v) => v.savedAt === input.targetSavedAt)
      : undefined) ??
    null;

  const validation = validateDraftHistoryRestore(target, input.currentContent);
  if (!validation.ok || !target) {
    return {
      ok: false,
      reason: validation.reason ?? "未找到要恢复的版本",
      target: null,
      backup: null,
      versions,
    };
  }

  const backupResult = addDraftHistoryVersion(
    versions,
    {
      id: newId("dh"),
      projectId: input.projectId,
      chapterId: input.chapterId,
      title: input.currentTitle,
      content: input.currentContent,
      savedAt: input.currentSavedAt,
      trigger: "before_restore",
    },
    settings,
    input.now,
  );

  if (backupResult.added) {
    await saveChapterDraftHistory(
      input.projectId,
      input.chapterId,
      backupResult.versions,
    );
    return {
      ok: true,
      target,
      backup: backupResult.version,
      versions: backupResult.versions,
    };
  }

  // 当前稿与最近一版内容相同：没有产生新备份，但仍允许恢复（目标与当前不同）。
  return {
    ok: true,
    target,
    backup: null,
    versions,
  };
}
