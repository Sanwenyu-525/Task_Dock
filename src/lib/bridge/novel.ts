//! novel 域的 IPC 封装：小说工作区素材。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { NovelDirectoryPage, NovelDirectoryPageRequest } from "../contracts/models/novel-directory";
import type { NovelVolume, NovelChapterSummary, NovelChapter, NovelDeleteImpact } from "../contracts/models";
export const novelVolumeList = (projectId: string) =>
  invoke<{ volumes: NovelVolume[]; truncated: boolean }>("novel_volume_list", { projectId });

export const novelVolumeSave = (input: {
  id?: string | null;
  projectId: string;
  title: string;
  sortOrder?: number | null;
}) =>
  invoke<{ volume: NovelVolume }>("novel_volume_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    title: input.title,
    sortOrder: input.sortOrder ?? null,
  });

export const novelVolumeDelete = (id: string) =>
  invoke<{ ok: true }>("novel_volume_delete", { id });

export const novelChapterList = (projectId: string, page?: NovelDirectoryPageRequest) =>
  invoke<NovelDirectoryPage<NovelChapterSummary, NovelVolume>>("novel_chapter_list", { projectId, ...page });

export const novelChapterGet = (id: string) =>
  invoke<{ chapter: NovelChapter }>("novel_chapter_get", { id });

export const novelChapterSave = (input: {
  id?: string | null;
  projectId: string;
  volumeId?: string | null;
  title: string;
  sortOrder?: number | null;
}) =>
  invoke<{ chapter: NovelChapterSummary }>("novel_chapter_save", {
    id: input.id ?? null,
    projectId: input.projectId,
    volumeId: input.volumeId ?? null,
    title: input.title,
    sortOrder: input.sortOrder ?? null,
  });

/**
 * 保存正文。`expectedSha256` 可选：传入读取正文时得到的哈希时，库内正文已被
 * 其他保存改写会返回 `content_conflict` 冲突错误且不写库；省略保持旧行为。
 */
export const novelChapterSaveContent = (
  id: string,
  content: string,
  expectedSha256?: string | null,
) =>
  invoke<{ chapter: NovelChapterSummary }>("novel_chapter_save_content", {
    id,
    content,
    expectedSha256: expectedSha256 ?? null,
  });

export const novelChapterDelete = (id: string) =>
  invoke<{ ok: true }>("novel_chapter_delete", { id });

/** 章节删除前影响快照：按项目 + 章节查询，旧项目/旧目标响应不得回写。 */
export const novelChapterDeleteImpact = (projectId: string, chapterId: string) =>
  invoke<NovelDeleteImpact>("novel_chapter_delete_impact", { projectId, chapterId });

/** 整卷删除前影响快照：按项目 + 卷查询，返回卷内章节与跨章聚合计数。 */
export const novelVolumeDeleteImpact = (projectId: string, volumeId: string) =>
  invoke<NovelDeleteImpact>("novel_volume_delete_impact", { projectId, volumeId });
