//! 小说 B2 IPC 类型化包装：唯一出口是共享契约的 `creativeInvoke`。
//!
//! 约束（见 `../ipc.ts`）：参数 camelCase；禁止在组件里直接 `invoke`；
//! 命令名必须与 `lib.rs` `generate_handler!` 登记一致（注册由集成负责人完成）。

import { creativeInvoke } from "../ipc";
import { characterFactionBinding } from "./characterFactionBinding";
import type { NovelDirectoryPage, NovelDirectoryPageRequest } from "../../../lib/contracts/models/novel-directory";
import type { EntityDeleteConfirmation } from "./entityIpc";
export { novelEntityDeleteImpact } from "./entityIpc";
import type {
  AppearanceType,
  CharacterDraft,
  NovelChapterSummary,
  NovelCharacter,
  NovelEntityRef,
  NovelWorldviewEntry,
  WorldviewDraft,
  WorldviewKind,
} from "./types";
import type {
  NovelStoryPlanningSnapshot,
  NovelStoryPlanningSummary,
} from "./storyPlanning";
import type {
  NovelTimelineEvent,
  NovelTimelineSnapshot,
} from "./timelineScene";


// ── 人物 ─────────────────────────────────────────────────────────────

/**
 * 列表分页入参（服务端 clamp：默认 200、单页最大 500、`limit=0` 只取统计）。
 * `faction` 为 trim 后**精确相等**匹配，用于势力成员；`order="updated"` 用于「最近编辑」。
 */
export interface NovelCharacterListOptions {
  limit?: number | null;
  offset?: number | null;
  faction?: string | null;
  /** 按稳定关联 ID 过滤势力成员；新界面不再按名称猜测。 */
  factionEntryId?: string | null;
  order?: "manual" | "updated" | null;
}

/** 人物列表响应：`total` 是过滤后全量条数（不再被 200 截断），`truncated` 表示仍有未加载。 */
export interface NovelCharactersListResult {
  characters: NovelCharacter[];
  total: number;
  limit: number;
  offset: number;
  truncated: boolean;
}

export function novelCharacterList(
  projectId: string,
  query?: string | null,
  options: NovelCharacterListOptions = {},
) {
  return creativeInvoke<NovelCharactersListResult>("novel_character_list", {
    projectId,
    query: query ?? null,
    limit: options.limit ?? null,
    offset: options.offset ?? null,
    faction: options.faction ?? null,
    factionEntryId: options.factionEntryId ?? null,
    order: options.order ?? null,
  });
}

export function novelCharacterGet(id: string) {
  return creativeInvoke<{ character: NovelCharacter }>("novel_character_get", { id });
}

export function novelCharacterSave(
  projectId: string,
  draft: CharacterDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<{ character: NovelCharacter }>("novel_character_save", {
    id: id ?? null,
    projectId,
    name: draft.name,
    aliases: draft.aliases,
    intro: draft.intro,
    appearance: draft.appearance,
    background: draft.background,
    motivation: draft.motivation,
    faction: draft.faction,
    ...characterFactionBinding(draft),
    status: draft.status,
    notes: draft.notes,
    tags: draft.tags,
    sortOrder: null,
    expectedRevision: expectedRevision ?? null,
  });
}

export function novelCharacterDelete(id: string, confirmation?: EntityDeleteConfirmation) {
  return creativeInvoke<{ ok: true }>("novel_character_delete", { id, expectedRevision: confirmation?.expectedRevision ?? null, previewHash: confirmation?.previewHash ?? null });
}

// ── 人物关系 ──────────────────────────────────────────────────────────

export { novelCharacterRelationList, novelCharacterRelationSave, novelCharacterRelationDelete, novelCharacterRelationDeletePreview } from "./relationIpc";

// ── 世界观设定 ────────────────────────────────────────────────────────

/** 世界观类别计数（服务端 SQL GROUP BY 聚合，与分页无关，永不受 200 截断影响）。 */
export interface NovelWorldviewKindCounts {
  total: number;
  location: number;
  faction: number;
  item: number;
  ability: number;
  event: number;
  custom: number;
}

export const EMPTY_WORLDVIEW_KIND_COUNTS: NovelWorldviewKindCounts = {
  total: 0,
  location: 0,
  faction: 0,
  item: 0,
  ability: 0,
  event: 0,
  custom: 0,
};

export interface NovelWorldviewListOptions {
  limit?: number | null;
  offset?: number | null;
  order?: "manual" | "updated" | null;
  includeKindCounts?: boolean | null;
}

/**
 * 世界观列表响应口径（三处数字含义不同，不得互相顶替）：
 * - `total`：**全项目**该 kind 过滤前的条目总数（沿用旧语义，与筛选无关）；
 * - `filteredTotal`：经 kind / 关键词过滤后的总数（分页计数的分母）；
 * - `kindCounts`：六类 + 全量的服务端聚合。
 */
export interface NovelWorldviewListResult {
  entries: NovelWorldviewEntry[];
  total: number;
  filteredTotal: number;
  limit: number;
  offset: number;
  truncated: boolean;
  kindCounts: NovelWorldviewKindCounts;
}

export function novelWorldviewList(
  projectId: string,
  kind?: WorldviewKind | null,
  query?: string | null,
  options: NovelWorldviewListOptions = {},
) {
  return creativeInvoke<NovelWorldviewListResult>("novel_worldview_list", {
    projectId,
    kind: kind ?? null,
    query: query ?? null,
    limit: options.limit ?? null,
    offset: options.offset ?? null,
    order: options.order ?? null,
    includeKindCounts: options.includeKindCounts ?? true,
  });
}

export function novelWorldviewGet(id: string) {
  return creativeInvoke<{ entry: NovelWorldviewEntry }>("novel_worldview_get", { id });
}

export function novelWorldviewSave(
  projectId: string,
  draft: WorldviewDraft,
  id?: string | null,
  expectedRevision?: number,
) {
  return creativeInvoke<{ entry: NovelWorldviewEntry }>("novel_worldview_save", {
    id: id ?? null,
    projectId,
    kind: draft.kind,
    name: draft.name,
    description: draft.description,
    tags: draft.tags,
    sortOrder: null,
    expectedRevision: expectedRevision ?? null,
  });
}

export function novelWorldviewDelete(id: string, confirmation?: EntityDeleteConfirmation) {
  return creativeInvoke<{ ok: true }>("novel_worldview_delete", { id, expectedRevision: confirmation?.expectedRevision ?? null, previewHash: confirmation?.previewHash ?? null });
}

// ── 章节引用 ──────────────────────────────────────────────────────────

/**
 * 引用列表：可按实体、章节或其组合筛选。
 *
 * 章节筛选用于「本章资料」检查器；服务端会校验章节确实属于该项目，
 * 因此前端传错章节 ID 会得到明确错误而不是静默空列表。
 */
export function novelEntityRefList(
  projectId: string,
  entityType?: string | null,
  entityId?: string | null,
  chapterId?: string | null,
) {
  return creativeInvoke<{ refs: NovelEntityRef[]; refsRevision: number }>("novel_entity_ref_list", {
    projectId,
    entityType: entityType ?? null,
    entityId: entityId ?? null,
    chapterId: chapterId ?? null,
  });
}

export function novelEntityRefAdd(input: {
  projectId: string;
  expectedRevision?: number;
  entityType: "character" | "worldview";
  entityId: string;
  chapterId: string;
  note?: string | null;
  appearanceType?: AppearanceType | null;
  sortOrder?: number | null;
}) {
  return creativeInvoke<{ reference: NovelEntityRef }>("novel_entity_ref_add", {
    projectId: input.projectId,
    expectedRevision: input.expectedRevision ?? null,
    entityType: input.entityType,
    entityId: input.entityId,
    chapterId: input.chapterId,
    note: input.note ?? null,
    appearanceType: input.appearanceType ?? null,
    sortOrder: input.sortOrder ?? null,
  });
}

/** 修改引用行（备注 / 人物出现类型 / 章节内排序）；不传的字段保持原值。 */
export function novelEntityRefUpdate(input: {
  id: string;
  projectId: string;
  expectedRevision?: number;
  note?: string | null;
  appearanceType?: AppearanceType | null;
  sortOrder?: number | null;
}) {
  return creativeInvoke<{ reference: NovelEntityRef }>("novel_entity_ref_update", {
    id: input.id,
    projectId: input.projectId,
    expectedRevision: input.expectedRevision ?? null,
    note: input.note ?? null,
    appearanceType: input.appearanceType ?? null,
    sortOrder: input.sortOrder ?? null,
  });
}

export function novelEntityRefDelete(id: string, expectedRevision?: number) {
  return creativeInvoke<{ ok: true }>("novel_entity_ref_delete", { id, expectedRevision: expectedRevision ?? null, previewHash: null });
}

/**
 * 整组重排章节引用：一次事务写入连续 `sortOrder`，返回提交后的真实顺序。
 *
 * 必须提交**完整分组**（人物组 / 地点组 / 某个世界观 kind 组），
 * 后端会校验成员集合与每个 ID 的项目、章节、类型、kind 归属；
 * 任何一项不合法都会整体回滚，前端不能只提交被拖动的两行。
 */
export function novelEntityRefReorder(input: {
  projectId: string;
  expectedRevision?: number;
  chapterId: string;
  entityType: "character" | "worldview";
  /** 世界观分组必填（location / faction / …）；人物分组必须为 null。 */
  entityKind?: WorldviewKind | null;
  orderedRefIds: string[];
}) {
  return creativeInvoke<{ refs: NovelEntityRef[]; refsRevision: number }>("novel_entity_ref_reorder", {
    projectId: input.projectId,
    expectedRevision: input.expectedRevision ?? null,
    chapterId: input.chapterId,
    entityType: input.entityType,
    entityKind: input.entityKind ?? null,
    orderedRefIds: input.orderedRefIds,
  });
}

/** 复用 v58 既有命令：章节摘要列表（引用选择器；不含正文）。 */
export function novelChapterList(projectId: string, page?: NovelDirectoryPageRequest) {
  return creativeInvoke<NovelDirectoryPage<NovelChapterSummary>>("novel_chapter_list", { projectId, ...page });
}

/** 概览最近编辑：按 updatedAt 取最近章节，limit 由后端 clamp 1–100。 */
export function novelChapterRecentList(projectId: string, limit = 20) {
  return creativeInvoke<{ chapters: NovelChapterSummary[]; truncated: boolean }>(
    "novel_chapter_recent_list",
    { projectId, limit },
  );
}

/** 复用 v58 既有命令：卷列表（只用于拼 `卷名 / 章名` 标签）。 */
export function novelVolumeList(projectId: string) {
  return creativeInvoke<{
    volumes: Array<{ id: string; projectId: string; title: string; sortOrder: number }>;
    truncated: boolean;
  }>("novel_volume_list", { projectId });
}

// ── 小说概览（第三轮） ───────────────────────────────────────────────

export { novelOverviewStats, novelProjectGoalSave } from "./overviewIpc";

// ── 故事规划（Phase 1，v102） ────────────────────────────────────────

/** 一次拉取企划、大纲树、剧情线与节点关联；不含章节正文。 */
export function novelStoryPlanningSnapshot(projectId: string) {
  return creativeInvoke<NovelStoryPlanningSnapshot>("novel_story_planning_snapshot", {
    projectId,
  });
}

/** 概览轻量入口：brief + 大纲/剧情线计数，不返回树与关联明细。 */
export function novelStoryPlanningSummary(projectId: string) {
  return creativeInvoke<NovelStoryPlanningSummary>("novel_story_planning_summary", {
    projectId,
  });
}

export { novelStoryBriefSave } from "./storyBriefIpc";

export { novelOutlineNodeSave, novelOutlineNodeDelete, novelOutlineNodeDeleteImpact, novelOutlineNodeMove, novelOutlineReorder, novelOutlineNodePlotlinesSet } from "./outlineIpc";

export { novelPlotlineSave, novelPlotlineDelete, novelPlotlineDeleteImpact, novelPlotlineReorder } from "./plotlineIpc";


// ── 故事时间线与场景规划（Phase 2，v103） ─────────────────────────────

/** 一次拉取事件、关系、叙事呈现与事件关联；不含正文。 */
export function novelTimelineSnapshot(projectId: string) {
  return creativeInvoke<NovelTimelineSnapshot>("novel_timeline_snapshot", { projectId });
}

/** 概览轻量入口：只返回最近更新事件，不读取关系/展示/事件关联。 */
export function novelTimelineRecentEvents(projectId: string, limit = 20) {
  return creativeInvoke<NovelTimelineEvent[]>("novel_timeline_recent_events", {
    projectId,
    limit,
  });
}

export { novelTimelineDeleteImpact, novelTimelineEventSave, novelTimelineEventDelete, novelTimelineRelationSave, novelTimelineRelationDelete, novelTimelineEventLinksSet, novelEventPresentationSave, novelEventPresentationDelete } from "./timelineIpc";

export { novelScenePlanningSnapshot, novelSceneSave, novelSceneDelete, novelSceneReorder, novelSceneLinksSet, novelSceneDeleteImpact } from "./sceneIpc";

/** 章节删除前的级联影响：[场景数, 叙事呈现数]。 */
export function novelSceneChapterImpact(projectId: string, chapterId: string) {
  return creativeInvoke<[number, number]>("novel_scene_chapter_impact", {
    projectId,
    chapterId,
  });
}

// ── 人物弧光、关系阶段与 Story Thread（Phase 3，v106） ───────────────

export { novelArcDeletePreview, novelCharacterArcSnapshot, novelCharacterArcSave, novelCharacterArcDelete, novelCharacterArcNodeSave, novelCharacterArcNodeDelete, novelRelationStageSave, novelRelationStageDelete } from "./arcIpc";

export { novelStoryThreadSnapshot, novelStoryThreadSave, novelStoryThreadDelete, novelStoryThreadDeleteImpact, novelStoryThreadLinksSet } from "./threadIpc";

// ── 正文版本与修订审校（Phase 4，v107） ──────────────────────────────

export { novelManuscriptRevisionList, novelManuscriptRevisionGet, novelManuscriptRevisionCreate, novelManuscriptRevisionDiff, novelManuscriptRevisionPreview, novelManuscriptRevisionRestore, novelManuscriptRevisionDelete } from "./manuscriptIpc";

export { novelReviewSnapshot, novelReviewRoundSave, novelReviewRoundDelete, novelReviewIssueSave, novelReviewIssueDelete, novelReviewDeletePreview } from "./reviewIpc";

// ── 连续性检查（Phase 5，v112） ──────────────────────────────────────

export { novelContinuitySnapshot, novelContinuityRun, novelContinuityFindingUpdate, novelContinuityFindingDelete, novelContinuityFindingDeletePreview } from "./continuityIpc";
