//! 小说 B2 IPC 类型化包装：唯一出口是共享契约的 `creativeInvoke`。
//!
//! 约束（见 `../ipc.ts`）：参数 camelCase；禁止在组件里直接 `invoke`；
//! 命令名必须与 `lib.rs` `generate_handler!` 登记一致（注册由集成负责人完成）。

import { creativeInvoke } from "../ipc";
import type {
  AppearanceType,
  CharacterDraft,
  NovelChapterSummary,
  NovelCharacter,
  NovelCharacterRelation,
  NovelEntityRef,
  NovelOverviewStats,
  NovelWorldviewEntry,
  RelationType,
  WorldviewDraft,
  WorldviewKind,
} from "./types";
import type {
  NovelNodePlotlineLink,
  NovelOutlineNode,
  OutlineNodeDraft,
  NovelPlotline,
  NovelStoryBrief,
  NovelStoryPlanningSnapshot,
  PlotlineDraft,
  StoryBriefDraft,
} from "./storyPlanning";
import type {
  EventLinkDraft,
  EventPresentationDraft,
  NovelEventLink,
  NovelEventPresentation,
  NovelSceneLink,
  NovelScenePlan,
  NovelScenePlanningSnapshot,
  NovelTimelineEvent,
  NovelTimelineRelation,
  NovelTimelineSnapshot,
  SceneLinkDraft,
  ScenePlanDraft,
  TimelineEventDraft,
  TimelineRelationDraft,
} from "./timelineScene";

import type {
  CharacterArcDraft,
  CharacterArcNodeDraft,
  NovelCharacterArc,
  NovelCharacterArcNode,
  NovelCharacterArcSnapshot,
  NovelRelationStage,
  NovelStoryThread,
  NovelStoryThreadLink,
  NovelStoryThreadSnapshot,
  RelationStageDraft,
  StoryThreadDraft,
  StoryThreadLinkDraft,
} from "./arcsThreads";
import type {
  ContinuityScope,
  ContinuityStatus,
  NovelContinuityRunResult,
  NovelContinuitySnapshot,
} from "./continuity";
import type {
  NovelManuscriptRevision,
  NovelManuscriptRevisionDetail,
  NovelManuscriptRevisionDraft,
  NovelManuscriptRevisionList,
  NovelRevisionDiff,
  NovelRevisionRestoreResult,
  NovelReviewIssue,
  NovelReviewIssueDraft,
  NovelReviewRound,
  NovelReviewRoundDraft,
  NovelReviewSnapshot,
} from "./revisionsReview";

// ── 人物 ─────────────────────────────────────────────────────────────

/**
 * 列表分页入参（服务端 clamp：默认 200、单页最大 500、`limit=0` 只取统计）。
 * `faction` 为 trim 后**精确相等**匹配，用于势力成员；`order="updated"` 用于「最近编辑」。
 */
export interface NovelCharacterListOptions {
  limit?: number | null;
  offset?: number | null;
  faction?: string | null;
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
    status: draft.status,
    notes: draft.notes,
    tags: draft.tags,
    sortOrder: null,
  });
}

export function novelCharacterDelete(id: string) {
  return creativeInvoke<{ ok: true }>("novel_character_delete", { id });
}

// ── 人物关系 ──────────────────────────────────────────────────────────

export function novelCharacterRelationList(
  projectId: string,
  characterId?: string | null,
) {
  return creativeInvoke<{ relations: NovelCharacterRelation[] }>(
    "novel_character_relation_list",
    { projectId, characterId: characterId ?? null },
  );
}

export function novelCharacterRelationSave(input: {
  projectId: string;
  fromCharacterId: string;
  toCharacterId: string;
  relationType: RelationType;
  description: string;
  id?: string | null;
}) {
  return creativeInvoke<{ relation: NovelCharacterRelation }>(
    "novel_character_relation_save",
    {
      id: input.id ?? null,
      projectId: input.projectId,
      fromCharacterId: input.fromCharacterId,
      toCharacterId: input.toCharacterId,
      relationType: input.relationType,
      description: input.description,
    },
  );
}

export function novelCharacterRelationDelete(id: string) {
  return creativeInvoke<{ ok: true }>("novel_character_relation_delete", { id });
}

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
) {
  return creativeInvoke<{ entry: NovelWorldviewEntry }>("novel_worldview_save", {
    id: id ?? null,
    projectId,
    kind: draft.kind,
    name: draft.name,
    description: draft.description,
    tags: draft.tags,
    sortOrder: null,
  });
}

export function novelWorldviewDelete(id: string) {
  return creativeInvoke<{ ok: true }>("novel_worldview_delete", { id });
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
  return creativeInvoke<{ refs: NovelEntityRef[] }>("novel_entity_ref_list", {
    projectId,
    entityType: entityType ?? null,
    entityId: entityId ?? null,
    chapterId: chapterId ?? null,
  });
}

export function novelEntityRefAdd(input: {
  projectId: string;
  entityType: "character" | "worldview";
  entityId: string;
  chapterId: string;
  note?: string | null;
  appearanceType?: AppearanceType | null;
  sortOrder?: number | null;
}) {
  return creativeInvoke<{ reference: NovelEntityRef }>("novel_entity_ref_add", {
    projectId: input.projectId,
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
  note?: string | null;
  appearanceType?: AppearanceType | null;
  sortOrder?: number | null;
}) {
  return creativeInvoke<{ reference: NovelEntityRef }>("novel_entity_ref_update", {
    id: input.id,
    projectId: input.projectId,
    note: input.note ?? null,
    appearanceType: input.appearanceType ?? null,
    sortOrder: input.sortOrder ?? null,
  });
}

export function novelEntityRefDelete(id: string) {
  return creativeInvoke<{ ok: true }>("novel_entity_ref_delete", { id });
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
  chapterId: string;
  entityType: "character" | "worldview";
  /** 世界观分组必填（location / faction / …）；人物分组必须为 null。 */
  entityKind?: WorldviewKind | null;
  orderedRefIds: string[];
}) {
  return creativeInvoke<{ refs: NovelEntityRef[] }>("novel_entity_ref_reorder", {
    projectId: input.projectId,
    chapterId: input.chapterId,
    entityType: input.entityType,
    entityKind: input.entityKind ?? null,
    orderedRefIds: input.orderedRefIds,
  });
}

/** 复用 v58 既有命令：章节摘要列表（引用选择器；不含正文）。 */
export function novelChapterList(projectId: string) {
  return creativeInvoke<{ chapters: NovelChapterSummary[]; truncated: boolean }>(
    "novel_chapter_list",
    {
      projectId,
    },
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

/**
 * 小说项目概览统计：后端一次聚合，前端不遍历章节正文。
 *
 * `recentChapters/recentWords` 是「近 7 天有保存的章节及其当前字数」，
 * 不是按日增量（本地没有该历史），界面文案必须写成「近 7 天更新」。
 */
export function novelOverviewStats(projectId: string) {
  return creativeInvoke<NovelOverviewStats>("novel_overview_stats", { projectId });
}

/** 保存全书目标字数；传 0 表示清除目标（概览随即不显示完成率）。 */
export function novelProjectGoalSave(projectId: string, targetWords: number) {
  return creativeInvoke<{ ok: true }>("novel_project_goal_save", {
    projectId,
    targetWords,
  });
}

// ── 故事规划（Phase 1，v102） ────────────────────────────────────────

/** 一次拉取企划、大纲树、剧情线与节点关联；不含章节正文。 */
export function novelStoryPlanningSnapshot(projectId: string) {
  return creativeInvoke<NovelStoryPlanningSnapshot>("novel_story_planning_snapshot", {
    projectId,
  });
}

export function novelStoryBriefSave(projectId: string, draft: StoryBriefDraft) {
  return creativeInvoke<NovelStoryBrief>("novel_story_brief_save", { projectId, draft });
}

export function novelOutlineNodeSave(
  projectId: string,
  draft: OutlineNodeDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelOutlineNode>("novel_outline_node_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelOutlineNodeDelete(
  projectId: string,
  id: string,
  cascadeChildren: boolean,
) {
  return creativeInvoke<{ ok: true }>("novel_outline_node_delete", {
    projectId,
    id,
    cascadeChildren,
  });
}

export function novelOutlineNodeMove(
  projectId: string,
  nodeId: string,
  parentId: string | null,
  sortOrder: number,
) {
  return creativeInvoke<NovelOutlineNode[]>("novel_outline_node_move", {
    projectId,
    nodeId,
    parentId,
    sortOrder,
  });
}

export function novelOutlineReorder(
  projectId: string,
  parentId: string | null,
  orderedIds: string[],
) {
  return creativeInvoke<NovelOutlineNode[]>("novel_outline_reorder", {
    projectId,
    parentId,
    orderedIds,
  });
}

export function novelPlotlineSave(
  projectId: string,
  draft: PlotlineDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelPlotline>("novel_plotline_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelPlotlineDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_plotline_delete", { projectId, id });
}

export function novelPlotlineReorder(projectId: string, orderedIds: string[]) {
  return creativeInvoke<NovelPlotline[]>("novel_plotline_reorder", {
    projectId,
    orderedIds,
  });
}

export function novelOutlineNodePlotlinesSet(
  projectId: string,
  nodeId: string,
  plotlineIds: string[],
) {
  return creativeInvoke<NovelNodePlotlineLink[]>("novel_outline_node_plotlines_set", {
    projectId,
    nodeId,
    plotlineIds,
  });
}

// ── 故事时间线与场景规划（Phase 2，v103） ─────────────────────────────

/** 一次拉取事件、关系、叙事呈现与事件关联；不含正文。 */
export function novelTimelineSnapshot(projectId: string) {
  return creativeInvoke<NovelTimelineSnapshot>("novel_timeline_snapshot", { projectId });
}

export function novelTimelineEventSave(
  projectId: string,
  draft: TimelineEventDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelTimelineEvent>("novel_timeline_event_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelTimelineEventDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_timeline_event_delete", { projectId, id });
}

export function novelTimelineRelationSave(
  projectId: string,
  draft: TimelineRelationDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelTimelineRelation>("novel_timeline_relation_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelTimelineRelationDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_timeline_relation_delete", { projectId, id });
}

export function novelTimelineEventLinksSet(
  projectId: string,
  eventId: string,
  links: EventLinkDraft[],
) {
  return creativeInvoke<NovelEventLink[]>("novel_timeline_event_links_set", {
    projectId,
    eventId,
    links,
  });
}

export function novelEventPresentationSave(
  projectId: string,
  draft: EventPresentationDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelEventPresentation>("novel_event_presentation_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelEventPresentationDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_event_presentation_delete", { projectId, id });
}

/** 一次拉取全部场景规划与场景关联；章节列表复用 v58 `novelChapterList`。 */
export function novelScenePlanningSnapshot(projectId: string) {
  return creativeInvoke<NovelScenePlanningSnapshot>("novel_scene_planning_snapshot", {
    projectId,
  });
}

export function novelSceneSave(
  projectId: string,
  draft: ScenePlanDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelScenePlan>("novel_scene_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelSceneDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_scene_delete", { projectId, id });
}

export function novelSceneReorder(
  projectId: string,
  chapterId: string,
  orderedIds: string[],
) {
  return creativeInvoke<NovelScenePlan[]>("novel_scene_reorder", {
    projectId,
    chapterId,
    orderedIds,
  });
}

export function novelSceneLinksSet(
  projectId: string,
  sceneId: string,
  links: SceneLinkDraft[],
) {
  return creativeInvoke<NovelSceneLink[]>("novel_scene_links_set", {
    projectId,
    sceneId,
    links,
  });
}

/** 章节删除前的级联影响：[场景数, 叙事呈现数]。 */
export function novelSceneChapterImpact(projectId: string, chapterId: string) {
  return creativeInvoke<[number, number]>("novel_scene_chapter_impact", {
    projectId,
    chapterId,
  });
}

// ── 人物弧光、关系阶段与 Story Thread（Phase 3，v106） ───────────────

/** 一次拉取弧光、弧光节点与关系阶段；不含人物/关系主表。 */
export function novelCharacterArcSnapshot(projectId: string) {
  return creativeInvoke<NovelCharacterArcSnapshot>("novel_character_arc_snapshot", {
    projectId,
  });
}

export function novelCharacterArcSave(
  projectId: string,
  draft: CharacterArcDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelCharacterArc>("novel_character_arc_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelCharacterArcDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_character_arc_delete", { projectId, id });
}

export function novelCharacterArcNodeSave(
  projectId: string,
  arcId: string,
  draft: CharacterArcNodeDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelCharacterArcNode>("novel_character_arc_node_save", {
    projectId,
    arcId,
    id: id ?? null,
    draft,
  });
}

export function novelCharacterArcNodeDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_character_arc_node_delete", { projectId, id });
}

export function novelRelationStageSave(
  projectId: string,
  relationId: string,
  draft: RelationStageDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelRelationStage>("novel_relation_stage_save", {
    projectId,
    relationId,
    id: id ?? null,
    draft,
  });
}

export function novelRelationStageDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_relation_stage_delete", { projectId, id });
}

/** 一次拉取 Thread、关联、状态历史与提醒；关联 invalid 由后端标记。 */
export function novelStoryThreadSnapshot(projectId: string) {
  return creativeInvoke<NovelStoryThreadSnapshot>("novel_story_thread_snapshot", {
    projectId,
  });
}

export function novelStoryThreadSave(
  projectId: string,
  draft: StoryThreadDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelStoryThread>("novel_story_thread_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelStoryThreadDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_story_thread_delete", { projectId, id });
}

export function novelStoryThreadLinksSet(
  projectId: string,
  threadId: string,
  links: StoryThreadLinkDraft[],
) {
  return creativeInvoke<NovelStoryThreadLink[]>("novel_story_thread_links_set", {
    projectId,
    threadId,
    links,
  });
}

// ── 正文版本与修订审校（Phase 4，v107） ──────────────────────────────

/** 章节版本列表：含当前正文哈希与字数，不返回历史正文。 */
export function novelManuscriptRevisionList(projectId: string, chapterId: string) {
  return creativeInvoke<NovelManuscriptRevisionList>("novel_manuscript_revision_list", {
    projectId,
    chapterId,
  });
}

/** 读取单个历史版本正文；返回前会校验 SHA256。 */
export function novelManuscriptRevisionGet(projectId: string, revisionId: string) {
  return creativeInvoke<NovelManuscriptRevisionDetail>("novel_manuscript_revision_get", {
    projectId,
    revisionId,
  });
}

/** 为当前正文创建快照；只允许 manual / milestone，且拒绝与最近快照同内容。 */
export function novelManuscriptRevisionCreate(
  projectId: string,
  chapterId: string,
  draft: NovelManuscriptRevisionDraft,
) {
  return creativeInvoke<NovelManuscriptRevision>("novel_manuscript_revision_create", {
    projectId,
    chapterId,
    draft,
  });
}

/** 行级 diff；`toRevisionId=null` 表示与当前正文比较。 */
export function novelManuscriptRevisionDiff(
  projectId: string,
  chapterId: string,
  fromRevisionId: string,
  toRevisionId: string | null,
) {
  return creativeInvoke<NovelRevisionDiff>("novel_manuscript_revision_diff", {
    projectId,
    chapterId,
    fromRevisionId,
    toRevisionId,
  });
}

/** 恢复历史正文：先自动创建 pre_restore 快照；哈希不符返回冲突，不覆盖。 */
export function novelManuscriptRevisionRestore(
  projectId: string,
  revisionId: string,
  expectedContentSha256: string,
) {
  return creativeInvoke<NovelRevisionRestoreResult>("novel_manuscript_revision_restore", {
    projectId,
    revisionId,
    expectedContentSha256,
  });
}

/** 删除非最新的历史快照，释放「每章 500 个快照」上限；最新快照不可删。 */
export function novelManuscriptRevisionDelete(projectId: string, revisionId: string) {
  return creativeInvoke<{ ok: true }>("novel_manuscript_revision_delete", {
    projectId,
    revisionId,
  });
}

export function novelReviewSnapshot(projectId: string) {
  return creativeInvoke<NovelReviewSnapshot>("novel_review_snapshot", { projectId });
}

export function novelReviewRoundSave(
  projectId: string,
  draft: NovelReviewRoundDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelReviewRound>("novel_review_round_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelReviewRoundDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_review_round_delete", { projectId, id });
}

export function novelReviewIssueSave(
  projectId: string,
  draft: NovelReviewIssueDraft,
  id?: string | null,
) {
  return creativeInvoke<NovelReviewIssue>("novel_review_issue_save", {
    projectId,
    id: id ?? null,
    draft,
  });
}

export function novelReviewIssueDelete(projectId: string, id: string) {
  return creativeInvoke<{ ok: true }>("novel_review_issue_delete", { projectId, id });
}

// ── 连续性检查（Phase 5，v112） ──────────────────────────────────────

/** 拉取 Finding、最近运行、摘要与规则元数据；不返回正文。 */
export function novelContinuitySnapshot(projectId: string) {
  return creativeInvoke<NovelContinuitySnapshot>("novel_continuity_snapshot", {
    projectId,
  });
}

/** 显式运行规则；`ruleIds` 为空表示全部确定性/启发式规则。 */
export function novelContinuityRun(
  projectId: string,
  scopeKind: ContinuityScope,
  scopeId: string | null,
  ruleIds: string[],
) {
  return creativeInvoke<NovelContinuityRunResult>("novel_continuity_run", {
    projectId,
    scopeKind,
    scopeId,
    ruleIds,
  });
}

/** 作者确认/驳回/修复；状态原因由后端强制校验并写入历史。 */
export function novelContinuityFindingUpdate(
  projectId: string,
  findingId: string,
  status: ContinuityStatus,
  reason: string,
) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_update", {
    projectId,
    findingId,
    status,
    reason,
  });
}

/** 删除已驳回/已修复/已失效的 Finding，释放「最多 500 条」上限；处理中不可删。 */
export function novelContinuityFindingDelete(projectId: string, findingId: string) {
  return creativeInvoke<{ ok: true }>("novel_continuity_finding_delete", {
    projectId,
    findingId,
  });
}
