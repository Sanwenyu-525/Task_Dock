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

/** Current editor/reader requests must never silently fall back to retained history. */
export const novelChapterGet = async (id: string, activeProjectId: string) => {
  if (!activeProjectId) throw new Error("读取现行章节需要指定作品。");
  const result = await invoke<{ chapter: NovelChapter; activeProjectId?: string }>(
    "novel_chapter_get", { id, activeProjectId },
  );
  // Tauri dev may update JS while the previous Rust process still accepts the
  // old unscoped command. Only the new backend can attest live membership.
  if (result?.activeProjectId !== activeProjectId || result.chapter?.projectId !== activeProjectId ||
      result.chapter?.id !== id) {
    throw new Error("后端未确认当前章节及作品归属，无法读取现行正文。请重启或更新应用后重试。");
  }
  // Callers receive only a verified current chapter, preserving the bridge's
  // original DTO shape. Legacy/unverified responses never leave the bridge.
  return { chapter: result.chapter };
};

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
  invoke<{ chapter: NovelChapterSummary; dailyGoal?: NovelDailyGoalState }>("novel_chapter_save_content", {
    id,
    content,
    expectedSha256: expectedSha256 ?? null,
    recordDailyProgress: true,
  });

export const novelChapterDelete = (id: string) =>
  invoke<{ ok: true }>("novel_chapter_delete", { id });

/** 章节删除前影响快照：按项目 + 章节查询，旧项目/旧目标响应不得回写。 */
export const novelChapterDeleteImpact = (projectId: string, chapterId: string) =>
  invoke<NovelDeleteImpact>("novel_chapter_delete_impact", { projectId, chapterId });

export interface NovelDraftInboxItem {
  id: string;
  projectId: string;
  projectName: string;
  chapterId: string;
  chapterTitle: string;
  proposedTitle: string;
  status: "pending" | "applied" | "rejected" | "superseded";
  wordCount: number;
  draftSavedAt: number;
  baseUpdatedAt: number | null;
  sentAt: number;
  resolvedAt: number | null;
  originalExists: boolean;
  /** Current chapter write eligibility, independent of historical receipt availability. */
  originalAvailability?: "active" | "retired" | "deleted" | "archived";
  originalSource?: "current" | "retired" | "archived" | "pre_apply_snapshot" | "unavailable";
  preApplyRevisionId?: string | null;
  hasConflict: boolean;
  originalUpdatedAt: number | null;
  /** 有手机编辑时上传的基线正文快照（冲突三栏合并的前提） */
  hasBaseline?: boolean;
  /** 已处理原因：applied / merged / rejected（旧记录可能为空） */
  resolutionReason?: string;
  resolutionNote?: string;
  merged?: boolean;
  /** 关联的电脑端审校意见 id（手机审改回传） */
  reviewIssueIds?: string[];
}

export interface NovelDraftInboxList {
  items: NovelDraftInboxItem[];
  pairedDevices: number;
  serverTime: number;
}

export interface NovelDraftInboxDetail extends NovelDraftInboxItem {
  content: string;
  originalContent: string;
  originalTitle: string;
  originalWordCount: number;
  originalSha256: string | null;
  /** Exact server revision of the displayed original; older runtimes may omit it. */
  originalRevision?: string | null;
  /** 手机编辑时上传的基线正文（空串 = 无基线，三栏合并不可用） */
  baseContent?: string;
  baseTitle?: string;
}

export interface NovelDraftInboxApplyResult {
  chapterId: string;
  updatedAt: string;
  contentSha256: string;
}

/** 待接收草稿收件箱（手机 novel_draft 自动同步到桌面端；只进入收件箱，不直接改原稿）。 */
export const novelDraftInboxList = (projectId?: string | null, includeResolved = true) =>
  invoke<NovelDraftInboxList>("novel_draft_inbox_list", {
    projectId: projectId ?? null,
    includeResolved,
  });

export const novelDraftInboxGet = (id: string) =>
  invoke<NovelDraftInboxDetail>("novel_draft_inbox_get", { id });

export const novelDraftInboxApply = (
  id: string, confirmConflict = false, expectedOriginalRevision?: string | null,
) =>
  invoke<NovelDraftInboxApplyResult>("novel_draft_inbox_apply", {
    id,
    confirmConflict,
    expectedOriginalRevision: expectedOriginalRevision ?? null,
  });

export const novelDraftInboxReject = (id: string, reason?: string, note?: string) =>
  invoke<null>("novel_draft_inbox_reject", {
    id,
    reason: reason ?? null,
    note: note ?? null,
  });

/** 三栏合并确认后把合并稿写入原稿：记录标记「已套用（合并）」。 */
export const novelDraftInboxApplyMerged = (
  id: string, title: string, content: string, expectedOriginalRevision?: string | null,
) =>
  invoke<NovelDraftInboxApplyResult>("novel_draft_inbox_apply_merged", {
    id,
    title,
    content,
    expectedOriginalRevision: expectedOriginalRevision ?? null,
  });

// ── 手机设定快照 / 审校意见（E、G：电脑端只读打包，手机只读 pull） ─────────────

export interface NovelCompanionCharacter {
  id: string;
  name: string;
  aliases: string;
  faction: string;
  intro: string;
  personality: string;
  background: string;
  motivation: string;
  status: string;
  notes: string;
  chapterIds: string[];
  relations: { id: string; targetId: string; targetName: string; type: string; description: string }[];
}

export interface NovelCompanionEntry {
  id: string;
  name: string;
  kind: string;
  description: string;
  chapterIds: string[];
}

export interface NovelCompanionTimelineEntry {
  id: string;
  title: string;
  summary: string;
  timeLabel: string;
  chapterIds: string[];
}

export interface NovelCompanionReviewIssue {
  id: string;
  projectId: string;
  chapterId: string | null;
  chapterTitle: string;
  issueType: string;
  type: "issue" | "continuity";
  severity: "critical" | "high" | "medium" | "low";
  title: string;
  description: string;
  evidence: string;
  suggestedAction: string;
  status: string;
  paragraphIndex: number | null;
  updatedAt: number;
  source: string;
}

export interface NovelCompanionCounts {
  characters: number;
  locations: number;
  worldview: number;
  timeline: number;
  reviewIssues: number;
}

export interface NovelMobileCompanionState {
  projectId: string;
  projectName: string;
  pushedAt: number | null;
  generatedAt: number | null;
  counts: NovelCompanionCounts;
  /** 相对上次推送新增/更新的设定条目说明（用于手机端「电脑设定有更新（N 项）」） */
  changes: string[];
  settings: {
    characters: NovelCompanionCharacter[];
    locations: NovelCompanionEntry[];
    worldview: NovelCompanionEntry[];
    timeline: NovelCompanionTimelineEntry[];
    chapterCast: Record<string, { characterIds: string[]; locationIds: string[]; worldviewIds: string[] }>;
  };
  reviewIssues: NovelCompanionReviewIssue[];
  /** 已同步手机快照的设备数 */
  syncedDevices: number;
}

export interface NovelMobileCompanionPushResult {
  generatedAt: number;
  pushedAt: number;
  counts: NovelCompanionCounts;
  changes: string[];
}

export interface NovelReviewMobileDraft {
  id: string;
  chapterId: string;
  proposedTitle: string;
  wordCount: number;
  sentAt: number;
  status: "pending" | "applied" | "rejected" | "superseded";
  merged: boolean;
  resolvedAt: number | null;
  reviewIssueIds: string[];
}

export const novelMobileCompanionGet = (projectId: string) =>
  invoke<NovelMobileCompanionState>("novel_mobile_companion_get", { projectId });

/** 「立即更新手机快照」：把电脑端最新设定 + 审校意见重新打包并写入同步日志，等待手机 pull。 */
export const novelMobileCompanionPush = (projectId: string) =>
  invoke<NovelMobileCompanionPushResult>("novel_mobile_companion_push", { projectId });

/** 电脑端「复核通过并关闭」：把关联审校问题标记 fixed 并重新推送快照。 */
export const novelMobileReviewResolve = (projectId: string, issueId: string, note?: string) =>
  invoke<{ issueId: string; status: string; pushedAt: number; changes: string[] }>(
    "novel_mobile_review_resolve",
    { projectId, issueId, note: note ?? null },
  );

/** 某审校问题关联的手机回传草稿（收件箱中带 reviewIssueIds 的记录）。 */
export const novelReviewIssueMobileDrafts = (projectId: string, issueId: string) =>
  invoke<NovelReviewMobileDraft[]>("novel_review_issue_mobile_drafts", {
    projectId,
    issueId,
  });

/** 整卷删除前影响快照：按项目 + 卷查询，返回卷内章节与跨章聚合计数。 */
export const novelVolumeDeleteImpact = (projectId: string, volumeId: string) =>
  invoke<NovelDeleteImpact>("novel_volume_delete_impact", { projectId, volumeId });

/** I/K：两端接力进度与每日写作目标（契约 §1.3–§1.4）。 */
export type NovelHandoffMode = "read" | "edit";

export interface NovelHandoffProgress {
  chapterId: string;
  chapterTitle: string;
  paragraphIndex: number;
  mode: NovelHandoffMode;
  percent: number;
  updatedAt: number;
}

export interface NovelHandoffChapter {
  id: string;
  title: string;
}

export interface NovelHandoffState {
  projectId: string;
  computer: NovelHandoffProgress | null;
  phone: NovelHandoffProgress | null;
  /** computer.chapterId 非空且仍在 chapters 中时为 true；空 chapterId 为 false。 */
  chapterExists: boolean;
  chapters: NovelHandoffChapter[];
  syncedAt: number | null;
}

export interface NovelHandoffSaveComputerInput {
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  mode: NovelHandoffMode;
  percent: number;
}

export interface NovelDailyWords {
  computer: number;
  phone: number;
  total: number;
}

export interface NovelDailyGoalState {
  projectId: string;
  /** 桌面本地日期 YYYY-MM-DD。 */
  date: string;
  target: number | null;
  restDays: number[];
  isRestDay: boolean;
  todayWords: NovelDailyWords;
  achieved: boolean;
  remaining: number | null;
  updatedAt: number | null;
  /** Snapshot publication is not an acknowledgment from a phone. */
  snapshotPublication?: "pending" | "published" | "unavailable" | "unknown";
}

export function novelHandoffGet(projectId: string): Promise<NovelHandoffState> {
  return invoke<NovelHandoffState>("novel_handoff_get", { projectId });
}

export function novelHandoffSaveComputer(
  input: NovelHandoffSaveComputerInput,
): Promise<NovelHandoffState> {
  return invoke<NovelHandoffState>("novel_handoff_save_computer", {
    projectId: input.projectId,
    chapterId: input.chapterId,
    paragraphIndex: input.paragraphIndex,
    mode: input.mode,
    percent: input.percent,
  });
}

export function novelDailyGoalGet(projectId: string): Promise<NovelDailyGoalState> {
  return invoke<NovelDailyGoalState>("novel_daily_goal_get", { projectId });
}

export function novelDailyGoalSet(
  projectId: string,
  dailyTarget: number | null,
  restDays: number[],
): Promise<NovelDailyGoalState> {
  return invoke<NovelDailyGoalState>("novel_daily_goal_set", {
    projectId,
    dailyTarget,
    restDays,
  });
}

export function novelDailyGoalRecordDesktop(
  projectId: string,
  deltaWords: number,
): Promise<NovelDailyGoalState> {
  return invoke<NovelDailyGoalState>("novel_daily_goal_record_desktop", {
    projectId,
    deltaWords,
  });
}

/** 手机端划词批注同步到桌面后的收件条目（只读快照，不改原稿）。 */
export interface NovelMobileIntakeItem {
  id: string;
  projectId: string;
  projectName: string | null;
  chapterId: string;
  chapterTitle: string | null;
  paragraphIndex: number;
  excerpt: string;
  idea: string;
  clientSavedAt: number;
  clientSentAt: number;
  receivedAt: string;
  status: "pending" | "materialized" | "ignored" | string;
  revision: number;
  resolvedAt: string | null;
  resolutionReason: string;
  resolutionNote: string;
  targetKind: string;
  targetId: string | null;
  targetProjectId: string | null;
  chapterUpdatedAt: string | null;
  chapterHash: string | null;
  sourceAvailable: boolean;
  sourceChanged: boolean;
}

export interface NovelMobileIntakeList {
  items: NovelMobileIntakeItem[];
  nextCursor: string | null;
}

export interface NovelMobileIntakeProcessResult {
  id: string;
  status: string;
  revision: number;
  resolvedAt: string | null;
  targetKind: string;
  targetId: string | null;
  targetProjectId: string | null;
  changed: boolean;
}

export type NovelMobileIntakeAction = "materialize_note" | "ignore" | "reopen";

export const novelMobileIntakeList = (
  projectId?: string | null,
  status?: string | null,
  cursor?: string | null,
  limit?: number | null,
) =>
  invoke<NovelMobileIntakeList>("novel_mobile_intake_list", {
    projectId: projectId ?? null,
    status: status ?? null,
    cursor: cursor ?? null,
    limit: limit ?? null,
  });

export const novelMobileIntakeProcess = (
  id: string,
  expectedRevision: number,
  action: NovelMobileIntakeAction,
  targetProjectId?: string | null,
  reason?: string | null,
) =>
  invoke<NovelMobileIntakeProcessResult>("novel_mobile_intake_process", {
    id,
    expectedRevision,
    action,
    targetProjectId: targetProjectId ?? null,
    reason: reason ?? null,
  });
